// @ts-check
// Data flow: fetchPosts → allPosts → applyFilters → renderList.
// post.media is always Record<media_id, MediaEntry> in both list and detail responses (never an array).
// PostDetail (from /api/posts/{id}) extends Post with body_html + comments.

// ── Type definitions ──────────────────────────────────────────────────────

/**
 * @typedef {Object} MediaEntry
 * @property {string} url
 * @property {string} [filename]
 * @property {string} [date_downloaded]
 * @property {number|null} [duration]
 * @property {number|null} [filesize]
 * @property {string|null} [title]
 * @property {string|null} [description]
 * @property {string|null} [extractor]
 * @property {string|null} [author]
 * @property {string|null} [date_uploaded]
 */

/**
 * @typedef {Object} Comment
 * @property {string} id
 * @property {string} author
 * @property {string} body
 * @property {string} [body_html]
 * @property {number} score
 * @property {string} date
 * @property {Comment[]} replies
 */

/**
 * Post as returned by /api/posts (list) and /api/posts/{id} (detail).
 * post.media is a Record keyed by media_id, built from media/data.json by the Flask API.
 * @typedef {Object} Post
 * @property {string} post_id
 * @property {string} url
 * @property {string} subreddit
 * @property {string} author
 * @property {string} date_uploaded
 * @property {string} title_raw
 * @property {string} flair
 * @property {Record<string, MediaEntry>} media
 * @property {string} title
 * @property {string} category
 * @property {string[]} tags
 * @property {string} date_scraped
 * @property {string} date_added
 * @property {number} upvotes
 * @property {number} comments_count
 * @property {string[]} user_tags
 * @property {boolean} user_favourited
 * @property {string|null} date_favourited
 */

/**
 * Full post from /api/posts/{id}: Post plus rendered body and comments.
 * @typedef {Post & { body_html: string, comments: Comment[] }} PostDetail
 */

/** Internal player track built from a MediaEntry. @typedef {{ src: string, title: string, filename: string }} Track */

/**
 * @typedef {Object} FilterState
 * @property {string} subreddit
 * @property {string} category
 * @property {string} tag
 * @property {string} author
 * @property {string} flair
 * @property {boolean} favourites
 * @property {string} search
 * @property {string} media  media_id to filter posts that reference this audio
 */

/** @typedef {{ field: string, dir: 'asc'|'desc' }} SortState */

/**
 * @typedef {Object} FilterOptions
 * @property {string[]} subreddits
 * @property {string[]} categories
 * @property {string[]} tags
 * @property {string[]} authors
 * @property {string[]} flairs
 */

/**
 * WaveSurfer instance (CDN global). Only the methods used here are listed.
 * @typedef {Object} WaveSurfer
 * @property {() => void} pause
 * @property {() => void} play
 * @property {() => void} playPause
 * @property {() => number} getDuration
 * @property {() => number} getCurrentTime
 * @property {(progress: number) => void} seekTo
 * @property {(v: number) => void} setVolume
 * @property {(url: string, peaks?: number[][]) => Promise<void>} load
 * @property {(event: string, cb: Function) => void} on
 */

/**
 * A single entry in the player history stored in localStorage.
 * @typedef {{ mediaId: string, src: string, label: string }} HistoryEntry
 */

// ── State ────────────────────────────────────────────────────────────────

/** @type {Post[]} */
let allPosts = [];
/** @type {FilterState} */
let filterState   = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '', media: '' };
/** @type {SortState} */
let sortState     = { field: 'date_added', dir: 'desc' };
/** @type {FilterOptions} */
let filterOptions = { subreddits: [], categories: [], tags: [], authors: [], flairs: [] };
/** @type {number} */
let savedScroll   = 0;
/** @type {Record<string, PostDetail>} */
let detailCache   = {};
/** @type {WaveSurfer | null} */
let wavesurfer    = null;
/** @type {AbortController | null} */
let _waveformAbort = null;
/** @type {string | null} src of the currently loaded track */
let currentTrackSrc = null;
/** @type {string | null} media_id of the currently loaded track */
let currentMediaId  = null;
/** @type {HistoryEntry[]} most-recent-first; persisted to localStorage */
let playerHistory   = [];
/** @type {number} index into playerHistory of the track being played; -1 if none */
let historyCursor   = -1;
/** @type {ReturnType<typeof setTimeout> | null} */
let _tsSaveTimer    = null;
/** @type {IntersectionObserver | null} */
let _cardObserver   = null;
/** @type {Record<string, MediaEntry> | null} null = not yet fetched */
let allMedia        = null;
/** @type {Record<string, number>} post reference count per media_id, built from allPosts */
let mediaPostCount  = {};
/** @type {SortState} */
let audiosSortState = { field: 'date_downloaded', dir: 'desc' };
/** @type {Record<string, { fav: boolean, tags: string[] }>} */
let mediaInteract   = {};
/** @type {{ source: string, tag: string, favourites: boolean, durationMin: string, durationMax: string }} */
let audiosFilterState   = { source: '', tag: '', favourites: false, durationMin: '', durationMax: '' };
/** @type {{ sources: string[], tags: string[] }} */
let audiosFilterOptions = { sources: [], tags: [] };
/** @type {number} 0–1 */
let _volLevel = 1.0;
/** True when the page was loaded with a #post-/#audio- hash already in the URL (opened in new tab). */
let _hashPresentOnLoad = location.hash.startsWith('#post-') || location.hash.startsWith('#audio-');

// ── LocalStorage ──────────────────────────────────────────────────────────

const LS_HISTORY    = 'playerHistory';
const LS_TIMESTAMPS = 'trackTimestamps';
const HISTORY_MAX   = 50;

/** @returns {HistoryEntry[]} */
function loadHistory() {
    try { return /** @type {HistoryEntry[]} */ (JSON.parse(localStorage.getItem(LS_HISTORY) || '[]')); }
    catch { return []; }
}

function saveHistory() {
    localStorage.setItem(LS_HISTORY, JSON.stringify(playerHistory));
}

/**
 * @param {string} mediaId
 * @returns {number} seconds
 */
function loadTimestamp(mediaId) {
    try { return Number((JSON.parse(localStorage.getItem(LS_TIMESTAMPS) || '{}'))[mediaId] || 0); }
    catch { return 0; }
}

/**
 * @param {string} mediaId
 * @param {number} time  seconds
 */
function saveTimestamp(mediaId, time) {
    if (time <= 0) return;
    try {
        const data = JSON.parse(localStorage.getItem(LS_TIMESTAMPS) || '{}');
        data[mediaId] = Math.floor(time);
        localStorage.setItem(LS_TIMESTAMPS, JSON.stringify(data));
    } catch {}
}

/** @param {string} mediaId */
function clearTimestamp(mediaId) {
    try {
        const data = JSON.parse(localStorage.getItem(LS_TIMESTAMPS) || '{}');
        delete data[mediaId];
        localStorage.setItem(LS_TIMESTAMPS, JSON.stringify(data));
    } catch {}
}

// ── URL / filter sync ─────────────────────────────────────────────────────

function buildFilterUrl() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filterState)) {
        if (v !== '' && v !== false) p.set(k, String(v));
    }
    const onAudios     = location.pathname === '/audios/';
    const curSort      = onAudios ? audiosSortState : sortState;
    const defaultField = onAudios ? 'date_downloaded' : 'date_added';
    if (curSort.field !== defaultField) p.set('sort', curSort.field);
    if (curSort.dir   !== 'desc')       p.set('dir',  curSort.dir);
    if (currentMediaId) p.set('track', currentMediaId);
    const qs = p.toString();
    return (qs ? `?${qs}` : location.pathname) + location.hash;
}

/** Like buildFilterUrl but overrides one filter key; no hash (for new-tab links). */
function buildUrlWithFilter(key, value) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filterState, [key]: value })) {
        if (v !== '' && v !== false) p.set(k, String(v));
    }
    if (sortState.field !== 'date_added') p.set('sort', sortState.field);
    if (sortState.dir  !== 'desc')        p.set('dir',  sortState.dir);
    const qs = p.toString();
    return qs ? `?${qs}` : '/';
}

function pushFilters()    { history.pushState(null,    '', buildFilterUrl()); }
function replaceFilters() { history.replaceState(null, '', buildFilterUrl()); }

// ── Page titles ───────────────────────────────────────────────────────────

const SITE_NAME = 'Audio Subreddits Archive';

/** Returns a sort segment string for the posts list, or null if sort is default. */
function postSortSegment() {
    if (isRandomSort(sortState.field)) return 'Random';
    if (sortState.field === 'date_added' && sortState.dir === 'desc') return null;
    const labels = { date_added: 'Date added', date_uploaded: 'Date uploaded', upvotes: 'Upvotes', comments_count: 'Comments' };
    const l = labels[sortState.field] || sortState.field;
    return sortState.dir === 'asc' ? `${l} ↑` : l;
}

/** Returns a sort segment string for the audios list, or null if sort is default. */
function audioSortSegment() {
    if (isRandomSort(audiosSortState.field)) return 'Random';
    if (audiosSortState.field === 'date_downloaded' && audiosSortState.dir === 'desc') return null;
    const labels = { date_downloaded: 'Date downloaded', date_uploaded: 'Date uploaded', duration: 'Duration', filesize: 'File size', title: 'Title', post_count: 'Post count' };
    const l = labels[audiosSortState.field] || audiosSortState.field;
    return audiosSortState.dir === 'asc' ? `${l} ↑` : l;
}

function buildPostsTitle() {
    const segs = [];
    const { subreddit, category, tag, author, flair, favourites, search } = filterState;
    if (subreddit)  segs.push(`r/${subreddit}`);
    if (author)     segs.push(author);
    if (category)   segs.push(category);
    if (tag)        segs.push(tag);
    if (flair)      segs.push(flair);
    if (favourites) segs.push('Favourites');
    if (search)     segs.push(`"${search}"`);
    const s = postSortSegment();
    if (s) segs.push(s);
    return ['Post Results', ...segs, SITE_NAME].join(' | ');
}

function buildAudiosTitle() {
    const segs = [];
    const { source, tag, favourites } = audiosFilterState;
    if (source)             segs.push(source);
    if (tag)                segs.push(tag);
    if (favourites)         segs.push('Favourites');
    if (filterState.search) segs.push(`"${filterState.search}"`);
    const s = audioSortSegment();
    if (s) segs.push(s);
    return ['Audio Results', ...segs, SITE_NAME].join(' | ');
}

function readFiltersFromUrl() {
    const p = new URLSearchParams(location.search);
    filterState.subreddit  = p.get('subreddit')  || '';
    filterState.category   = p.get('category')   || '';
    filterState.tag        = p.get('tag')         || '';
    filterState.author     = p.get('author')      || '';
    filterState.flair      = p.get('flair')       || '';
    filterState.favourites = p.get('favourites')  === 'true';
    filterState.search     = p.get('search')      || '';
    filterState.media      = p.get('media')       || '';
    // Always reset to defaults so navigating back to a URL without sort/dir params works.
    if (location.pathname === '/audios/') {
        audiosSortState.field = p.get('sort') || 'date_downloaded';
        audiosSortState.dir   = p.get('dir')  || 'desc';
    } else {
        sortState.field = p.get('sort') || 'date_added';
        sortState.dir   = p.get('dir')  || 'desc';
    }
}

function setFilter(key, value) { filterState[key] = value; pushFilters(); renderList(); }

function fChip(cls, text, key, value, tooltip) {
    const s = el('span', { class: `chip ${cls}`, title: tooltip });
    s.textContent = text;
    s.addEventListener('click', e => { e.stopPropagation(); setFilter(key, value); });
    s.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault(); e.stopPropagation();
        window.open(buildUrlWithFilter(key, value), '_blank');
    });
    return s;
}

// ── Init ─────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);

function init() {
    playerHistory = loadHistory();
    readFiltersFromUrl();
    const overlay = el('div', { id: 'overlay' });
    overlay.hidden = true;
    overlay.addEventListener('click', e => { if (!e.target.closest('.overlay-inner')) closeOverlay(); });
    document.body.append(overlay, createPlayerEl(), createHistoryPopup(), createInfoPopup());
    initWaveSurfer();
    syncHistoryButtons();
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', () => { readFiltersFromUrl(); renderView(); onHashChange(); });
    window.addEventListener('keydown', e => {
        if (e.key === 'Escape') { closeOverlay(); return; }
        const inText     = ['INPUT', 'TEXTAREA'].includes(e.target.tagName) || e.target.isContentEditable;
        const playerOpen = !document.getElementById('audio-player').hidden;
        if (!inText && playerOpen && wavesurfer) {
            const k = e.key.toLowerCase();
            if (k === ' ' || k === 's') {
                e.preventDefault(); wavesurfer.playPause();
            } else if (k === 'arrowleft' || k === 'a') {
                e.preventDefault(); seekRelative(e.shiftKey ? -1 : -7);
            } else if (k === 'arrowright' || k === 'd') {
                e.preventDefault(); seekRelative(e.shiftKey ? 1 : 7);
            } else if (k === 'q') {
                e.preventDefault(); seekRelative(-45);
            } else if (k === 'e') {
                e.preventDefault(); seekRelative(45);
            } else {
                const n = parseInt(e.key);
                if (n >= 1 && n <= 4) { e.preventDefault(); wavesurfer.seekTo(n * 0.1); }
            }
        }
    });
    window.addEventListener('keyup', e => {
        if (e.key === ' ' && document.activeElement?.tagName === 'BUTTON'
                && !document.getElementById('audio-player').hidden) {
            e.preventDefault();
        }
    });
    document.addEventListener('click', e => {
        if (e.target.tagName === 'BUTTON') e.target.blur();
        const popup   = document.getElementById('player-history-popup');
        const histBtn = document.getElementById('player-hist-btn');
        if (popup && !popup.hidden && !popup.contains(e.target) && e.target !== histBtn) {
            popup.hidden = true;
        }
        const infoPopup = document.getElementById('player-info-popup');
        const infoBtnEl = document.getElementById('player-info-btn');
        if (infoPopup && !infoPopup.hidden && !infoPopup.contains(/** @type {Node} */ (e.target)) && e.target !== infoBtnEl) {
            infoPopup.hidden = true;
        }
        const openMenu      = document.querySelector('.audio-card-menu:not([hidden])');
        const parentMenuBtn = openMenu?.closest('.audio-card')?.querySelector('.audio-card-menu-btn');
        if (openMenu && !openMenu.contains(/** @type {Node} */ (e.target)) && e.target !== parentMenuBtn) {
            openMenu.hidden = true;
        }
    });
    fetchPosts();
}

function createVolumeControl() {
    const wrap = el('div', { class: 'player-volume-wrap', title: 'Scroll or drag to change volume' });
    const fill = el('div', { class: 'player-volume-fill' });
    wrap.append(fill);

    function setVol(v) {
        _volLevel = Math.max(0, Math.min(1, v));
        fill.style.width = `${_volLevel * 100}%`;
        wavesurfer?.setVolume(_volLevel);
    }

    function volFromMouse(e) {
        const rect = wrap.getBoundingClientRect();
        return (e.clientX - rect.left) / rect.width;
    }

    let dragging = false;
    wrap.addEventListener('mousedown', e => { e.preventDefault(); dragging = true; setVol(volFromMouse(e)); });
    document.addEventListener('mousemove', e => { if (dragging) setVol(volFromMouse(e)); });
    document.addEventListener('mouseup',   () => { dragging = false; });
    wrap.addEventListener('wheel', e => {
        e.preventDefault();
        e.stopPropagation();
        setVol(_volLevel + (e.deltaY < 0 ? 0.05 : -0.05));
    }, { passive: false });

    setVol(1.0);
    return wrap;
}

function createPlayerEl() {
    const player  = el('div', { id: 'audio-player' });
    player.hidden = true;
    player.addEventListener('wheel', e => e.preventDefault(), { passive: false });

    const closeBtn = el('button', { class: 'player-close' }, '×');
    closeBtn.addEventListener('click', () => {
        if (_tsSaveTimer) { clearTimeout(_tsSaveTimer); _tsSaveTimer = null; }
        if (currentMediaId) saveTimestamp(currentMediaId, wavesurfer?.getCurrentTime() || 0);
        wavesurfer?.pause();
        currentTrackSrc = null;
        currentMediaId  = null;
        replaceFilters();
        player.hidden = true;
    });

    const playBtn = el('button', { class: 'player-play-btn', id: 'player-play-btn' }, '▶');
    playBtn.disabled = true;
    playBtn.addEventListener('click', () => wavesurfer?.playPause());

    const volEl = createVolumeControl();

    const prevBtn = el('button', { class: 'player-nav-btn', id: 'player-prev-btn', title: 'Previous' }, '⏮');
    prevBtn.disabled = true;
    prevBtn.addEventListener('click', prevTrack);

    const nextBtn = el('button', { class: 'player-nav-btn', id: 'player-next-btn', title: 'Next' }, '⏭');
    nextBtn.disabled = true;
    nextBtn.addEventListener('click', nextTrack);

    const histBtn = el('button', { class: 'player-nav-btn', id: 'player-hist-btn', title: 'History' }, '☰');
    histBtn.addEventListener('click', toggleHistoryPopup);

    const infoBtn = el('button', { class: 'player-nav-btn', id: 'player-info-btn', title: 'Audio info' }, 'ℹ');
    infoBtn.addEventListener('click', toggleInfoPopup);

    const rightControls = el('div', { class: 'player-right-controls' });
    rightControls.append(prevBtn, nextBtn, histBtn);

    const topRow = el('div', { class: 'player-top-row' });
    topRow.append(
        closeBtn, playBtn, infoBtn, volEl,
        el('span', { id: 'player-label', class: 'player-label' }),
        el('span', { id: 'player-time',  class: 'player-time' }),
        rightControls,
    );
    const waveResetPad = el('div', { class: 'waveform-reset-pad', title: 'Seek to start' });
    waveResetPad.addEventListener('click', () => { if (wavesurfer) wavesurfer.seekTo(0); });
    const waveArea = el('div', { class: 'waveform-area' });
    waveArea.append(waveResetPad, el('div', { id: 'waveform' }));
    player.append(waveArea, topRow);
    return player;
}

// ── Data ─────────────────────────────────────────────────────────────────

async function refreshData(btn) {
    if (btn) { btn.disabled = true; btn.classList.add('refreshing'); }
    try {
        if (location.pathname === '/audios/') {
            const res = await fetch('/api/media');
            if (res.ok) allMedia = await res.json();
        } else {
            const res = await fetch('/api/posts');
            if (res.ok) {
                allPosts = await res.json();
                detailCache = {};
                buildFilterOptions();
                buildMediaPostCount();
            }
        }
        renderView();
    } catch {}
    if (btn) { btn.disabled = false; btn.classList.remove('refreshing'); }
}

async function fetchPosts() {
    document.getElementById('list-view').innerHTML = '<p class="loading">Loading…</p>';
    try {
        const res = await fetch('/api/posts');
        allPosts = await res.json();
        console.debug("posts:", allPosts);
        buildFilterOptions();
        buildMediaPostCount();
        renderView();
        onHashChange();
        await restoreTrackFromUrl();
    } catch {
        document.getElementById('list-view').innerHTML = '<p class="error">Failed to load posts.</p>';
    }
}

/**
 * @param {string} id
 * @returns {Promise<PostDetail | null>}
 */
async function fetchDetail(id) {
    if (detailCache[id]) return detailCache[id];
    const res = await fetch(`/api/posts/${id}`);
    if (!res.ok) return null;
    const post = await res.json();
    detailCache[id] = post;
    return post;
}

/**
 * @param {string} mediaId
 * @returns {MediaEntry | null}
 */
function findMediaInPosts(mediaId) {
    for (const post of allPosts) {
        const entry = (post.media || {})[mediaId];
        if (entry) return entry;
    }
    return null;
}

// ── Filter options ────────────────────────────────────────────────────────

function buildMediaPostCount() {
    mediaPostCount = {};
    for (const post of allPosts) {
        for (const mediaId of Object.keys(post.media || {})) {
            mediaPostCount[mediaId] = (mediaPostCount[mediaId] || 0) + 1;
        }
    }
}

function buildFilterOptions() {
    const s = { subreddits: new Set(), categories: new Set(), tags: new Set(), authors: new Set(), flairs: new Set() };
    for (const p of allPosts) {
        if (p.subreddit) s.subreddits.add(p.subreddit);
        if (p.category)  s.categories.add(p.category);
        if (p.author)    s.authors.add(p.author);
        if (p.flair)     s.flairs.add(p.flair);
        for (const t of (p.tags || [])) s.tags.add(t);
    }
    filterOptions = {
        subreddits: [...s.subreddits].sort(),
        categories: [...s.categories].sort(),
        tags:       [...s.tags].sort(),
        authors:    [...s.authors].sort(),
        flairs:     [...s.flairs].sort(),
    };
}

// ── Filtering & sorting ───────────────────────────────────────────────────

function applyFilters(posts) {
    const { subreddit, category, tag, author, flair, favourites, search, media } = filterState;
    const q = search.toLowerCase();
    let out = posts.filter(p => {
        if (subreddit  && p.subreddit !== subreddit) return false;
        if (category   && p.category  !== category)  return false;
        if (tag        && !(p.tags || []).includes(tag)) return false;
        if (author     && p.author    !== author)    return false;
        if (flair      && p.flair     !== flair)     return false;
        if (favourites && !p.user_favourited)        return false;
        if (media      && !(p.media || {})[media])   return false;
        if (q && !p.title_raw?.toLowerCase().includes(q) && !p.author?.toLowerCase().includes(q)) return false;
        return true;
    });
    const { field, dir } = sortState;
    if (isRandomSort(field)) {
        const rand = mulberry32(randomSeed(field));
        const keys = new Map(out.map(p => [p, rand()]));
        out.sort((a, b) => dir === 'asc' ? keys.get(a) - keys.get(b) : keys.get(b) - keys.get(a));
    } else out.sort((a, b) => {
        const av = a[field] ?? '', bv = b[field] ?? '';
        if (av < bv) return dir === 'asc' ? -1 : 1;
        if (av > bv) return dir === 'asc' ?  1 : -1;
        return 0;
    });
    return out;
}

// ── Navigation ────────────────────────────────────────────────────────────

function onHashChange() {
    const hash = location.hash;
    if (hash.startsWith('#post-'))  openOverlay(hash.slice(6));
    else if (hash.startsWith('#audio-')) openAudioOverlayById(hash.slice(7));
    else _hideOverlay();
}

function _hideOverlay() {
    document.body.classList.remove('no-scroll');
    document.getElementById('overlay').hidden = true;
    window.scrollTo(0, savedScroll);
    document.title = location.pathname === '/audios/' ? buildAudiosTitle() : buildPostsTitle();
}

function closeOverlay() {
    const hash = location.hash;
    if (hash.startsWith('#post-') || hash.startsWith('#audio-')) {
        if (_hashPresentOnLoad) {
            // No back-entry exists; strip hash in-place instead of going back.
            _hashPresentOnLoad = false;
            history.replaceState(null, '', location.pathname + location.search);
            _hideOverlay();
        } else {
            history.back();
        }
    } else {
        _hideOverlay();
    }
}

// ── List view ─────────────────────────────────────────────────────────────

function renderView() {
    if (location.pathname === '/audios/') renderAudios();
    else renderList();
}

async function renderAudios() {
    document.title = buildAudiosTitle();
    const lv = document.getElementById('list-view');
    let main = lv.querySelector('.main');
    if (!main || lv.dataset.view !== 'audios') {
        lv.innerHTML = '';
        lv.dataset.view = 'audios';
        lv.append(renderHeader(), renderAudiosSidebar());
        main = el('div', { class: 'main' });
        lv.append(main);
    } else {
        _syncControls(lv);
    }
    if (allMedia === null) {
        main.innerHTML = '<p class="loading">Loading…</p>';
        try {
            const res = await fetch('/api/media');
            allMedia = await res.json();
        } catch {
            if (main.isConnected) main.innerHTML = '<p class="error">Failed to load media.</p>';
            return;
        }
    }
    if (main.isConnected) renderAudiosList(main);
}

/** @param {string} url */
function extractDomain(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch { return ''; }
}

const NAME_COLORS = [
    { bg: '#1a2e2e', text: '#6fb3b3', border: '#2e4a4a' }, // teal
    { bg: '#1a2535', text: '#7ab8d4', border: '#2a3a50' }, // blue
    { bg: '#2a1a35', text: '#a87fd4', border: '#3d2a50' }, // purple
    { bg: '#1a2e1a', text: '#6db86d', border: '#2e4a2e' }, // green
    { bg: '#2e1a1a', text: '#d47a7a', border: '#4a2e2e' }, // red
    { bg: '#2a2510', text: '#c8a83a', border: '#4a3f1e' }, // gold
    { bg: '#1a1a35', text: '#8080d4', border: '#2a2a50' }, // indigo
    { bg: '#2e1a2e', text: '#c47ab8', border: '#4a2a4a' }, // magenta
];

/** @param {string} name */
function nameColor(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return NAME_COLORS[h % NAME_COLORS.length];
}

/** @param {MediaEntry} entry @returns {string} */
function entrySource(entry) {
    return entry.extractor || extractDomain(entry.url || '') || '';
}

function buildAudiosFilterOptions() {
    const sources = new Set();
    const tags    = new Set();
    for (const entry of Object.values(allMedia || {})) {
        const d = entrySource(entry);
        if (d) sources.add(d);
    }
    for (const i of Object.values(mediaInteract)) {
        for (const t of i.tags) tags.add(t);
    }
    audiosFilterOptions = { sources: [...sources].sort(), tags: [...tags].sort() };
}

function renderAudiosSidebar() {
    buildAudiosFilterOptions();
    const sidebar = el('aside', { class: 'sidebar' });
    const refresh = () => { const m = document.querySelector('#list-view .main'); if (m) renderAudiosList(m); };

    function grp(lbl, child) {
        const g = el('div', { class: 'filter-group' });
        g.append(el('label', {}, lbl), child);
        return g;
    }
    function mkSel(key, opts) {
        const sel = el('select');
        sel.append(el('option', { value: '' }, 'All'));
        for (const o of opts) {
            const opt = el('option', { value: o }, o);
            if (audiosFilterState[key] === o) opt.selected = true;
            sel.append(opt);
        }
        sel.addEventListener('change', e => { audiosFilterState[key] = /** @type {HTMLSelectElement} */ (e.target).value; refresh(); });
        return sel;
    }
    function mkRange(minKey, maxKey, toInternal, fromInternal) {
        const row = el('div', { class: 'range-row' });
        const lo  = el('input', { type: 'number', class: 'range-input', placeholder: 'Min', min: '0', step: '0.5' });
        const hi  = el('input', { type: 'number', class: 'range-input', placeholder: 'Max', min: '0', step: '0.5' });
        if (audiosFilterState[minKey] !== '') lo.value = fromInternal(audiosFilterState[minKey]);
        if (audiosFilterState[maxKey] !== '') hi.value = fromInternal(audiosFilterState[maxKey]);
        lo.addEventListener('input', () => { audiosFilterState[minKey] = lo.value !== '' ? toInternal(lo.value) : ''; refresh(); });
        hi.addEventListener('input', () => { audiosFilterState[maxKey] = hi.value !== '' ? toInternal(hi.value) : ''; refresh(); });
        row.append(lo, el('span', { class: 'range-sep' }, '–'), hi);
        return row;
    }

    const toSec   = v => String(parseFloat(v) * 60);
    const fromSec = v => String(Math.round(parseFloat(v) / 60 * 10) / 10);

    const favCheck = el('input', { type: 'checkbox' });
    favCheck.checked = audiosFilterState.favourites;
    favCheck.addEventListener('change', e => { audiosFilterState.favourites = /** @type {HTMLInputElement} */ (e.target).checked; refresh(); });
    const favLabel = el('label', { class: 'fav-toggle' });
    favLabel.append(favCheck, ' Favourites only');
    const favGroup = el('div', { class: 'filter-group' });
    favGroup.append(favLabel);

    const resetBtn = el('button', { class: 'reset-btn' }, 'Reset filters');
    resetBtn.addEventListener('click', () => {
        audiosFilterState = { source: '', tag: '', favourites: false, durationMin: '', durationMax: '' };
        document.getElementById('list-view').dataset.view = '';
        renderAudios();
    });

    sidebar.append(
        grp('Source',        mkSel('source', audiosFilterOptions.sources)),
        grp('Tag',           mkSel('tag',    audiosFilterOptions.tags)),
        favGroup,
        grp('Duration (min)', mkRange('durationMin', 'durationMax', toSec, fromSec)),
        resetBtn,
    );
    return sidebar;
}

function renderAudiosList(main) {
    document.title = buildAudiosTitle();
    const entries   = applyAudiosFilters(Object.entries(allMedia));
    const total     = Object.keys(allMedia).length;
    const countText = entries.length === total ? `${total} audios` : `${entries.length} of ${total} audios`;
    main.innerHTML  = '';
    main.append(el('p', { class: 'count' }, countText));
    if (!entries.length) { main.append(el('p', { class: 'empty-state' }, 'No audios match your search.')); return; }
    for (const [mediaId, entry] of entries) main.append(renderAudioCard(mediaId, entry));
}

function applyAudiosFilters(entries) {
    const q = filterState.search.toLowerCase();
    let out = q
        ? entries.filter(([, e]) =>
            (e.title       || '').toLowerCase().includes(q) ||
            (e.description || '').toLowerCase().includes(q) ||
            (e.url         || '').toLowerCase().includes(q))
        : entries.slice();

    if (audiosFilterState.source)
        out = out.filter(([, e]) => entrySource(e) === audiosFilterState.source);
    if (audiosFilterState.tag)
        out = out.filter(([id]) => (mediaInteract[id]?.tags || []).includes(audiosFilterState.tag));
    if (audiosFilterState.favourites)
        out = out.filter(([id]) => mediaInteract[id]?.fav === true);
    if (audiosFilterState.durationMin !== '') {
        const min = parseFloat(audiosFilterState.durationMin);
        out = out.filter(([, e]) => (e.duration ?? 0) >= min);
    }
    if (audiosFilterState.durationMax !== '') {
        const max = parseFloat(audiosFilterState.durationMax);
        out = out.filter(([, e]) => (e.duration ?? 0) <= max);
    }
    const { field, dir } = audiosSortState;
    if (isRandomSort(field)) {
        const rand = mulberry32(randomSeed(field));
        const keys = new Map(out.map(e => [e, rand()]));
        out.sort((a, b) => dir === 'asc' ? keys.get(a) - keys.get(b) : keys.get(b) - keys.get(a));
    } else if (field === 'post_count') {
        out.sort(([idA], [idB]) => {
            const av = mediaPostCount[idA] || 0, bv = mediaPostCount[idB] || 0;
            return dir === 'asc' ? av - bv : bv - av;
        });
    } else out.sort(([, a], [, b]) => {
        const av = a[field] ?? '';
        const bv = b[field] ?? '';
        if (av < bv) return dir === 'asc' ? -1 : 1;
        if (av > bv) return dir === 'asc' ?  1 : -1;
        return 0;
    });
    return out;
}

function renderAudioCard(mediaId, entry) {
    const card     = el('div', { class: 'audio-card', 'data-media-id': mediaId });
    const interact = mediaInteract[mediaId] || (mediaInteract[mediaId] = { fav: false, tags: [] });
    const playFn   = entry.filename ? () => playTrack(rawToSrc(`media/${entry.filename}`), entry.title || mediaId) : null;

    // — top row: play · title · fav · tags · menu ————————————————————————————
    const topRow  = el('div', { class: 'audio-card-top' });
    const playTitle = (entry.title || mediaId) + (entry.filename ? '\n' + entry.filename : '');
    const playBtn = el('button', { class: 'track-btn', title: playTitle }, '▶');
    if (playFn) { playBtn.addEventListener('click', e => { e.stopPropagation(); playFn(); }); }
    else { playBtn.disabled = true; playBtn.title = 'No local file'; }

    const titleEl = el('span', { class: 'audio-card-title playable' }, entry.title || mediaId);
    titleEl.addEventListener('click', e => { e.stopPropagation(); openAudioOverlay(mediaId, entry); });

    const favBtn = el('button', { class: 'audio-fav-btn' + (interact.fav ? ' active' : ''), title: 'Favourite' });
    favBtn.textContent = interact.fav ? '♥' : '♡';
    favBtn.addEventListener('click', e => {
        e.stopPropagation();
        interact.fav = !interact.fav;
        favBtn.className = 'audio-fav-btn' + (interact.fav ? ' active' : '');
        favBtn.textContent = interact.fav ? '♥' : '♡';
    });

    const menu    = renderAudioMenu(mediaId, entry);
    const menuBtn = el('button', { class: 'audio-card-menu-btn', title: 'More options' }, '···');
    menuBtn.addEventListener('click', e => { e.stopPropagation(); openAudioMenu(menu, menuBtn); });

    topRow.append(playBtn, titleEl, favBtn, renderAudioTags(mediaId), menuBtn, menu);
    card.append(topRow);

    // — meta row: source · author · duration · uploaded · downloaded ————————
    const metaRow = el('div', { class: 'audio-card-meta' });
    const source  = entrySource(entry);
    if (source) {
        const chip = el('span', { class: 'chip chip-src', title: 'Filter by source' }, source);
        const sc = nameColor(source);
        chip.style.setProperty('--sub-bg',     sc.bg);
        chip.style.setProperty('--sub-text',   sc.text);
        chip.style.setProperty('--sub-border', sc.border);
        chip.addEventListener('click', e => {
            e.stopPropagation();
            audiosFilterState.source = source;
            const m = document.querySelector('#list-view .main');
            if (m) renderAudiosList(m);
        });
        metaRow.append(chip);
    }
    if (entry.author) metaRow.append(el('span', { class: 'audio-meta-item' }, entry.author));
    if (entry.duration != null) metaRow.append(el('span', { class: 'audio-meta-item' }, fmtTime(entry.duration)));
    const postCount = mediaPostCount[mediaId] || 0;
    if (postCount > 0) {
        const badge = el('span', { class: 'audio-post-count', title: 'Posts referencing this audio' }, `${postCount} post${postCount === 1 ? '' : 's'}`);
        badge.addEventListener('click', e => { e.stopPropagation(); goToPostsByMedia(mediaId); });
        metaRow.append(badge);
    }
    if (entry.date_uploaded) metaRow.append(el('span', { class: 'audio-meta-item', title: `Uploaded: ${entry.date_uploaded}` }, timeAgo(entry.date_uploaded)));
    if (entry.date_downloaded) metaRow.append(el('span', { class: 'audio-meta-item', title: `Downloaded: ${entry.date_downloaded}` }, timeAgo(entry.date_downloaded)));
    card.append(metaRow);

    // — URL ——————————————————————————————————————————————————————————————————
    if (entry.url) {
        const urlRow  = el('div', { class: 'audio-card-url-row' });
        const openBtn = el('button', { class: 'audio-url-open-btn', title: 'Open URL' }, '↗');
        openBtn.addEventListener('click', e => { e.stopPropagation(); window.open(entry.url, '_blank', 'noopener'); });
        urlRow.append(openBtn, el('span', { class: 'audio-card-url' }, entry.url));
        card.append(urlRow);
    }

    // — Description (collapsed, click to expand) —————————————————————————————
    if (entry.description) {
        const desc = el('div', { class: 'audio-card-desc collapsed' });
        desc.textContent = entry.description;
        linkifyTimestamps(desc);
        desc.addEventListener('click', e => { e.stopPropagation(); desc.classList.toggle('collapsed'); });
        card.append(desc);
    }

    card.addEventListener('click', () => openAudioOverlay(mediaId, entry));
    card.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        window.open(`/audios/#audio-${mediaId}`, '_blank');
    });
    return card;
}

function renderAudioMenu(mediaId, entry) {
    const menu = el('div', { class: 'audio-card-menu' });
    menu.hidden = true;
    if (entry.url) {
        const srcLink = Object.assign(el('a', { class: 'audio-card-menu-item', href: entry.url, target: '_blank', rel: 'noopener' }), { textContent: '↗ Source' });
        srcLink.addEventListener('click', e => e.stopPropagation());
        menu.append(srcLink);
    }
    const postsBtn = el('button', { class: 'audio-card-menu-item', title: 'Show posts that use this audio' }, 'Posts referenced in');
    postsBtn.addEventListener('click', e => { e.stopPropagation(); menu.hidden = true; goToPostsByMedia(mediaId); });
    const archiveBtn = el('button', { class: 'audio-card-menu-item audio-card-menu-archive' }, 'Archive');
    archiveBtn.addEventListener('click', e => { e.stopPropagation(); menu.hidden = true; archiveMedia(mediaId); });
    menu.append(postsBtn, archiveBtn);
    return menu;
}

function openAudioMenu(menu, menuBtn) {
    document.querySelectorAll('.audio-card-menu:not([hidden])').forEach(m => { if (m !== menu) m.hidden = true; });
    menu.hidden = !menu.hidden;
}

function openAudioOverlay(mediaId, entry) {
    location.hash = `#audio-${mediaId}`;
}

async function openAudioOverlayById(mediaId) {
    if (allMedia === null) {
        try {
            const res = await fetch('/api/media');
            allMedia = await res.json();
        } catch { return; }
    }
    const entry = allMedia[mediaId];
    if (!entry) { _hideOverlay(); return; }
    savedScroll = window.scrollY;
    document.body.classList.add('no-scroll');
    const overlay = document.getElementById('overlay');
    overlay.innerHTML = '';
    overlay.hidden = false;
    overlay.append(renderAudioOverlay(mediaId, entry));
    document.title = `Audio | ${entry.title || mediaId} | ${SITE_NAME}`;
}

function renderAudioOverlay(mediaId, entry) {
    const interact  = mediaInteract[mediaId] || (mediaInteract[mediaId] = { fav: false, tags: [] });
    const inner     = el('div', { class: 'overlay-inner overlay-inner--audio' });
    const playFn    = entry.filename ? () => playTrack(rawToSrc(`media/${entry.filename}`), entry.title || mediaId) : null;

    const closeBtn = el('button', { class: 'overlay-close' }, '×');
    closeBtn.addEventListener('click', closeOverlay);
    const playBtn = el('button', { class: 'audio-popup-play-btn' }, '▶');
    if (playFn) playBtn.addEventListener('click', playFn);
    else { playBtn.disabled = true; playBtn.title = 'No local file'; }

    const popupMenu    = renderAudioMenu(mediaId, entry);
    const popupMenuBtn = el('button', { class: 'audio-card-menu-btn', title: 'More options' }, '···');
    popupMenuBtn.addEventListener('click', e => { e.stopPropagation(); openAudioMenu(popupMenu, popupMenuBtn); });

    const header = el('div', { class: 'audio-popup-header' });
    header.append(closeBtn, playBtn, el('h2', { class: 'audio-popup-title' }, entry.title || mediaId), popupMenuBtn, popupMenu);

    const body    = el('div', { class: 'audio-popup-body' });
    const metaRow = el('div', { class: 'audio-popup-meta' });
    const popupSrc = entrySource(entry);
    if (popupSrc) {
        const popupChip = el('span', { class: 'chip chip-src' }, popupSrc);
        const pc = nameColor(popupSrc);
        popupChip.style.setProperty('--sub-bg',     pc.bg);
        popupChip.style.setProperty('--sub-text',   pc.text);
        popupChip.style.setProperty('--sub-border', pc.border);
        metaRow.append(popupChip);
    }
    if (entry.author) metaRow.append(el('span', { class: 'audio-meta-item' }, entry.author));
    if (entry.duration != null) metaRow.append(el('span', { class: 'audio-meta-item' }, fmtTime(entry.duration)));
    if (entry.filename) {
        const dot = entry.filename.lastIndexOf('.');
        const ext = dot >= 0 ? entry.filename.slice(dot + 1) : '';
        if (ext) metaRow.append(el('span', { class: 'chip chip-filetype' }, ext));
    }
    if (entry.filesize != null) metaRow.append(el('span', { class: 'audio-meta-item' }, fmtSize(entry.filesize)));
    if (entry.date_uploaded) metaRow.append(el('span', { class: 'audio-meta-item', title: `Uploaded: ${entry.date_uploaded}` }, timeAgo(entry.date_uploaded)));
    if (entry.date_downloaded) metaRow.append(el('span', { class: 'audio-meta-item', title: `Downloaded: ${entry.date_downloaded}` }, timeAgo(entry.date_downloaded)));
    body.append(metaRow, renderAudioPopupFavRow(mediaId, interact));
    if (entry.description) {
        const descEl = el('div', { class: 'audio-popup-desc' });
        descEl.textContent = entry.description;
        linkifyTimestamps(descEl);
        body.append(descEl);
    }

    const footer   = el('div', { class: 'audio-popup-footer' });
    const postsBtn = el('button', { class: 'audio-action-btn', title: 'Show posts that use this audio' }, 'Posts referenced in');
    postsBtn.addEventListener('click', () => goToPostsByMedia(mediaId));
    if (entry.url) {
        const urlRow  = el('div', { class: 'audio-popup-url-row' });
        const openBtn = el('button', { class: 'audio-url-open-btn', title: 'Open URL' }, '↗');
        openBtn.addEventListener('click', () => window.open(entry.url, '_blank', 'noopener'));
        urlRow.append(openBtn, el('span', { class: 'audio-popup-url' }, entry.url));
        footer.append(urlRow);
    }
    if (entry.filename) footer.append(el('div', { class: 'audio-popup-filename' }, entry.filename));
    footer.append(postsBtn);

    inner.append(header, body, footer);
    return inner;
}

function renderAudioPopupFavRow(mediaId, interact) {
    const row    = el('div', { class: 'audio-popup-fav-row' });
    const favBtn = el('button', { class: 'audio-fav-btn' + (interact.fav ? ' active' : ''), title: 'Favourite' });
    favBtn.textContent = interact.fav ? '♥' : '♡';
    favBtn.addEventListener('click', () => {
        interact.fav = !interact.fav;
        favBtn.className = 'audio-fav-btn' + (interact.fav ? ' active' : '');
        favBtn.textContent = interact.fav ? '♥' : '♡';
    });
    row.append(favBtn, renderAudioTags(mediaId));
    return row;
}

async function archiveMedia(mediaId) {
    const res = await fetch(`/api/media/${encodeURIComponent(mediaId)}/archive`, { method: 'POST' });
    if (!res.ok) { alert('Archive failed.'); return; }
    delete allMedia[mediaId];
    const overlay = document.getElementById('overlay');
    if (!overlay.hidden) closeOverlay();
    const m = document.querySelector('#list-view .main');
    if (m) renderAudiosList(m);
}

function renderAudioTags(mediaId) {
    const interact = mediaInteract[mediaId] || (mediaInteract[mediaId] = { fav: false, tags: [] });
    const area     = el('div', { class: 'audio-tags' });

    function refresh() {
        area.innerHTML = '';
        for (const t of interact.tags) {
            const chip = el('span', { class: 'chip chip-utag removable' }, `${t} ×`);
            chip.addEventListener('click', e => { e.stopPropagation(); interact.tags = interact.tags.filter(x => x !== t); refresh(); });
            area.append(chip);
        }
        const input = el('input', { type: 'text', class: 'tag-input audio-tag-input', placeholder: 'Add tag…' });
        input.addEventListener('click', e => e.stopPropagation());
        input.addEventListener('keydown', e => {
            if (e.key !== 'Enter') return;
            const tag = input.value.trim();
            if (tag && !interact.tags.includes(tag)) { interact.tags.push(tag); refresh(); }
            else input.value = '';
        });
        area.append(input);
    }
    refresh();
    return area;
}

function renderList() {
    document.title = buildPostsTitle();
    const lv = document.getElementById('list-view');
    const filtered  = applyFilters(allPosts);
    const countText = filtered.length === allPosts.length
        ? `${allPosts.length} posts`
        : `${filtered.length} of ${allPosts.length} posts`;

    let main = lv.querySelector('.main');
    if (!main || lv.dataset.view !== 'home') {
        lv.innerHTML = '';
        lv.dataset.view = 'home';
        lv.append(renderHeader(), renderSidebar());
        main = el('div', { class: 'main' });
        lv.append(main);
    } else {
        _syncControls(lv);
    }

    main.innerHTML = '';
    main.append(el('p', { class: 'count' }, countText));
    if (!filtered.length) main.append(el('p', { class: 'empty-state' }, 'No posts match your filters.'));
    else filtered.forEach(p => main.append(renderCard(p)));
}

function _syncControls(lv) {
    const searchEl = lv.querySelector('.search-input');
    if (searchEl && document.activeElement !== searchEl) searchEl.value = filterState.search;
    const curSort = location.pathname === '/audios/' ? audiosSortState : sortState;
    const sortSel = lv.querySelector('.sort-select');
    if (sortSel) sortSel.value = isRandomSort(curSort.field) ? 'random' : curSort.field;
    const dirBtn = lv.querySelector('.dir-btn');
    if (dirBtn) dirBtn.textContent = curSort.dir === 'desc' ? '↓' : '↑';
    for (const sel of lv.querySelectorAll('select[data-filter-key]')) {
        sel.value = filterState[sel.dataset.filterKey] || '';
    }
    const favCheck = lv.querySelector('.fav-toggle input');
    if (favCheck) favCheck.checked = filterState.favourites;
    for (const inp of lv.querySelectorAll('input[data-filter-key]')) {
        if (document.activeElement !== inp) /** @type {HTMLInputElement} */ (inp).value = filterState[inp.dataset.filterKey] || '';
    }
}

/** Navigate to the posts view filtered to posts that reference the given media_id. */
function goToPostsByMedia(mediaId) {
    filterState = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '', media: mediaId };
    const p = new URLSearchParams({ media: mediaId });
    history.pushState(null, '', `/?${p.toString()}`);
    _hideOverlay();
    renderView();
}

function renderNav() {
    const nav      = el('nav', { class: 'site-nav' });
    const isAudios = location.pathname === '/audios/';
    for (const { label, href } of [{ label: 'Reddit Posts', href: '/' }, { label: 'Audios', href: '/audios/' }]) {
        const active = href === '/audios/' ? isAudios : !isAudios;
        const tab = el('a', { href, class: 'nav-tab' + (active ? ' active' : '') }, label);
        tab.addEventListener('click', e => { e.preventDefault(); history.pushState({}, '', href); renderView(); });
        nav.append(tab);
    }
    return nav;
}

function renderHeader() {
    const header   = el('div', { class: 'top-bar' });
    const isAudios = location.pathname === '/audios/';
    const curSort  = isAudios ? audiosSortState : sortState;
    const sortOpts = isAudios
        ? [['date_downloaded', 'Date downloaded'], ['date_uploaded', 'Date uploaded'], ['duration', 'Duration'], ['filesize', 'File size'], ['title', 'Title'], ['post_count', 'Post count'], ['random', 'Random']]
        : [['date_added', 'Date added'], ['date_uploaded', 'Date uploaded'], ['upvotes', 'Upvotes'], ['comments_count', 'Comments'], ['random', 'Random']];
    header.append(el('h1', { class: 'site-title' }, 'Audio Subreddits Archive'), renderNav());

    const search = el('input', { type: 'text', class: 'search-input', placeholder: isAudios ? 'Search title, description, url…' : 'Search title or author…' });
    search.value = filterState.search;
    search.addEventListener('input', e => { filterState.search = e.target.value; replaceFilters(); renderView(); });

    const sortSel = el('select', { class: 'sort-select' });
    for (const [val, lbl] of sortOpts) {
        const opt = el('option', { value: val }, lbl);
        if (isRandomSort(curSort.field) ? val === 'random' : curSort.field === val) opt.selected = true;
        sortSel.append(opt);
    }
    sortSel.addEventListener('change', e => {
        curSort.field = e.target.value === 'random' ? newRandomField() : e.target.value;
        pushFilters();
        renderView();
    });

    const dirBtn = el('button', { class: 'dir-btn' }, curSort.dir === 'desc' ? '↓' : '↑');
    dirBtn.addEventListener('click', () => { curSort.dir = curSort.dir === 'desc' ? 'asc' : 'desc'; pushFilters(); renderView(); });

    const controls = el('div', { class: 'header-controls' });
    const refreshBtn = el('button', { class: 'refresh-btn', title: 'Refresh' }, '↻');
    refreshBtn.addEventListener('click', () => refreshData(refreshBtn));
    controls.append(search, sortSel, dirBtn, refreshBtn);
    header.append(controls);
    return header;
}

function renderSidebar() {
    const sidebar = el('aside', { class: 'sidebar' });
    sidebar.append(
        makeFilterSelect('Subreddit', 'subreddit', filterOptions.subreddits),
        makeFilterSelect('Category',  'category',  filterOptions.categories),
        makeFilterSelect('Flair',     'flair',      filterOptions.flairs),
        makeFilterSelect('Author',    'author',     filterOptions.authors),
        makeFilterSelect('Tag',       'tag',        filterOptions.tags),
        makeFavFilter(),
        makeMediaFilter(),
        makeResetBtn(),
    );
    return sidebar;
}

function makeMediaFilter() {
    const group = el('div', { class: 'filter-group' });
    group.append(el('label', {}, 'Audio ID'));
    const input = el('input', { type: 'text', class: 'media-id-input', placeholder: 'Paste media ID…', 'data-filter-key': 'media' });
    input.value = filterState.media;
    const apply = () => { filterState.media = input.value.trim(); pushFilters(); renderList(); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
    input.addEventListener('blur', apply);
    group.append(input);
    return group;
}

function makeFilterSelect(labelText, key, options) {
    const group = el('div', { class: 'filter-group' });
    group.append(el('label', {}, labelText));
    const sel = el('select', { 'data-filter-key': key });
    sel.append(el('option', { value: '' }, 'All'));
    for (const o of options) {
        const opt = el('option', { value: o }, o);
        if (filterState[key] === o) opt.selected = true;
        sel.append(opt);
    }
    sel.addEventListener('change', e => { filterState[key] = e.target.value; pushFilters(); renderList(); });
    group.append(sel);
    return group;
}

function makeFavFilter() {
    const group = el('div', { class: 'filter-group' });
    const label = el('label', { class: 'fav-toggle' });
    const check = el('input', { type: 'checkbox' });
    check.checked = filterState.favourites;
    check.addEventListener('change', e => { filterState.favourites = e.target.checked; pushFilters(); renderList(); });
    label.append(check, ' Favourites only');
    group.append(label);
    return group;
}

function makeResetBtn() {
    const btn = el('button', { class: 'reset-btn' }, 'Reset filters');
    btn.addEventListener('click', () => {
        filterState = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '', media: '' };
        pushFilters();
        renderList();
    });
    return btn;
}

// ── Card ──────────────────────────────────────────────────────────────────

function renderCardMeta(post) {
    const meta = el('div', { class: 'card-meta' });
    const sub  = el('span', { class: 'chip chip-sub', title: 'Filter by subreddit' }, `r/${post.subreddit || '?'}`);
    if (post.subreddit) {
        const c = nameColor(post.subreddit);
        sub.style.setProperty('--sub-bg',     c.bg);
        sub.style.setProperty('--sub-text',   c.text);
        sub.style.setProperty('--sub-border', c.border);
        sub.addEventListener('click', e => { e.stopPropagation(); setFilter('subreddit', post.subreddit); });
        sub.addEventListener('auxclick', e => {
            if (e.button !== 1) return;
            e.preventDefault(); e.stopPropagation();
            window.open(buildUrlWithFilter('subreddit', post.subreddit), '_blank');
        });
    }
    const auth = el('span', { class: 'meta-author', title: 'Filter by author' }, post.author || '');
    if (post.author) {
        auth.addEventListener('click', e => { e.stopPropagation(); setFilter('author', post.author); });
        auth.addEventListener('auxclick', e => {
            if (e.button !== 1) return;
            e.preventDefault(); e.stopPropagation();
            window.open(buildUrlWithFilter('author', post.author), '_blank');
        });
    }
    meta.append(
        sub,
        el('span', { class: 'meta-sep' }, '·'),
        auth,
        el('span', { class: 'meta-sep' }, '·'),
        el('span', { class: 'meta-upvotes' }, `↑ ${(post.upvotes || 0).toLocaleString()}`),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', { title: `Uploaded: ${post.date_uploaded}` }, (post.date_uploaded || '').slice(0, 10)),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', { title: `Downloaded: ${post.date_added}` }, timeAgo(post.date_added)),
    );
    return meta;
}

function renderCardChips(post) {
    const chips = el('div', { class: 'card-chips' });
    if (post.category) chips.append(fChip('chip-cat',  post.category, 'category', post.category, 'Filter by category'));
    if (post.flair)    chips.append(fChip('chip-flair', post.flair,    'flair',    post.flair,    'Filter by flair'));
    for (const t of (post.tags      || [])) chips.append(fChip('chip-tag',  t, 'tag', t, 'Filter by tag'));
    for (const t of (post.user_tags || [])) chips.append(fChip('chip-utag', t, 'tag', t, 'Filter by tag'));
    return chips;
}

function renderCard(post) {
    const card = el('div', { class: 'card', 'data-id': post.post_id });
    card.addEventListener('click', () => { location.hash = `#post-${post.post_id}`; });
    card.addEventListener('auxclick', e => {
        if (e.button !== 1) return;
        e.preventDefault();
        window.open(buildFilterUrl().split('#')[0] + `#post-${post.post_id}`, '_blank');
    });

    const descEl = el('div', { class: 'card-desc' });
    descEl.hidden = true;
    descEl.addEventListener('click', e => { e.stopPropagation(); descEl.classList.toggle('expanded'); });

    const commentsEl = el('span', { class: 'card-comments' });
    if (post.comments_count) commentsEl.textContent = `💬 ${post.comments_count}`;
    else commentsEl.hidden = true;

    const bottom = el('div', { class: 'card-bottom' });
    bottom.append(renderCardTracks(post));
    if (post.user_favourited) bottom.append(el('span', { class: 'fav-dot' }, '♥'));
    bottom.append(commentsEl);

    card.append(
        renderCardMeta(post),
        el('h2', { class: 'card-title', title: post.title_raw }, post.title || post.title_raw),
        renderCardChips(post),
        descEl,
        bottom,
    );

    if (detailCache[post.post_id]) loadCardDetail(card);
    else getCardObserver().observe(card);

    return card;
}

function refreshCard(postId) {
    const old  = document.querySelector(`.card[data-id="${postId}"]`);
    const post = allPosts.find(p => p.post_id === postId);
    if (old && post) old.replaceWith(renderCard(post));
}

// ── Overlay ───────────────────────────────────────────────────────────────

async function openOverlay(id) {
    savedScroll = window.scrollY;
    document.body.classList.add('no-scroll');
    const overlay = document.getElementById('overlay');
    overlay.innerHTML = '<p class="loading" style="padding:40px">Loading…</p>';
    overlay.hidden = false;
    const post = await fetchDetail(id);
    if (!post) { overlay.innerHTML = '<p class="error" style="padding:40px">Post not found.</p>'; return; }
    renderOverlay(post);
}

function renderOverlay(post) {
    document.title = `Post | ${post.title || post.title_raw} | ${SITE_NAME}`;
    const overlay  = document.getElementById('overlay');
    overlay.innerHTML = '';
    const inner    = el('div', { class: 'overlay-inner' });
    const closeBtn = el('button', { class: 'overlay-close' }, '×');
    closeBtn.addEventListener('click', closeOverlay);
    inner.append(closeBtn, renderPostLeft(post), renderPostRight(post));
    overlay.append(inner);
}

// ── Post left column ──────────────────────────────────────────────────────

function renderPostLeft(post) {
    const col    = el('div', { class: 'overlay-left' });
    const scroll = el('div', { class: 'overlay-left-scroll' });
    scroll.append(renderPostTopRow(post), renderPostHeader(post), renderPostBodyHtml(post));
    col.append(scroll, renderAudioList(post));
    return col;
}

function renderPostTopRow(post) {
    const row = el('div', { class: 'post-top-row' });
    row.append(renderFavourite(post), renderTags(post));
    return row;
}

function renderPostHeader(post) {
    const header = el('div', { class: 'post-header' });
    const meta   = el('div', { class: 'post-meta' });
    meta.append(
        el('a', { class: 'post-author', href: post.url || '#', target: '_blank' }, post.author || ''),
        el('span', {}, `r/${post.subreddit || '?'}`),
        el('span', {}, `↑ ${(post.upvotes || 0).toLocaleString()}`),
        el('span', { title: `Uploaded: ${post.date_uploaded}` }, post.date_uploaded || ''),
        el('span', { title: `Downloaded: ${post.date_added}` }, timeAgo(post.date_added)),
    );
    const chips = el('div', { class: 'post-chips' });
    if (post.category) chips.append(el('span', { class: 'chip chip-cat' }, post.category));
    if (post.flair)    chips.append(el('span', { class: 'chip chip-flair' }, post.flair));
    for (const t of (post.tags || [])) chips.append(el('span', { class: 'chip chip-tag' }, t));
    const titleEl = el('h1', { class: 'post-title' });
    const titleLink = el('a', { href: post.url || '#', target: '_blank', title: post.title_raw }, post.title || post.title_raw);
    titleEl.append(titleLink);
    header.append(titleEl, meta, chips);
    return header;
}

/**
 * URL-encodes each path segment, then prepends "/".
 * @param {string} raw  e.g. "media/soundgasm_abc.m4a"
 * @returns {string}    e.g. "/media/soundgasm_abc.m4a"
 */
function rawToSrc(raw) {
    return '/' + raw.split('/').map(encodeURIComponent).join('/');
}

/**
 * @param {string} postId
 * @param {Record<string, MediaEntry>} media  post.media keyed by media_id
 * @returns {Track[]}
 */
function buildTracks(postId, media) {
    return Object.entries(media).map(([mid, entry]) => ({
        src:      rawToSrc(`media/${entry.filename}`),
        title:    entry.title || mid,
        filename: entry.filename || '',
    }));
}

function makeTrackBtn(track) {
    const title = track.filename ? `${track.title}\n${track.filename}` : track.title;
    const btn = el('button', { class: 'track-btn', title }, '▶');
    btn.addEventListener('click', e => { e.stopPropagation(); playTrack(track.src, track.title); });
    return btn;
}

function renderCardTracks(post) {
    const tracks = buildTracks(post.post_id, post.media || {});
    if (!tracks.length) return el('div', {});
    const LIMIT   = 6;
    const section = el('div', { class: 'card-tracks' });
    const row     = el('div', { class: 'track-row' });
    tracks.slice(0, LIMIT).forEach(t => row.append(makeTrackBtn(t)));
    if (tracks.length > LIMIT) {
        const extra     = tracks.slice(LIMIT);
        const extraBtns = extra.map(makeTrackBtn);
        extraBtns.forEach(b => { b.hidden = true; row.append(b); });
        const expandBtn = el('button', { class: 'track-expand-btn' }, `+${extra.length}`);
        expandBtn.addEventListener('click', e => {
            e.stopPropagation();
            extraBtns.forEach(b => { b.hidden = false; });
            expandBtn.remove();
        });
        row.append(expandBtn);
    }
    section.append(row);
    return section;
}

function processMediaLinks(container, filenameToTitle = {}) {
    for (const a of container.querySelectorAll('a.media-link')) {
        const raw = a.getAttribute('data-local-media-src');
        const btn = el('button', { class: 'body-audio-btn' }, `▶ ${a.textContent.trim() || 'Listen'}`);
        if (raw) {
            const src        = rawToSrc(raw);
            const filename   = raw.split('/').pop();
            const name       = (filename || '').replace(/^(?:\[.*?\]\s*)+/, '').trim();
            const audioTitle = filenameToTitle[filename] || '';
            btn.title = audioTitle ? `${audioTitle}\n${filename}` : (filename || '');
            btn.addEventListener('click', () => playTrack(src, name || filename));
        } else {
            btn.disabled = true;
            btn.title    = 'Audio not yet downloaded';
        }
        a.replaceWith(btn);
    }
}

function renderPostBodyHtml(post) {
    const container = el('div', { class: 'post-body' });
    container.innerHTML = post.body_html || '';
    const filenameToTitle = Object.fromEntries(
        Object.values(post.media || {}).filter(e => e.filename && e.title).map(e => [e.filename, e.title])
    );
    console.log(`[body] found ${container.querySelectorAll('a.media-link').length} a.media-link elements in post ${post.post_id}`);
    processMediaLinks(container, filenameToTitle);
    linkifyTimestamps(container);
    return container;
}

function renderAudioList(post) {
    const tracks = buildTracks(post.post_id, post.media || {});
    if (!tracks.length) return el('div', {});
    const section = el('div', { class: 'audio-list' });
    const row     = el('div', { class: 'track-row' });
    for (const t of tracks) row.append(makeTrackBtn(t));
    section.append(row);
    return section;
}

// ── Post right column ─────────────────────────────────────────────────────

function renderPostRight(post) {
    const col = el('div', { class: 'overlay-right' });
    col.append(renderComments(post.comments || []));
    return col;
}

function renderFavourite(post) {
    const btn = el('button', { class: 'fav-btn' + (post.user_favourited ? ' active' : '') });
    btn.textContent = post.user_favourited ? '♥ Favourited' : '♡ Favourite';
    btn.addEventListener('click', async () => {
        const data = await toggleFavourite(post.post_id);
        btn.className   = 'fav-btn' + (data.user_favourited ? ' active' : '');
        btn.textContent = data.user_favourited ? '♥ Favourited' : '♡ Favourite';
        refreshCard(post.post_id);
    });
    return btn;
}

function renderTags(post) {
    const div   = el('div', { class: 'tags-section' });
    const list  = el('div', { class: 'tags-list' });
    const input = el('input', { type: 'text', class: 'tag-input', placeholder: 'Add tag… (Enter)' });

    function refresh(tags) {
        list.innerHTML = '';
        for (const t of tags) {
            const chip = el('span', { class: 'chip chip-utag removable' }, `${t} ×`);
            chip.addEventListener('click', async () => {
                const data = await removeTag(post.post_id, t);
                refresh(data.user_tags || []);
                refreshCard(post.post_id);
            });
            list.append(chip);
        }
    }
    refresh(post.user_tags || []);

    input.addEventListener('keydown', async e => {
        if (e.key !== 'Enter') return;
        const tag = input.value.trim();
        if (!tag) return;
        const data = await addTag(post.post_id, tag);
        refresh(data.user_tags || []);
        refreshCard(post.post_id);
        input.value = '';
    });

    div.append(list, input);
    return div;
}

// ── Comments ──────────────────────────────────────────────────────────────

function renderComments(comments) {
    const section = el('div', { class: 'comments-section' });
    section.append(el('h3', { class: 'comments-title' }, `Comments (${comments.length})`));
    if (!comments.length) {
        section.append(el('p', { class: 'comments-empty' }, 'No comments loaded.'));
        return section;
    }
    const list = el('div', { class: 'comments-list' });
    for (const c of comments) list.append(renderCommentNode(c, 0));
    section.append(list);
    return section;
}

/**
 * @param {Comment} c
 * @param {number} depth
 * @returns {HTMLElement}
 */
function renderCommentNode(c, depth) {
    const node = el('div', { class: 'comment' });
    const header = el('div', { class: 'comment-header' });
    header.append(
        el('span', { class: 'comment-author' }, c.author || '[deleted]'),
        el('span', { class: 'comment-score'  }, `↑ ${c.score ?? c.upvotes ?? 0}`),
    );
    const body = el('div', { class: 'comment-body' });
    if (c.body_html) {
        body.innerHTML = c.body_html;
        processMediaLinks(body);
    } else {
        body.textContent = c.body || '';
    }
    linkifyTimestamps(body);
    node.append(header, body);
    if (c.replies?.length) {
        const replies = el('div', { class: 'comment-replies' });
        for (const r of c.replies) replies.append(renderCommentNode(r, depth + 1));
        node.append(replies);
    }
    return node;
}

// ── WaveSurfer player ─────────────────────────────────────────────────────
// Tune this: higher = more compression, quieter parts taller
const WAVEFORM_LOG_FACTOR = 200;

function initWaveSurfer() {
    wavesurfer = WaveSurfer.create({
        container:     document.getElementById('waveform'),
        waveColor:     '#3a3a3a',
        progressColor: '#c0704a',
        cursorColor:   '#c0704a',
        cursorWidth:   1,
        height:        44,
        barWidth:      2,
        barGap:        1,
        barRadius:     2,
        normalize:     true,
        interact:      true,
    });
    wavesurfer.on('timeupdate', t => {
        const dur = wavesurfer.getDuration() || 0;
        document.getElementById('player-time').textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
        if (currentMediaId && !_tsSaveTimer) {
            _tsSaveTimer = setTimeout(() => {
                if (currentMediaId) saveTimestamp(currentMediaId, wavesurfer.getCurrentTime());
                _tsSaveTimer = null;
            }, 10000);
        }
    });
    wavesurfer.on('play',   () => { document.getElementById('player-play-btn').textContent = '⏸'; });
    wavesurfer.on('pause',  () => {
        if (_tsSaveTimer) { clearTimeout(_tsSaveTimer); _tsSaveTimer = null; }
        if (currentMediaId) saveTimestamp(currentMediaId, wavesurfer.getCurrentTime());
        document.getElementById('player-play-btn').textContent = '▶';
    });
    wavesurfer.on('finish', () => {
        if (_tsSaveTimer) { clearTimeout(_tsSaveTimer); _tsSaveTimer = null; }
        if (currentMediaId) clearTimestamp(currentMediaId);
        document.getElementById('player-play-btn').textContent = '▶';
    });
}

function fmtTime(s) {
    const m   = Math.floor(s / 60);
    const sec = Math.floor(s % 60).toString().padStart(2, '0');
    return `${m}:${sec}`;
}

/** @param {number} bytes */
function fmtSize(bytes) {
    if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
    if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
    return `${Math.round(bytes / 1e3)} KB`;
}

/** Mulberry32 seeded PRNG. @param {number} seed @returns {() => number} */
function mulberry32(seed) {
    let s = seed >>> 0;
    return () => {
        s += 0x6D2B79F5;
        let t = Math.imul(s ^ s >>> 15, 1 | s);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

/** @param {string} field @returns {boolean} */
function isRandomSort(field) { return field === 'random' || field.startsWith('random_'); }

/** Generate a new seeded random field string. */
function newRandomField() { return 'random_' + (Math.random() * 2 ** 31 | 0); }

/** Extract seed from a random field string. @param {string} field @returns {number} */
function randomSeed(field) { return parseInt(field.slice(7)) || 0; }

/** @param {string} dateStr  "YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD HH:MM" */
function timeAgo(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr.replace(' ', 'T'));
    if (isNaN(d.getTime())) return dateStr.slice(0, 10);
    const secs = (Date.now() - d.getTime()) / 1000;
    if (secs < 60)          return 'just now';
    if (secs < 3600)        return `${Math.floor(secs / 60)}m ago`;
    if (secs < 86400)       return `${Math.floor(secs / 3600)}h ago`;
    if (secs < 86400 * 30)  return `${Math.floor(secs / 86400)}d ago`;
    if (secs < 86400 * 365) return `${Math.floor(secs / (86400 * 30))}mo ago`;
    return `${Math.floor(secs / (86400 * 365))}y ago`;
}

/** @param {string} html @returns {string} */
function htmlToText(html) {
    const div = document.createElement('div');
    div.innerHTML = html;
    div.querySelectorAll('a.media-link').forEach(a => a.remove());
    return (div.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function getCardObserver() {
    if (!_cardObserver) {
        _cardObserver = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                _cardObserver.unobserve(entry.target);
                loadCardDetail(entry.target);
            }
        }, { rootMargin: '150px' });
    }
    return _cardObserver;
}

/** @param {HTMLElement} card */
async function loadCardDetail(card) {
    const postId = card.dataset.id;
    if (!postId) return;
    let post = detailCache[postId];
    if (!post) {
        try {
            const res = await fetch(`/api/posts/${postId}`);
            if (!res.ok) return;
            post = await res.json();
            detailCache[postId] = post;
        } catch { return; }
    }
    const descEl = card.querySelector('.card-desc');
    if (descEl) {
        const text = htmlToText(post.body_html || '');
        if (text) {
            descEl.textContent = text;
            descEl.hidden = false;
        }
    }
}

/**
 * Strips the file extension from the last URL path segment to get the media_id.
 * @param {string} src  e.g. "/media/soundgasm_abc.m4a"
 * @returns {string}    e.g. "soundgasm_abc"
 */
function mediaIdFromSrc(src) {
    const filename = decodeURIComponent(new URL(src, location.href).pathname.split('/').pop());
    return filename.replace(/\.[^.]+$/, '');
}

/**
 * @param {string} mediaId
 * @param {AbortSignal} signal
 * @returns {Promise<number[] | null>}
 */
async function fetchWaveformPeaks(mediaId, signal) {
    const r = await fetch(`/api/waveform/${encodeURIComponent(mediaId)}`, { signal });
    return r.ok ? r.json() : null;
}

function logScalePeaks(peaks) {
    const scale = Math.log1p(WAVEFORM_LOG_FACTOR);
    return peaks.map(v => Math.log1p(v * WAVEFORM_LOG_FACTOR) / scale);
}

/** @param {number} deltaSec */
function seekRelative(deltaSec) {
    if (!wavesurfer) return;
    const dur = wavesurfer.getDuration();
    if (!dur) return;
    const t = Math.max(0, Math.min(dur, wavesurfer.getCurrentTime() + deltaSec));
    wavesurfer.seekTo(t / dur);
}

/** @param {string} ts  e.g. "4:50" or "1:23:45" @returns {number} seconds */
function tsToSeconds(ts) {
    const parts = ts.split(':').map(Number);
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
}

function seekToTimestamp(ts) {
    if (!wavesurfer) return;
    const dur = wavesurfer.getDuration();
    if (!dur) return;
    const sec = tsToSeconds(ts);
    if (sec < dur) wavesurfer.seekTo(sec / dur);
}

function linkifyTimestamps(root) {
    const TS_RE = /\b(\d+:\d{2}(?::\d{2})?)\b/g;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.parentElement?.closest('a, button') ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    for (const textNode of nodes) {
        const text = textNode.nodeValue;
        if (!TS_RE.test(text)) { TS_RE.lastIndex = 0; continue; }
        TS_RE.lastIndex = 0;
        const frag = document.createDocumentFragment();
        let last = 0, m;
        while ((m = TS_RE.exec(text)) !== null) {
            if (m.index > last) frag.append(text.slice(last, m.index));
            const match = m[0];
            const a = el('a', { class: 'timestamp-link', href: '#', title: `Seek to ${match}` });
            a.textContent = match;
            a.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); seekToTimestamp(match); });
            frag.append(a);
            last = m.index + match.length;
        }
        if (last < text.length) frag.append(text.slice(last));
        textNode.replaceWith(frag);
    }
}

/**
 * @param {string} src
 * @param {string} label
 * @param {{ fromHistory?: boolean, autoplay?: boolean }} [opts]
 */
async function playTrack(src, label, { fromHistory = false, autoplay = true } = {}) {
    const mediaId = mediaIdFromSrc(src);
    currentTrackSrc = src;
    currentMediaId  = mediaId;
    if (!fromHistory) addToHistory({ mediaId, src, label });
    replaceFilters();

    _waveformAbort?.abort();
    _waveformAbort = new AbortController();
    const { signal } = _waveformAbort;
    if (_tsSaveTimer) { clearTimeout(_tsSaveTimer); _tsSaveTimer = null; }

    wavesurfer.pause();
    const player  = document.getElementById('audio-player');
    const playBtn = document.getElementById('player-play-btn');
    const waveEl  = document.getElementById('waveform');
    waveEl.querySelectorAll('canvas').forEach(c => c.getContext('2d').clearRect(0, 0, c.width, c.height));
    player.hidden = false;
    playBtn.disabled = true;
    playBtn.textContent = '▶';
    waveEl.dataset.loading = '1';
    document.getElementById('player-label').textContent = label || '';
    document.getElementById('player-time').textContent  = '';

    let peaks = null;
    try {
        peaks = await fetchWaveformPeaks(mediaId, signal);
    } catch (e) {
        if (e.name === 'AbortError') return;
        console.warn('[waveform] fetch failed:', e);
    }
    delete waveEl.dataset.loading;

    await wavesurfer.load(src, peaks ? [logScalePeaks(peaks)] : undefined);
    const savedTime = loadTimestamp(mediaId);
    const dur = wavesurfer.getDuration();
    if (savedTime > 1 && dur > 0 && savedTime < dur - 2) wavesurfer.seekTo(savedTime / dur);
    playBtn.disabled = false;
    if (autoplay) wavesurfer.play();
}

/** @param {HistoryEntry} entry */
function addToHistory(entry) {
    playerHistory = playerHistory.filter(h => h.mediaId !== entry.mediaId);
    playerHistory.unshift(entry);
    if (playerHistory.length > HISTORY_MAX) playerHistory.length = HISTORY_MAX;
    historyCursor = 0;
    saveHistory();
    syncHistoryButtons();
    if (!document.getElementById('player-history-popup')?.hidden) renderHistoryList();
}

function syncHistoryButtons() {
    const prevBtn = document.getElementById('player-prev-btn');
    const nextBtn = document.getElementById('player-next-btn');
    if (prevBtn) prevBtn.disabled = historyCursor + 1 >= playerHistory.length;
    if (nextBtn) nextBtn.disabled = historyCursor <= 0;
}

function prevTrack() {
    const idx = historyCursor + 1;
    if (idx >= playerHistory.length) return;
    historyCursor = idx;
    syncHistoryButtons();
    const { src, label } = playerHistory[idx];
    playTrack(src, label, { fromHistory: true });
}

function nextTrack() {
    const idx = historyCursor - 1;
    if (idx < 0) return;
    historyCursor = idx;
    syncHistoryButtons();
    const { src, label } = playerHistory[idx];
    playTrack(src, label, { fromHistory: true });
}

// ── History popup ─────────────────────────────────────────────────────────

function createHistoryPopup() {
    const popup    = el('div', { id: 'player-history-popup' });
    popup.hidden   = true;
    const header   = el('div', { class: 'history-header' });
    const clearBtn = el('button', { class: 'history-clear-btn' }, 'Clear');
    clearBtn.addEventListener('click', () => {
        playerHistory = [];
        historyCursor = -1;
        saveHistory();
        renderHistoryList();
        syncHistoryButtons();
    });
    header.append(el('span', { class: 'history-title' }, 'History'), clearBtn);
    popup.append(header, el('div', { class: 'history-list', id: 'history-list' }));
    return popup;
}

function toggleHistoryPopup() {
    const popup = document.getElementById('player-history-popup');
    if (!popup) return;
    const willShow = popup.hidden;
    popup.hidden   = !popup.hidden;
    if (willShow) renderHistoryList();
}

function renderHistoryList() {
    const list = document.getElementById('history-list');
    if (!list) return;
    list.innerHTML = '';
    if (!playerHistory.length) {
        list.append(el('p', { class: 'history-empty' }, 'No history yet.'));
        return;
    }
    // render oldest→newest so newest appears at bottom after scroll
    playerHistory.slice().reverse().forEach((entry, reverseIdx) => {
        const i       = playerHistory.length - 1 - reverseIdx;
        const item    = el('div', { class: 'history-item' + (i === historyCursor ? ' active' : '') });
        const labelEl = el('span', { class: 'history-item-label' });
        labelEl.textContent = entry.label;
        labelEl.title       = entry.label;
        labelEl.addEventListener('click', () => {
            document.getElementById('player-history-popup').hidden = true;
            historyCursor = i;
            syncHistoryButtons();
            playTrack(entry.src, entry.label, { fromHistory: true });
        });
        const removeBtn = el('button', { class: 'history-item-remove', title: 'Remove' }, '×');
        removeBtn.addEventListener('click', e => {
            e.stopPropagation();
            if (historyCursor > i) historyCursor--;
            else if (historyCursor === i) historyCursor = -1;
            playerHistory.splice(i, 1);
            saveHistory();
            renderHistoryList();
            syncHistoryButtons();
        });
        item.append(labelEl, removeBtn);
        list.append(item);
    });
    list.scrollTop = list.scrollHeight;
}

// ── Info popup ────────────────────────────────────────────────────────────

function createInfoPopup() {
    const popup = el('div', { id: 'player-info-popup' });
    popup.hidden = true;
    popup.addEventListener('wheel', e => {
        if (popup.scrollHeight <= popup.clientHeight) e.preventDefault();
    }, { passive: false });
    return popup;
}

function toggleInfoPopup() {
    const popup     = document.getElementById('player-info-popup');
    const histPopup = document.getElementById('player-history-popup');
    if (!popup) return;
    const willShow = popup.hidden;
    if (histPopup) histPopup.hidden = true;
    popup.hidden = !willShow;
    if (willShow) renderInfoPopup();
}

async function renderInfoPopup() {
    const popup = document.getElementById('player-info-popup');
    if (!popup) return;
    popup.innerHTML = '';
    const header   = el('div', { class: 'info-popup-header' });
    const closeBtn = el('button', { class: 'info-popup-close', title: 'Close' }, '×');
    closeBtn.addEventListener('click', toggleInfoPopup);
    header.append(el('span', { class: 'info-popup-title' }, 'Track Info'), closeBtn);
    popup.append(header);
    if (!currentMediaId) {
        popup.append(el('p', { class: 'info-popup-empty' }, 'No track loaded.'));
        return;
    }
    let entry = (allMedia || {})[currentMediaId] || findMediaInPosts(currentMediaId);
    if (!entry) {
        try {
            const res = await fetch(`/api/media/${encodeURIComponent(currentMediaId)}`);
            if (res.ok) entry = await res.json();
        } catch {}
    }
    if (!entry) { popup.append(el('p', { class: 'info-popup-empty' }, 'No info available.')); return; }
    const body = el('div', { class: 'info-popup-body' });
    const rows = [
        ['Title',       entry.title],
        ['Author',      entry.author],
        ['File',        entry.filename],
        ['Source',      entry.url],
        ['Duration',    entry.duration  != null ? fmtTime(entry.duration)  : null],
        ['Size',        entry.filesize  != null ? fmtSize(entry.filesize)  : null],
        ['Uploaded',    entry.date_uploaded?.slice(0, 10)],
        ['Downloaded',  entry.date_downloaded?.slice(0, 10)],
        ['Description', entry.description],
    ];
    for (const [label, value] of rows) {
        if (!value) continue;
        const row     = el('div', { class: 'info-popup-row' });
        const valueEl = el('span', { class: 'info-popup-value' });
        valueEl.textContent = value;
        row.append(el('span', { class: 'info-popup-label' }, label), valueEl);
        body.append(row);
    }
    popup.append(body);
}

async function restoreTrackFromUrl() {
    const mediaId = new URLSearchParams(location.search).get('track');
    if (!mediaId) return;
    let entry = findMediaInPosts(mediaId);
    if (!entry) {
        try {
            const res = await fetch(`/api/media/${encodeURIComponent(mediaId)}`);
            if (res.ok) entry = await res.json();
        } catch { return; }
    }
    if (!entry) return;
    const src   = rawToSrc(`media/${entry.filename}`);
    const label = entry.title || mediaId;
    await playTrack(src, label, { autoplay: false });
}

// ── API mutations ─────────────────────────────────────────────────────────

async function addTag(postId, tag) {
    const res = await fetch(`/api/posts/${postId}/tag`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag }),
    });
    const data = await res.json();
    patchPost(postId, data);
    return data;
}

async function removeTag(postId, tag) {
    const res = await fetch(`/api/posts/${postId}/tag`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag }),
    });
    const data = await res.json();
    patchPost(postId, data);
    return data;
}

async function toggleFavourite(postId) {
    const res = await fetch(`/api/posts/${postId}/favourite`, { method: 'POST' });
    const data = await res.json();
    patchPost(postId, data);
    return data;
}

/**
 * @param {string} postId
 * @param {Partial<Post>} fields  merged into allPosts and detailCache in-place
 */
function patchPost(postId, fields) {
    const post = allPosts.find(p => p.post_id === postId);
    if (post) Object.assign(post, fields);
    if (detailCache[postId]) Object.assign(detailCache[postId], fields);
}

// ── DOM helper ────────────────────────────────────────────────────────────

/**
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {string} [text]
 * @returns {HTMLElement}
 */
function el(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
}
