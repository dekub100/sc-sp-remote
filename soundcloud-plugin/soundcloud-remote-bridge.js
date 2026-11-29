/**
 * @name soundcloud-remote-bridge
 * @description Bridges soundcloud-rpc to the sc-sp-remote Python server via WebSocket
 * @version 2.2.0
 * @license MIT
 */

module.exports = {
  onEnable() {},
  onDisable() {},
  onTrackChange(track) {},

  contentScript() {
    return `
            (function() {
                if (window.__scRemoteLoaded) return;
                window.__scRemoteLoaded = true;

                var VERSION = '2.2.0';
                var SERVER_PORT = 8888;
                var SERVER_URL = 'ws://localhost:' + SERVER_PORT + '/?client=soundcloud&protocolVersion=2';
                var ws = null;
                var reconnectDelay = 1000;
                var MAX_RECONNECT = 10000;
                var pollInterval = null;
                var lastTrackId = '';
                // Set by cleanup so a closing socket cannot schedule a reconnect.
                var stopping = false;
                // Last volume we could actually read; used when the SC slider
                // is collapsed and no media element exists.
                var lastVolume = 0.5;

                /* ─── Media element tracking ───────────────────────────────────── */

                var _trackedMedia = [];
                var _mediaSeq = 0;
                var _mutationObserver = null;

                function _trackMedia(el) {
                    if (!el || _trackedMedia.indexOf(el) !== -1) return;
                    _trackedMedia.push(el);
                    el.__scRemoteSeq = ++_mediaSeq;
                }

                function _mediaSeqOf(el) {
                    return el && el.__scRemoteSeq ? el.__scRemoteSeq : 0;
                }

                function _scanMediaElements(root) {
                    root = root || document;
                    var els = root.querySelectorAll ? root.querySelectorAll('audio') : [];
                    for (var i = 0; i < els.length; i++) {
                        _trackMedia(els[i]);
                    }
                    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
                    for (var i = 0; i < all.length; i++) {
                        if (all[i].shadowRoot) _scanMediaElements(all[i].shadowRoot);
                    }
                }

                // Hook createElement so we catch audio elements before they attach to the DOM
                var _origCreateElement = document.createElement.bind(document);
                document.createElement = function(tagName, options) {
                    var el = _origCreateElement(tagName, options);
                    if ((tagName || '').toLowerCase() === 'audio') _trackMedia(el);
                    return el;
                };

                // Hook .play() so we catch elements created any other way. Bumping
                // the sequence lets the newest player win when elements from
                // previous tracks are still tracked.
                var _origPlay = HTMLMediaElement.prototype.play;
                HTMLMediaElement.prototype.play = function() {
                    _trackMedia(this);
                    this.__scRemoteSeq = ++_mediaSeq;
                    return _origPlay.apply(this, arguments);
                };

                // MutationObserver for elements added after page load
                (function() {
                    var mo = new MutationObserver(function(muts) {
                        if (stopping) return;
                        for (var m = 0; m < muts.length; m++) {
                            var nodes = muts[m].addedNodes;
                            for (var n = 0; n < nodes.length; n++) {
                                var node = nodes[n];
                                if (node.nodeType !== 1) continue;
                                if (node.tagName === 'AUDIO') _trackMedia(node);
                                if (node.querySelectorAll) {
                                    var kids = node.querySelectorAll('audio');
                                    for (var k = 0; k < kids.length; k++) {
                                        _trackMedia(kids[k]);
                                    }
                                }
                                if (node.shadowRoot) _scanMediaElements(node.shadowRoot);
                            }
                        }
                    });
                    _mutationObserver = mo;
                    if (document.body) {
                        mo.observe(document.body, { childList: true, subtree: true });
                    } else {
                        document.addEventListener('DOMContentLoaded', function() {
                            mo.observe(document.body, { childList: true, subtree: true });
                        });
                    }
                })();

                _scanMediaElements();

                function _pruneMedia() {
                    // SoundCloud plays through an <audio> element that is never
                    // attached to the DOM (MSE + blob: URL), so isConnected is
                    // NOT a liveness test. Only drop old detached+paused
                    // elements once the list grows, and always keep the newest.
                    if (_trackedMedia.length <= 4) return;
                    var newest = _trackedMedia[0];
                    for (var i = 1; i < _trackedMedia.length; i++) {
                        if (_mediaSeqOf(_trackedMedia[i]) > _mediaSeqOf(newest)) {
                            newest = _trackedMedia[i];
                        }
                    }
                    _trackedMedia = _trackedMedia.filter(function(m) {
                        return m === newest || m.isConnected || !m.paused;
                    });
                }

                function _bestMedia() {
                    _pruneMedia();
                    var playing = null;
                    var paused = null;
                    for (var i = 0; i < _trackedMedia.length; i++) {
                        var m = _trackedMedia[i];
                        if (!(isFinite(m.duration) && m.duration > 0)) continue;
                        if (!m.paused) {
                            if (!playing || _mediaSeqOf(m) > _mediaSeqOf(playing)) playing = m;
                        } else if (!paused || _mediaSeqOf(m) > _mediaSeqOf(paused)) {
                            paused = m;
                        }
                    }
                    if (playing) return playing;
                    if (paused) return paused;
                    return _trackedMedia.length > 0 ? _trackedMedia[_trackedMedia.length - 1] : null;
                }

                /* ─── Timeline helpers ─────────────────────────────────────────── */

                // The player element is detached and MSE-backed, so duration can
                // be Infinity and a fresh element can lag. The timeline exposes
                // role="progressbar" with aria-valuenow/max in seconds; use it
                // as a fallback for position and duration.
                function _timelineBar() {
                    return document.querySelector('.playbackTimeline__progressWrapper')
                        || document.querySelector('.playbackTimeline[role="progressbar"]');
                }

                function _parseTimeText(text) {
                    if (!text) return 0;
                    var parts = String(text).trim().split(':');
                    if (parts.length < 2) return 0;
                    var seconds = 0;
                    for (var i = 0; i < parts.length; i++) {
                        var part = Number(parts[i]);
                        if (!isFinite(part)) return 0;
                        seconds = seconds * 60 + part;
                    }
                    return Math.round(seconds * 1000);
                }

                function _ariaNumber(el, name) {
                    var raw = el ? el.getAttribute(name) : null;
                    if (raw === null) return NaN;
                    var value = Number(raw);
                    return isFinite(value) ? value : NaN;
                }

                function _domProgressMs() {
                    var bar = _timelineBar();
                    var now = _ariaNumber(bar, 'aria-valuenow');
                    if (isFinite(now) && now >= 0) return Math.round(now * 1000);
                    var el = document.querySelector('.playbackTimeline__timePassed span:last-child');
                    return el ? _parseTimeText(el.textContent) : 0;
                }

                function _domDurationMs() {
                    var bar = _timelineBar();
                    var max = _ariaNumber(bar, 'aria-valuemax');
                    if (isFinite(max) && max > 0) return Math.round(max * 1000);
                    var el = document.querySelector('.playbackTimeline__duration span:last-child');
                    return el ? _parseTimeText(el.textContent) : 0;
                }

                function _durationMs(m) {
                    var mediaMs = (m && isFinite(m.duration) && m.duration > 0)
                        ? Math.floor(m.duration * 1000) : -1;
                    var domMs = _domDurationMs();
                    // A stale element from another track can disagree with the
                    // timeline; prefer the timeline when the gap is large.
                    if (domMs > 0 && (mediaMs < 0 || Math.abs(mediaMs - domMs) > 5000)) {
                        return domMs;
                    }
                    return mediaMs >= 0 ? mediaMs : domMs;
                }

                function _progressMs(m) {
                    var mediaMs = (m && isFinite(m.currentTime) && m.currentTime >= 0)
                        ? Math.floor(m.currentTime * 1000) : -1;
                    var domMs = _domProgressMs();
                    // The DOM value is second-precision. Trust it only when the
                    // element disagrees badly (stale element from another track).
                    if (domMs > 0 && (mediaMs < 0 || Math.abs(mediaMs - domMs) > 3000)) {
                        return domMs;
                    }
                    return mediaMs >= 0 ? mediaMs : domMs;
                }

                /* ─── Logging ──────────────────────────────────────────────────── */

                function log(level, msg) {
                    var full = '[sc-sp-remote v' + VERSION + '] ' + msg;
                    if (level === 'error') console.error(full);
                    else if (level === 'warning') console.warn(full);
                    if (ws && ws.readyState === 1) {
                        try { ws.send(JSON.stringify({ type: 'clientLog', level: level, message: msg })); } catch(e) {}
                    }
                }

                /* ─── State helpers ────────────────────────────────────────────── */

                function _getCover() {
                    // navigator.mediaSession is the most reliable source
                    var ms = navigator.mediaSession;
                    if (ms && ms.metadata && ms.metadata.artwork && ms.metadata.artwork.length > 0) {
                        var art = ms.metadata.artwork;
                        var best = art[0];
                        var bestSize = 0;
                        for (var i = 0; i < art.length; i++) {
                            var sz = parseInt((art[i].sizes || '').split('x')[0]) || 0;
                            if (sz > bestSize) { bestSize = sz; best = art[i]; }
                        }
                        if (best.src) return best.src;
                    }
                    // DOM fallback: background-image on the badge artwork span
                    var span = document.querySelector('.playbackSoundBadge__avatar .image__lightOutline span');
                    if (span) {
                        var bg = (span.style.backgroundImage || '').replace(/^url\\(['"]?|['"]?\\)$/g, '');
                        if (bg) return bg.replace(/-t\\d+x\\d+/, '-t500x500');
                    }
                    return '';
                }

                function _getVolume() {
                    // Read the slider height ratio: it reflects what SoundCloud's UI shows.
                    // NOTE: When the slider is collapsed (not hovered), getBoundingClientRect()
                    // may still return its real layout dimensions since SC hides via opacity/transform.
                    // If it returns 0 we fall back to the audio element.
                    var progress = document.querySelector('.volume__sliderProgress');
                    var bg = document.querySelector('.volume__sliderBackground');
                    if (progress && bg) {
                        var ph = progress.getBoundingClientRect().height;
                        var bh = bg.getBoundingClientRect().height;
                        if (bh > 0) {
                            lastVolume = Math.max(0, Math.min(1, ph / bh));  // 0.0 – 1.0
                            return lastVolume;
                        }
                    }
                    var m = _bestMedia();
                    if (m && typeof m.volume === 'number' && isFinite(m.volume)) {
                        lastVolume = Math.max(0, Math.min(1, m.volume));
                    }
                    return lastVolume;
                }

                function _getRepeatStatus() {
                    // Button classes cycle m-none -> m-all -> m-one (0/1/2, same as Spotify)
                    var btn = document.querySelector('.playControls__repeat .repeatControl');
                    if (!btn) return 0;
                    if (btn.classList.contains('m-one')) return 2;
                    if (btn.classList.contains('m-all')) return 1;
                    return 0;
                }

                function _getShuffle() {
                    // 'm-shuffling' class present = on, absent = off
                    var btn = document.querySelector('.playControls__shuffle .shuffleControl');
                    return !!(btn && btn.classList.contains('m-shuffling'));
                }

                function _getIsLiked() {
                    var btn = document.querySelector('.playbackSoundBadge__like')
                           || document.querySelector('.playbackSoundBadge button.sc-button-like')
                           || document.querySelector('.playControls__soundBadge button.sc-button-like');
                    return !!(btn && btn.classList.contains('sc-button-selected'));
                }

                function getState() {
                    var ms = navigator.mediaSession;

                    // Play state: mediaSession is the authority
                    var isPlaying = ms ? ms.playbackState === 'playing' : false;

                    // Metadata: mediaSession first, DOM fallback
                    var title = (ms && ms.metadata && ms.metadata.title) || '';
                    var artist = (ms && ms.metadata && ms.metadata.artist) || '';

                    if (!title) {
                        var titleEl = document.querySelector('.playbackSoundBadge__title a');
                        title = titleEl ? (titleEl.getAttribute('title') || titleEl.textContent.trim()) : '';
                    }
                    if (!artist) {
                        var artistEl = document.querySelector('.playbackSoundBadge__lightLink');
                        artist = artistEl ? artistEl.textContent.trim() : '';
                    }

                    var urlEl = document.querySelector('.playbackSoundBadge__titleLink');
                    var trackUrl = urlEl ? urlEl.href.split('?')[0] : '';

                    var m = _bestMedia();
                    var progressMs = _progressMs(m);
                    var durationMs = _durationMs(m);

                    return {
                        type: 'nowPlaying',
                        source: 'soundcloud',
                        state: {
                            track: title,
                            artist: artist,
                            coverUrl: _getCover(),
                            id: trackUrl,
                            isPlaying: isPlaying,
                            progress: progressMs,
                            duration: durationMs,
                            volume: _getVolume(),
                            isLiked: _getIsLiked(),
                            isShuffling: _getShuffle(),
                            repeatStatus: _getRepeatStatus()
                        }
                    };
                }

                /* ─── Controls ─────────────────────────────────────────────────── */

                function _timelineDragTo(ratio) {
                    var bar = _timelineBar();
                    if (!bar) return false;
                    var r = bar.getBoundingClientRect();
                    if (r.width <= 0) return false;

                    var now = _ariaNumber(bar, 'aria-valuenow');
                    var max = _ariaNumber(bar, 'aria-valuemax');
                    var fromRatio = (isFinite(now) && isFinite(max) && max > 0)
                        ? Math.max(0, Math.min(1, now / max)) : 0;
                    var toRatio = Math.max(0, Math.min(1, ratio));
                    var y = r.top + r.height / 2;

                    function fire(type, x, buttons) {
                        var opts = {
                            view: window, bubbles: true, cancelable: true,
                            button: 0, buttons: buttons, clientX: x, clientY: y,
                            pointerId: 1, pointerType: 'mouse', isPrimary: true
                        };
                        if (type.indexOf('pointer') === 0 && typeof PointerEvent === 'function') {
                            bar.dispatchEvent(new PointerEvent(type, opts));
                        } else {
                            bar.dispatchEvent(new MouseEvent(type.replace('pointer', 'mouse'), opts));
                        }
                    }

                    // SoundCloud's timeline is a drag control: it previews on
                    // pointerdown and commits the seek on pointerup after a move.
                    fire('pointerdown', r.left + r.width * fromRatio, 1);
                    setTimeout(function() {
                        fire('pointermove', r.left + r.width * toRatio, 1);
                        fire('pointerup', r.left + r.width * toRatio, 0);
                    }, 50);
                    return true;
                }

                function scSeek(positionMs) {
                    if (isNaN(positionMs) || positionMs < 0) return;
                    var m = _bestMedia();
                    var durationMs = _durationMs(m);
                    var targetMs = durationMs > 0 ? Math.min(positionMs, durationMs) : positionMs;

                    // Primary: SoundCloud's player is a detached MSE-backed
                    // <audio>, so setting currentTime performs a real seek even
                    // though the element is not in the document.
                    if (m) {
                        try {
                            m.currentTime = targetMs / 1000;
                        } catch (e) {
                            log('warning', 'scSeek: currentTime failed: ' + e.message);
                        }
                    }

                    // Verify; if the element did not move (or a stale element
                    // from another track took the seek), drag the timeline,
                    // which runs SoundCloud's own seek logic.
                    setTimeout(function() {
                        var afterMs = (m && isFinite(m.currentTime))
                            ? Math.floor(m.currentTime * 1000) : -1;
                        var domMs = _domProgressMs();
                        var mediaOk = afterMs >= 0 && Math.abs(afterMs - targetMs) <= 3000;
                        var domOk = domMs <= 0 || Math.abs(domMs - targetMs) <= 3000;
                        if (mediaOk && domOk) return;
                        if (durationMs > 0 && _timelineDragTo(targetMs / durationMs)) return;
                        log('warning', 'scSeek: no usable media element or timeline (duration=' + durationMs + 'ms)');
                    }, 500);
                }

                function scSetVolume(volume) {
                    // volume is 0.0 – 1.0
                    volume = Math.max(0, Math.min(1, volume));

                    // ── WHY NOT audio.volume ──────────────────────────────────────────
                    // Setting m.volume directly does NOT work. SoundCloud's player
                    // manages volume internally and overwrites audio.volume from its own
                    // state. The only reliable method is simulating the mouse interaction
                    // on the volume slider itself.
                    // ─────────────────────────────────────────────────────────────────

                    var volContainer = document.querySelector('.volume');
                    if (!volContainer) {
                        log('warning', 'scSetVolume: .volume container not found');
                        return;
                    }

                    // Step 1: Dispatch mouseover + mousemove to trigger SoundCloud's
                    //         hover handler. This adds 'expanded' and 'hover' classes.
                    var hoverOpts = { view: window, bubbles: true, cancelable: true, clientX: 0, clientY: 0 };
                    volContainer.dispatchEvent(new MouseEvent('mouseover', hoverOpts));
                    volContainer.dispatchEvent(new MouseEvent('mousemove', hoverOpts));

                    // Step 2: Poll until .volume.expanded.hover exists.
                    //         SoundCloud adds these classes asynchronously after the
                    //         mouseover. 20 attempts × 25ms = 500ms maximum wait.
                    var attempts = 0;
                    var poll = setInterval(function() {
                        attempts++;

                        var expanded = document.querySelector('.volume.expanded.hover');
                        if (expanded) {
                            clearInterval(poll);

                            var bg = document.querySelector('.volume__sliderBackground');
                            if (!bg) {
                                log('warning', 'scSetVolume: slider background not found after expand');
                                return;
                            }

                            var loc = bg.getBoundingClientRect();
                            if (loc.height <= 0) {
                                log('warning', 'scSetVolume: slider has zero height');
                                return;
                            }

                            // Step 3: Calculate Y position.
                            //   The slider is vertical: bottom = max volume, top = 0.
                            //   clientY = loc.bottom - (volume * loc.height) + 5
                            //   The +5 offset is empirically required (matches WebNowPlaying).
                            var targetY = loc.bottom - (volume * loc.height) + 5;
                            var clickOpts = {
                                view: window, bubbles: true, cancelable: true,
                                clientX: loc.left + loc.width / 2,
                                clientY: targetY
                            };

                            // Step 4: Simulate the click on the slider track.
                            bg.dispatchEvent(new MouseEvent('mousedown', clickOpts));
                            bg.dispatchEvent(new MouseEvent('mouseup', clickOpts));

                            // Step 5: Mouse out to dismiss the slider.
                            volContainer.dispatchEvent(new MouseEvent('mouseout', hoverOpts));

                        } else if (attempts >= 20) {
                            clearInterval(poll);
                            log('warning', 'scSetVolume: slider never expanded (volume unavailable while SC is idle?)');
                        }
                    }, 25);
                }

                /* ─── Command dispatcher ───────────────────────────────────────── */

                function executeCommand(cmd) {
                    switch (cmd.command) {
                        case 'togglePlay':
                        case 'play':
                        case 'pause': {
                            // .playControl is the current selector (soundcloud-rpc also uses this)
                            var btn = document.querySelector('.playControl');
                            if (btn) { btn.click(); break; }
                            // Audio element fallback
                            var m = _bestMedia();
                            if (m) { m.paused ? m.play() : m.pause(); }
                            break;
                        }
                        case 'next': {
                            var el = document.querySelector('.skipControl__next');
                            if (el) el.click();
                            break;
                        }
                        case 'previous': {
                            var el = document.querySelector('.skipControl__previous');
                            if (el) el.click();
                            break;
                        }
                        case 'seek': {
                            if (cmd.position !== undefined) scSeek(Number(cmd.position));
                            break;
                        }
                        case 'seekForward': {
                            if (cmd.offset !== undefined) {
                                scSeek(_progressMs(_bestMedia()) + Number(cmd.offset));
                            }
                            break;
                        }
                        case 'seekBack': {
                            if (cmd.offset !== undefined) {
                                scSeek(Math.max(_progressMs(_bestMedia()) - Number(cmd.offset), 0));
                            }
                            break;
                        }
                        case 'setVolume': {
                            if (cmd.volume !== undefined) {
                                lastVolume = Math.max(0, Math.min(1, Number(cmd.volume)));
                                scSetVolume(lastVolume);
                            }
                            break;
                        }
                        case 'like': {
                            var btn = document.querySelector('.playbackSoundBadge__like')
                                   || document.querySelector('.playbackSoundBadge button.sc-button-like')
                                   || document.querySelector('.playControls__soundBadge button.sc-button-like');
                            if (btn) btn.click();
                            break;
                        }
                        case 'toggleShuffle': {
                            var btn = document.querySelector('.playControls__shuffle button');
                            if (btn) btn.click();
                            break;
                        }
                        case 'toggleRepeat': {
                            // Native click cycles m-none -> m-all -> m-one -> m-none
                            var btn = document.querySelector('.playControls__repeat button');
                            if (btn) btn.click();
                            break;
                        }
                    }
                }

                /* ─── WebSocket ────────────────────────────────────────────────── */

                function connect() {
                    if (stopping) return;
                    try {
                        ws = new WebSocket(SERVER_URL);
                    } catch (e) {
                        log('error', 'WebSocket creation failed: ' + e.message);
                        scheduleReconnect();
                        return;
                    }

                    ws.onopen = function() {
                        if (stopping) { ws.close(); return; }
                        reconnectDelay = 1000;
                        var state = getState();
                        ws.send(JSON.stringify(state));
                        lastTrackId = state.state.id;
                        startPolling();
                    };

                    ws.onmessage = function(e) {
                        try {
                            var msg = JSON.parse(e.data);
                            if (msg.type === 'command') {
                                executeCommand(msg);
                                // Send updated state after a short delay so SC has time to react
                                setTimeout(function() {
                                    if (ws && ws.readyState === 1) ws.send(JSON.stringify(getState()));
                                }, 400);
                            } else if (msg.type === 'config' && msg.pollingIntervalMs) {
                                startPolling(msg.pollingIntervalMs);
                            }
                        } catch (err) {
                            log('error', 'Message parse error: ' + err.message);
                        }
                    };

                    ws.onclose = function() {
                        stopPolling();
                        if (stopping) return;
                        scheduleReconnect();
                    };

                    ws.onerror = function() {};
                }

                function scheduleReconnect() {
                    if (stopping) return;
                    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT);
                    setTimeout(connect, reconnectDelay);
                }

                function startPolling(intervalMs) {
                    stopPolling();
                    pollInterval = setInterval(function() {
                        if (!ws || ws.readyState !== 1) return;
                        var state = getState();
                        if (state.state && state.state.id && state.state.id !== lastTrackId) {
                            lastTrackId = state.state.id;
                        }
                        ws.send(JSON.stringify(state));
                    }, intervalMs || 500);
                }

                function stopPolling() {
                    if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
                }

                /* ─── Init ─────────────────────────────────────────────────────── */

                connect();

                window.__scrpc_cleanup_soundcloud_remote_bridge = function() {
                    stopping = true;
                    stopPolling();
                    if (ws) { ws.close(); ws = null; }
                    // Put the page back the way we found it (plugin reload/disable).
                    document.createElement = _origCreateElement;
                    HTMLMediaElement.prototype.play = _origPlay;
                    if (_mutationObserver) { _mutationObserver.disconnect(); _mutationObserver = null; }
                    _trackedMedia = [];
                    delete window.__scRemoteLoaded;
                };
            })();
        `;
  },
};
