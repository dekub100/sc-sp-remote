// Main website script for sc-sp-remote (dual-source)
let ws;
// Per-source: a drag on the SoundCloud slider must not freeze the Spotify one.
const seeking = { spotify: false, soundcloud: false };
let activeSource = "spotify";

// Spotify interpolation state
let spotifyState = {
    progress: 0,
    duration: 0,
    isPlaying: false,
    timestamp: Date.now()
};

// SoundCloud state
let scState = {
    progressMs: 0,
    durationMs: 0,
    isPlaying: false,
    timestamp: Date.now(),
    clientTimestamp: Date.now()
};

// --- UI refs ---
const ui = {
    container: document.getElementById('mainContainer'),
    error: document.getElementById('connectionError'),
    // Tabs
    sourceTabs: document.querySelectorAll('.source-tab'),
    spotifyPanel: document.getElementById('spotifyPanel'),
    soundcloudPanel: document.getElementById('soundcloudPanel'),
    // Spotify
    albumArt: document.getElementById('albumArt'),
    songTitle: document.getElementById('songTitle'),
    artistName: document.getElementById('artistName'),
    albumName: document.getElementById('albumName'),
    songLink: document.getElementById('songLink'),
    artistLink: document.getElementById('artistLink'),
    albumLink: document.getElementById('albumLink'),
    progressBar: document.getElementById('progressBar'),
    currentTime: document.getElementById('currentTime'),
    durationTime: document.getElementById('durationTime'),
    volumeSlider: document.getElementById('volumeSlider'),
    volumeValue: document.getElementById('volumeValue'),
    playPauseBtn: document.getElementById('playPauseBtn'),
    shuffleBtn: document.getElementById('shuffleBtn'),
    repeatBtn: document.getElementById('repeatBtn'),
    likeBtn: document.getElementById('likeBtn'),
    lyricsBtn: document.getElementById('lyricsBtn'),
    lyricsPanel: document.getElementById('lyricsPanel'),
    lyricsContent: document.getElementById('lyricsContent'),
    lyricsSource: document.getElementById('lyricsSource'),
    // SoundCloud
    scAlbumArt: document.getElementById('scAlbumArt'),
    scSongTitle: document.getElementById('scSongTitle'),
    scArtistName: document.getElementById('scArtistName'),
    scProgressBar: document.getElementById('scProgressBar'),
    scCurrentTime: document.getElementById('scCurrentTime'),
    scDurationTime: document.getElementById('scDurationTime'),
    scVolumeSlider: document.getElementById('scVolumeSlider'),
    scVolumeValue: document.getElementById('scVolumeValue'),
    scPlayPauseBtn: document.getElementById('scPlayPauseBtn'),
    scLikeBtn: document.getElementById('scLikeBtn'),
    scShuffleBtn: document.getElementById('scShuffleBtn'),
    scRepeatBtn: document.getElementById('scRepeatBtn'),
};

// Lyrics state
const lyricsState = {
    synced: [],
    plain: "",
    available: false,
    instrumental: false,
    loading: false,
    karaoke: [],
    provider: "",
    currentIndex: -1,
    lineEls: [],
    activeWordSpans: null,
    activeWordTimes: null,
    isVisible: false,
    wasOpen: false
};

const LYRICS_PROVIDER_NAMES = { lrcred: "lrc.red", lrclib: "LRCLIB" };
const LYRICS_PROVIDER_URLS = { lrcred: "https://lrc.red", lrclib: "https://lrclib.net" };

function send(data) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function spotifyUriToUrl(uri) {
    if (!uri) return '#';
    const parts = uri.split(':');
    if (parts.length < 3) return '#';
    return `https://open.spotify.com/${parts[1]}/${parts[2]}`;
}

function updateDynamicColors(img) {
    const color = extractDominantColor(img);
    if (!color) return;

    const { r, g, b } = color;
    const bgR = Math.floor(r * 0.2);
    const bgG = Math.floor(g * 0.2);
    const bgB = Math.floor(b * 0.2);

    ui.container.style.background = `rgba(${bgR}, ${bgG}, ${bgB}, 0.95)`;

    const accent = `rgb(${r}, ${g}, ${b})`;
    document.documentElement.style.setProperty('--accent-color', accent);

    const brightness = (r * 299 + g * 587 + b * 114) / 1000;
    if (brightness < 60) {
        const scale = 60 / Math.max(brightness, 1);
        const brightAccent = `rgb(${Math.min(255, Math.round(r * scale))}, ${Math.min(255, Math.round(g * scale))}, ${Math.min(255, Math.round(b * scale))})`;
        document.documentElement.style.setProperty('--accent-color', brightAccent);
    }
}

// --- Source Tabs ---
function setActiveSource(source) {
    activeSource = source;
    ui.sourceTabs.forEach(tab => {
        tab.classList.toggle('active', tab.dataset.source === source);
    });
    ui.spotifyPanel.classList.toggle('active', source === 'spotify');
    ui.soundcloudPanel.classList.toggle('active', source === 'soundcloud');

    // Auto-close lyrics when leaving Spotify; restore when returning
    if (source !== 'spotify') {
        lyricsState.wasOpen = lyricsState.isVisible;
        if (lyricsState.isVisible) toggleLyrics();
    } else if (lyricsState.wasOpen && !lyricsState.isVisible) {
        lyricsState.wasOpen = false;
        toggleLyrics();
    }

    // Update dynamic colors based on active album art
    if (source === 'spotify' && ui.albumArt.src) {
        updateDynamicColors(ui.albumArt);
    } else if (source === 'soundcloud' && ui.scAlbumArt.src) {
        updateDynamicColors(ui.scAlbumArt);
    }
}

ui.sourceTabs.forEach(tab => {
    tab.addEventListener('click', () => {
        setActiveSource(tab.dataset.source);
    });
});

// --- Lyrics ---
function updateLyricsSource() {
    const name = LYRICS_PROVIDER_NAMES[lyricsState.provider];
    if (!lyricsState.available || !name) {
        ui.lyricsSource.replaceChildren();
        ui.lyricsSource.classList.add('hidden');
        return;
    }
    ui.lyricsSource.replaceChildren(document.createTextNode('Lyrics provided by '));
    const url = LYRICS_PROVIDER_URLS[lyricsState.provider];
    if (url) {
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = name;
        ui.lyricsSource.append(link);
    } else {
        ui.lyricsSource.append(document.createTextNode(name));
    }
    ui.lyricsSource.classList.remove('hidden');
}

function renderLyrics() {
    updateLyricsSource();
    if (lyricsState.instrumental) {
        ui.lyricsContent.innerHTML = '<p class="lyrics-unavailable">Instrumental track</p>';
    } else if (lyricsState.loading) {
        ui.lyricsContent.innerHTML = '<p class="lyrics-unavailable">Downloading lyrics...</p>';
    } else if (!lyricsState.available) {
        ui.lyricsContent.innerHTML = '<p class="lyrics-unavailable">No lyrics available</p>';
    } else if (lyricsState.karaoke.length > 0) {
        ui.lyricsContent.innerHTML = lyricsState.karaoke
            .map((line, i) => '<div class="lyric-line lyric-karaoke" data-index="' + i + '" data-time="' + line.startTime + '">' +
                line.words.map(w => '<span class="lyric-word" data-time="' + w.time + '" style="--word-duration:' + (w.duration || 300) + 'ms">' + escapeHtml(w.text) + '</span>').join('') +
                '</div>')
            .join('');
    } else if (lyricsState.synced.length > 0) {
        ui.lyricsContent.innerHTML = lyricsState.synced
            .map((line, i) => `<div class="lyric-line" data-index="${i}" data-time="${line.time}">${escapeHtml(line.text || '')}</div>`)
            .join('');
    } else if (lyricsState.plain) {
        ui.lyricsContent.innerHTML = `<div class="lyric-plain">${escapeHtml(lyricsState.plain).replace(/\n/g, '<br>')}</div>`;
    } else {
        ui.lyricsContent.innerHTML = '<p class="lyrics-unavailable">No lyrics available</p>';
    }

    // Cache the line nodes once: the rAF highlight loops read these every frame.
    lyricsState.lineEls = Array.from(ui.lyricsContent.querySelectorAll('.lyric-line'));
    lyricsState.currentIndex = -1;
    lyricsState.activeWordSpans = null;
    lyricsState.activeWordTimes = null;
}

function updateLyricsHighlight(progressMs) {
    if (!lyricsState.available) return;
    if (lyricsState.karaoke.length) return updateKaraokeHighlight(progressMs);
    if (!lyricsState.synced.length) return;

    const newIndex = findLyricIndex(lyricsState.synced, progressMs);
    if (newIndex === lyricsState.currentIndex) return;
    lyricsState.currentIndex = newIndex;

    const lines = lyricsState.lineEls;
    lines.forEach((el, i) => {
        el.classList.remove('active', 'near-active', 'blur-near', 'blur-far');
        const dist = i - newIndex;
        if (dist === 0) el.classList.add('active');
        else if (dist > 0 && dist <= 2) el.classList.add('near-active', 'blur-near');
        else if (dist < 0 || dist > 2) el.classList.add('blur-far');
    });

    if (newIndex >= 0 && lyricsState.isVisible) {
        scrollToLine(lines[newIndex]);
    }
}

function scrollToLine(line) {
    if (!line) return;
    // Debounce rapid line changes into instant jumps; otherwise glide.
    const nowMs = performance.now();
    const smooth = nowMs - (lyricsState.lastScrollAt || 0) > 400;
    lyricsState.lastScrollAt = nowMs;
    const container = ui.lyricsContent;
    const top = Math.max(0, line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2);
    container.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
}

function updateKaraokeHighlight(progressMs) {
    const lines = lyricsState.lineEls;
    let lineIndex = -1;
    for (let i = lyricsState.karaoke.length - 1; i >= 0; i--) {
        if (progressMs >= lyricsState.karaoke[i].startTime) {
            lineIndex = i;
            break;
        }
    }

    if (lineIndex !== lyricsState.currentIndex) {
        lyricsState.currentIndex = lineIndex;
        lyricsState.activeWordSpans = null;
        lyricsState.activeWordTimes = null;
        lines.forEach((el, i) => {
            el.classList.remove('active', 'near-active', 'blur-near', 'blur-far');
            const dist = i - lineIndex;
            if (dist === 0) el.classList.add('active');
            else if (dist > 0 && dist <= 2) el.classList.add('near-active', 'blur-near');
            else if (dist < 0 || dist > 2) el.classList.add('blur-far');
        });
        if (lineIndex >= 0 && lyricsState.isVisible) {
            scrollToLine(lines[lineIndex]);
        }
    }

    if (lineIndex < 0) return;

    // Cache the active line's word spans/times once per line change.
    if (!lyricsState.activeWordSpans) {
        const activeLine = lines[lineIndex];
        lyricsState.activeWordSpans = activeLine ? Array.from(activeLine.querySelectorAll('.lyric-word')) : [];
        lyricsState.activeWordTimes = lyricsState.activeWordSpans.map(el => parseInt(el.dataset.time, 10));
    }
    lyricsState.activeWordSpans.forEach((el, j) => {
        el.classList.toggle('active', progressMs >= lyricsState.activeWordTimes[j]);
    });
}

function handleLyricsUpdate(data) {
    lyricsState.available = data.available;
    lyricsState.instrumental = data.instrumental;
    const rawSynced = data.synced || [];
    const rawKaraoke = data.karaoke || [];
    // Precompute per-word durations for the CSS background-position sweep.
    lyricsState.karaoke = rawKaraoke.map(l => {
        const words = (l.words || []).map(w => ({ text: filterText(w.text), time: w.time }));
        words.forEach((w, i) => {
            w.duration = Math.max(0, (i + 1 < words.length ? words[i + 1].time : l.endTime) - w.time);
        });
        return { startTime: l.startTime, endTime: l.endTime, words };
    });
    // Karaoke renders first, then synced, then plain; only filter what is shown.
    lyricsState.synced = rawKaraoke.length
        ? rawSynced
        : rawSynced.map(l => ({ ...l, text: filterText(l.text) }));
    lyricsState.plain = (rawKaraoke.length || rawSynced.length)
        ? (data.plain || "")
        : filterText(data.plain || "");
    lyricsState.provider = data.provider || "";
    lyricsState.loading = data.loading || false;
    lyricsState.currentIndex = -1;
    renderLyrics();
}

function toggleLyrics() {
    lyricsState.isVisible = !lyricsState.isVisible;
    ui.lyricsPanel.classList.toggle('hidden', !lyricsState.isVisible);
    ui.lyricsBtn.classList.toggle('active', lyricsState.isVisible);
    if (lyricsState.isVisible && lyricsState.currentIndex >= 0) {
        const lines = lyricsState.lineEls;
        setTimeout(() => scrollToLine(lines[lyricsState.currentIndex]), 50);
    }
}

function debounce(fn, delay) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
    };
}

// Smooth interpolation loop
function animate() {
    // Spotify interpolation
    if (activeSource === 'spotify' && !seeking.spotify) {
        if (spotifyState.isPlaying) {
            const { currentProgress } = interpolateProgress(spotifyState);
            ui.progressBar.value = currentProgress;
            setText(ui.currentTime, formatTime(currentProgress));
            updateLyricsHighlight(currentProgress);
        } else {
            ui.progressBar.value = spotifyState.progress;
            setText(ui.currentTime, formatTime(spotifyState.progress));
            updateLyricsHighlight(spotifyState.progress);
        }
    }
    // SoundCloud interpolation
    if (activeSource === 'soundcloud' && !seeking.soundcloud) {
        if (scState.isPlaying) {
            const now = Date.now();
            const elapsed = now - scState.clientTimestamp;
            const currentProgress = Math.min(scState.progressMs + elapsed, scState.durationMs);
            ui.scProgressBar.value = currentProgress;
            setText(ui.scCurrentTime, formatTime(currentProgress));
        } else {
            ui.scProgressBar.value = scState.progressMs;
            setText(ui.scCurrentTime, formatTime(scState.progressMs));
        }
    }
    requestAnimationFrame(animate);
}

// --- WebSocket ---
function applySpotifyNowPlaying(s) {
    if (s.trackName) updateMarquee(ui.songTitle, s.trackName);
    if (s.artistName) updateMarquee(ui.artistName, s.artistName);
    if (s.albumName) updateMarquee(ui.albumName, s.albumName);

    if (s.trackUri) ui.songLink.href = spotifyUriToUrl(s.trackUri);
    if (s.albumUri) ui.albumLink.href = spotifyUriToUrl(s.albumUri);
    if (s.artistUri) ui.artistLink.href = spotifyUriToUrl(s.artistUri);

    if (s.volume !== undefined) {
        ui.volumeSlider.value = s.volume;
        ui.volumeValue.textContent = `${Math.round(s.volume * 100)}%`;
    }
    if (s.isLiked !== undefined) {
        ui.likeBtn.classList.toggle('liked', s.isLiked);
    }
    if (s.isShuffling !== undefined) {
        ui.shuffleBtn.classList.toggle('active', s.isShuffling);
    }
    if (s.repeatStatus !== undefined) {
        const repeatIcon = ui.repeatBtn.querySelector('i');
        ui.repeatBtn.classList.toggle('active', s.repeatStatus > 0);
        if (s.repeatStatus === 2) {
            repeatIcon.className = 'fas fa-redo-alt';
            ui.repeatBtn.setAttribute('data-mode', 'track');
        } else {
            repeatIcon.className = 'fas fa-repeat';
            ui.repeatBtn.removeAttribute('data-mode');
        }
    }

    if (s.albumArtUrl && ui.albumArt.src !== s.albumArtUrl) {
        ui.albumArt.crossOrigin = "Anonymous";
        ui.albumArt.onload = () => updateDynamicColors(ui.albumArt);
        ui.albumArt.src = s.albumArtUrl;
        ui.albumArt.style.display = '';
    } else if (!s.albumArtUrl) {
        ui.albumArt.style.display = 'none';
    }

    if (s.isPlaying !== undefined) {
        spotifyState.isPlaying = s.isPlaying;
        ui.playPauseBtn.querySelector('.fa-play').style.display = s.isPlaying ? 'none' : 'inline-block';
        ui.playPauseBtn.querySelector('.fa-pause').style.display = s.isPlaying ? 'inline-block' : 'none';
    }

    if (s.progress !== undefined) {
        const prevProgress = spotifyState.progress;
        spotifyState.progress = s.progress;
        spotifyState.duration = s.duration ?? spotifyState.duration;
        spotifyState.timestamp = Date.now();

        const jump = Math.abs(s.progress - prevProgress);
        if (jump > 5000 && prevProgress > 0) {
            console.warn(`[SP-DEBUG] Large progress jump: ${formatTime(prevProgress)} -> ${formatTime(s.progress)} (delta: ${jump}ms)`);
        }

        if (!seeking.spotify) {
            ui.progressBar.max = spotifyState.duration;
            ui.durationTime.textContent = formatTime(spotifyState.duration);
        }
    }
}

function applySoundCloudNowPlaying(s) {
    if (s.track) updateMarquee(ui.scSongTitle, s.track);
    if (s.artist) updateMarquee(ui.scArtistName, s.artist);

    if (s.coverUrl && ui.scAlbumArt.src !== s.coverUrl) {
        ui.scAlbumArt.crossOrigin = "Anonymous";
        ui.scAlbumArt.onload = () => updateDynamicColors(ui.scAlbumArt);
        ui.scAlbumArt.src = s.coverUrl;
    }

    if (s.isPlaying !== undefined) {
        scState.isPlaying = s.isPlaying;
        ui.scPlayPauseBtn.querySelector('.fa-play').style.display = s.isPlaying ? 'none' : 'inline-block';
        ui.scPlayPauseBtn.querySelector('.fa-pause').style.display = s.isPlaying ? 'inline-block' : 'none';
    }
    if (s.progress !== undefined) {
        scState.progressMs = s.progress;
        scState.timestamp = Date.now();
        scState.clientTimestamp = Date.now();
    }
    if (s.duration !== undefined) {
        scState.durationMs = s.duration;
    }

    if (!seeking.soundcloud) {
        ui.scProgressBar.max = scState.durationMs;
        ui.scProgressBar.value = scState.progressMs;
        ui.scCurrentTime.textContent = formatTime(scState.progressMs);
        ui.scDurationTime.textContent = formatTime(scState.durationMs);
    }

    if (s.isLiked !== undefined) {
        ui.scLikeBtn.classList.toggle('liked', s.isLiked);
    }
    if (s.volume !== undefined) {
        ui.scVolumeSlider.value = s.volume;
        ui.scVolumeValue.textContent = `${Math.round(s.volume * 100)}%`;
    }
    if (s.isShuffling !== undefined) {
        ui.scShuffleBtn.classList.toggle('active', s.isShuffling);
    }
    if (s.repeatStatus !== undefined) {
        const repeatIcon = ui.scRepeatBtn.querySelector('i');
        ui.scRepeatBtn.classList.toggle('active', s.repeatStatus > 0);
        if (s.repeatStatus === 2) {
            repeatIcon.className = 'fas fa-redo-alt';
            ui.scRepeatBtn.setAttribute('data-mode', 'track');
        } else {
            repeatIcon.className = 'fas fa-repeat';
            ui.scRepeatBtn.removeAttribute('data-mode');
        }
    }
}

function applyProgress(source, s) {
    if (source === 'spotify') {
        if (s.progress !== undefined) spotifyState.progress = s.progress;
        if (s.duration !== undefined) spotifyState.duration = s.duration;
        if (s.isPlaying !== undefined) {
            spotifyState.isPlaying = s.isPlaying;
            ui.playPauseBtn.querySelector('.fa-play').style.display = s.isPlaying ? 'none' : 'inline-block';
            ui.playPauseBtn.querySelector('.fa-pause').style.display = s.isPlaying ? 'inline-block' : 'none';
        }
        spotifyState.timestamp = Date.now();
        if (!seeking.spotify) {
            ui.progressBar.max = spotifyState.duration;
            ui.durationTime.textContent = formatTime(spotifyState.duration);
        }
    } else if (source === 'soundcloud') {
        if (s.progress !== undefined) scState.progressMs = s.progress;
        if (s.duration !== undefined) scState.durationMs = s.duration;
        if (s.isPlaying !== undefined) {
            scState.isPlaying = s.isPlaying;
            ui.scPlayPauseBtn.querySelector('.fa-play').style.display = s.isPlaying ? 'none' : 'inline-block';
            ui.scPlayPauseBtn.querySelector('.fa-pause').style.display = s.isPlaying ? 'inline-block' : 'none';
        }
        scState.timestamp = Date.now();
        scState.clientTimestamp = Date.now();
        if (!seeking.soundcloud) {
            ui.scProgressBar.max = scState.durationMs;
            ui.scDurationTime.textContent = formatTime(scState.durationMs);
        }
    }
}

function connect() {
    // `location.host` keeps the port; the scheme must follow the page so a
    // reverse proxy serving HTTPS doesn't get a blocked mixed-content socket.
    const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${wsProtocol}://${window.location.host}/?client=website&protocolVersion=2`);

    ws.onopen = () => {
        ui.container.classList.remove('hidden');
        ui.error.classList.add('hidden');
    };

    ws.onmessage = (event) => {
        let data;
        try { data = JSON.parse(event.data); } catch (e) { return; }
        const state = data.state || {};

        if (data.type === 'nowPlaying') {
            if (data.source === 'spotify') applySpotifyNowPlaying(state);
            else if (data.source === 'soundcloud') applySoundCloudNowPlaying(state);
            return;
        }

        if (data.type === 'progress') {
            if (data.source === 'spotify') {
                applyProgress('spotify', state);
            } else if (data.source === 'soundcloud') {
                applyProgress('soundcloud', state);
            }
            return;
        }

        if (data.type === 'lyrics') {
            handleLyricsUpdate(state);
            return;
        }

        if (data.type === 'sourceStatus') {
            return;
        }

        if (data.type === 'error') {
            console.error('Server error:', data.message);
        }
    };

    ws.onclose = () => {
        ui.container.classList.add('hidden');
        ui.error.classList.remove('hidden');
        setTimeout(connect, 5000);
    };
}

// Click-to-seek on lyric lines
ui.lyricsContent.addEventListener('click', (e) => {
    const line = e.target.closest('.lyric-line');
    if (line) {
        const time = parseInt(line.dataset.time);
        if (!isNaN(time)) {
            send({type: 'command', source: 'spotify', command: 'seek', position: time});
        }
    }
});

// --- Spotify Event Listeners ---
ui.playPauseBtn.onclick = () => send({type: 'command', source: 'spotify', command: 'togglePlay'});
document.getElementById('previousBtn').onclick = () => send({type: 'command', source: 'spotify', command: 'previous'});
document.getElementById('nextBtn').onclick = () => send({type: 'command', source: 'spotify', command: 'next'});
ui.shuffleBtn.onclick = () => send({type: 'command', source: 'spotify', command: 'toggleShuffle'});
ui.repeatBtn.onclick = () => send({type: 'command', source: 'spotify', command: 'toggleRepeat'});
ui.likeBtn.onclick = () => send({type: 'command', source: 'spotify', command: 'like'});
ui.lyricsBtn.onclick = () => toggleLyrics();

const sendSpotifyVolume = debounce((val) => send({type: 'command', source: 'spotify', command: 'setVolume', volume: val}), 150);
ui.volumeSlider.oninput = (e) => {
    const val = parseFloat(e.target.value);
    ui.volumeValue.textContent = `${Math.round(val * 100)}%`;
    sendSpotifyVolume(val);
};

// `change` fires on commit (mouse/touch/keyboard), unlike `mouseup` which is
// never delivered when the pointer is released outside the slider.
ui.progressBar.addEventListener('mousedown', () => { seeking.spotify = true; });
ui.progressBar.addEventListener('change', (e) => {
    seeking.spotify = false;
    const newPos = parseInt(e.target.value, 10);
    if (Number.isNaN(newPos)) return;
    spotifyState.progress = newPos;
    spotifyState.timestamp = Date.now();
    send({type: 'command', source: 'spotify', command: 'seek', position: newPos});
});
ui.progressBar.oninput = (e) => ui.currentTime.textContent = formatTime(e.target.value);

// --- SoundCloud Event Listeners ---
ui.scPlayPauseBtn.onclick = () => send({type: 'command', source: 'soundcloud', command: 'togglePlay'});
document.getElementById('scPreviousBtn').onclick = () => send({type: 'command', source: 'soundcloud', command: 'previous'});
document.getElementById('scNextBtn').onclick = () => send({type: 'command', source: 'soundcloud', command: 'next'});
ui.scLikeBtn.onclick = () => send({type: 'command', source: 'soundcloud', command: 'like'});
ui.scShuffleBtn.onclick = () => send({type: 'command', source: 'soundcloud', command: 'toggleShuffle'});
ui.scRepeatBtn.onclick = () => send({type: 'command', source: 'soundcloud', command: 'toggleRepeat'});

const sendScVolume = debounce((val) => send({type: 'command', source: 'soundcloud', command: 'setVolume', volume: val}), 150);
ui.scVolumeSlider.oninput = (e) => {
    const val = parseFloat(e.target.value);
    ui.scVolumeValue.textContent = `${Math.round(val * 100)}%`;
    sendScVolume(val);
};

ui.scProgressBar.addEventListener('mousedown', () => { seeking.soundcloud = true; });
ui.scProgressBar.addEventListener('change', (e) => {
    seeking.soundcloud = false;
    const newPos = parseInt(e.target.value, 10);
    if (Number.isNaN(newPos)) return;
    scState.progressMs = newPos;
    scState.timestamp = Date.now();
    send({type: 'command', source: 'soundcloud', command: 'seek', position: newPos});
});
ui.scProgressBar.oninput = (e) => ui.scCurrentTime.textContent = formatTime(e.target.value);

// Safety net: releasing the pointer anywhere ends the seek lock.
document.addEventListener('mouseup', () => {
    seeking.spotify = false;
    seeking.soundcloud = false;
});

document.addEventListener('DOMContentLoaded', () => {
    connect();
    requestAnimationFrame(animate);
});
