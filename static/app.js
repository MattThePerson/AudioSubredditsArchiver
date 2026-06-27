// @ts-check
// Data flow: fetchPosts → allPosts → applyFilters → renderList.
// post.media is always Record<media_id, MediaEntry> in both list and detail responses (never an array).
// PostDetail (from /api/posts/{id}) extends Post with body_html + comments.

// ── Type definitions ──────────────────────────────────────────────────────

/**
 * @typedef {Object} MediaEntry
 * @property {string} url
 * @property {string} filename
 * @property {string} [date_downloaded]
 * @property {number|null} [duration]
 * @property {number|null} [filesize]
 * @property {string|null} [title]
 * @property {string|null} [description]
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
 * @property {string[]} user_tags
 * @property {boolean} user_favourited
 * @property {string|null} date_favourited
 */

/**
 * Full post from /api/posts/{id}: Post plus rendered body and comments.
 * @typedef {Post & { body_html: string, comments: Comment[] }} PostDetail
 */

/** Internal player track built from a MediaEntry. @typedef {{ src: string, title: string }} Track */

/**
 * @typedef {Object} FilterState
 * @property {string} subreddit
 * @property {string} category
 * @property {string} tag
 * @property {string} author
 * @property {string} flair
 * @property {boolean} favourites
 * @property {string} search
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
 * @property {(v: number) => void} setVolume
 * @property {(url: string, peaks?: number[][]) => Promise<void>} load
 * @property {(event: string, cb: Function) => void} on
 */

// ── State ────────────────────────────────────────────────────────────────

/** @type {Post[]} */
let allPosts = [];
/** @type {FilterState} */
let filterState   = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '' };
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

// ── URL / filter sync ─────────────────────────────────────────────────────

function buildFilterUrl() {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filterState)) {
        if (v !== '' && v !== false) p.set(k, String(v));
    }
    if (sortState.field !== 'date_added') p.set('sort', sortState.field);
    if (sortState.dir  !== 'desc')        p.set('dir',  sortState.dir);
    const qs = p.toString();
    return (qs ? `?${qs}` : location.pathname) + location.hash;
}

function pushFilters()    { history.pushState(null,    '', buildFilterUrl()); }
function replaceFilters() { history.replaceState(null, '', buildFilterUrl()); }

function readFiltersFromUrl() {
    const p = new URLSearchParams(location.search);
    filterState.subreddit  = p.get('subreddit')  || '';
    filterState.category   = p.get('category')   || '';
    filterState.tag        = p.get('tag')         || '';
    filterState.author     = p.get('author')      || '';
    filterState.flair      = p.get('flair')       || '';
    filterState.favourites = p.get('favourites')  === 'true';
    filterState.search     = p.get('search')      || '';
    if (p.has('sort')) sortState.field = p.get('sort');
    if (p.has('dir'))  sortState.dir   = p.get('dir');
}

function setFilter(key, value) { filterState[key] = value; pushFilters(); renderList(); }

function fChip(cls, text, key, value, tooltip) {
    const s = el('span', { class: `chip ${cls}`, title: tooltip });
    s.textContent = text;
    s.addEventListener('click', e => { e.stopPropagation(); setFilter(key, value); });
    return s;
}

// ── Init ─────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);

function init() {
    readFiltersFromUrl();
    const overlay = el('div', { id: 'overlay' });
    overlay.hidden = true;
    overlay.addEventListener('click', e => { if (!e.target.closest('.overlay-inner')) closeOverlay(); });
    document.body.append(overlay, createPlayerEl());
    initWaveSurfer();
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', () => { readFiltersFromUrl(); renderList(); onHashChange(); });
    window.addEventListener('keydown', e => {
        if (e.key === 'Escape') { closeOverlay(); return; }
        if (e.key === ' ') {
            const inText = ['INPUT', 'TEXTAREA'].includes(e.target.tagName) || e.target.isContentEditable;
            if (!inText && !document.getElementById('audio-player').hidden && wavesurfer) {
                e.preventDefault();
                wavesurfer.playPause();
            }
        }
    });
    window.addEventListener('keyup', e => {
        if (e.key === ' ' && document.activeElement?.tagName === 'BUTTON'
                && !document.getElementById('audio-player').hidden) {
            e.preventDefault();
        }
    });
    document.addEventListener('click', e => { if (e.target.tagName === 'BUTTON') e.target.blur(); });
    fetchPosts();
}

function createPlayerEl() {
    const player  = el('div', { id: 'audio-player' });
    player.hidden = true;

    const closeBtn = el('button', { class: 'player-close' }, '×');
    closeBtn.addEventListener('click', () => { wavesurfer?.pause(); player.hidden = true; });

    const playBtn = el('button', { class: 'player-play-btn', id: 'player-play-btn' }, '▶');
    playBtn.disabled = true;
    playBtn.addEventListener('click', () => wavesurfer?.playPause());

    const volEl = el('input', { type: 'range', class: 'player-volume', id: 'player-volume', min: '0', max: '1', step: '0.05', value: '1' });
    volEl.addEventListener('input', () => wavesurfer?.setVolume(parseFloat(volEl.value)));

    const topRow = el('div', { class: 'player-top-row' });
    topRow.append(
        closeBtn, playBtn, volEl,
        el('span', { id: 'player-label', class: 'player-label' }),
        el('span', { id: 'player-time',  class: 'player-time' }),
    );
    player.append(el('div', { id: 'waveform' }), topRow);
    return player;
}

// ── Data ─────────────────────────────────────────────────────────────────

async function fetchPosts() {
    document.getElementById('list-view').innerHTML = '<p class="loading">Loading…</p>';
    try {
        const res = await fetch('/api/posts');
        allPosts = await res.json();
        console.debug("posts:", allPosts);
        buildFilterOptions();
        renderList();
        onHashChange();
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

// ── Filter options ────────────────────────────────────────────────────────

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
    const { subreddit, category, tag, author, flair, favourites, search } = filterState;
    const q = search.toLowerCase();
    let out = posts.filter(p => {
        if (subreddit  && p.subreddit !== subreddit) return false;
        if (category   && p.category  !== category)  return false;
        if (tag        && !(p.tags || []).includes(tag)) return false;
        if (author     && p.author    !== author)    return false;
        if (flair      && p.flair     !== flair)     return false;
        if (favourites && !p.user_favourited)        return false;
        if (q && !p.title_raw?.toLowerCase().includes(q) && !p.author?.toLowerCase().includes(q)) return false;
        return true;
    });
    const { field, dir } = sortState;
    out.sort((a, b) => {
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
    if (hash.startsWith('#post-')) openOverlay(hash.slice(6));
    else _hideOverlay();
}

function _hideOverlay() {
    document.body.classList.remove('no-scroll');
    document.getElementById('overlay').hidden = true;
    window.scrollTo(0, savedScroll);
}

function closeOverlay() {
    if (location.hash.startsWith('#post-')) history.back();
    else _hideOverlay();
}

// ── List view ─────────────────────────────────────────────────────────────

function renderList() {
    const lv = document.getElementById('list-view');
    const filtered  = applyFilters(allPosts);
    const countText = filtered.length === allPosts.length
        ? `${allPosts.length} posts`
        : `${filtered.length} of ${allPosts.length} posts`;

    let main = lv.querySelector('.main');
    if (!main) {
        lv.innerHTML = '';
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
    const sortSel = lv.querySelector('.sort-select');
    if (sortSel) sortSel.value = sortState.field;
    const dirBtn = lv.querySelector('.dir-btn');
    if (dirBtn) dirBtn.textContent = sortState.dir === 'desc' ? '↓' : '↑';
    for (const sel of lv.querySelectorAll('select[data-filter-key]')) {
        sel.value = filterState[sel.dataset.filterKey] || '';
    }
    const favCheck = lv.querySelector('.fav-toggle input');
    if (favCheck) favCheck.checked = filterState.favourites;
}

function renderHeader() {
    const header = el('div', { class: 'top-bar' });
    header.append(el('h1', { class: 'site-title' }, 'Audio Archive'));

    const search = el('input', { type: 'text', class: 'search-input', placeholder: 'Search title or author…' });
    search.value = filterState.search;
    search.addEventListener('input', e => { filterState.search = e.target.value; replaceFilters(); renderList(); });

    const sortSel = el('select', { class: 'sort-select' });
    for (const [val, lbl] of [['date_added', 'Date added'], ['date_uploaded', 'Date uploaded'], ['upvotes', 'Upvotes']]) {
        const opt = el('option', { value: val }, lbl);
        if (sortState.field === val) opt.selected = true;
        sortSel.append(opt);
    }
    sortSel.addEventListener('change', e => { sortState.field = e.target.value; pushFilters(); renderList(); });

    const dirBtn = el('button', { class: 'dir-btn' }, sortState.dir === 'desc' ? '↓' : '↑');
    dirBtn.addEventListener('click', () => { sortState.dir = sortState.dir === 'desc' ? 'asc' : 'desc'; pushFilters(); renderList(); });

    const controls = el('div', { class: 'header-controls' });
    controls.append(search, sortSel, dirBtn);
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
        makeResetBtn(),
    );
    return sidebar;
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
        filterState = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '' };
        pushFilters();
        renderList();
    });
    return btn;
}

// ── Card ──────────────────────────────────────────────────────────────────

function renderCardMeta(post) {
    const meta = el('div', { class: 'card-meta' });
    const sub  = el('span', { class: 'chip chip-sub', title: 'Filter by subreddit' }, `r/${post.subreddit || '?'}`);
    if (post.subreddit) sub.addEventListener('click', e => { e.stopPropagation(); setFilter('subreddit', post.subreddit); });
    const auth = el('span', { class: 'meta-author', title: 'Filter by author' }, post.author || '');
    if (post.author) auth.addEventListener('click', e => { e.stopPropagation(); setFilter('author', post.author); });
    meta.append(
        sub,
        el('span', { class: 'meta-sep' }, '·'),
        auth,
        el('span', { class: 'meta-sep' }, '·'),
        el('span', { class: 'meta-upvotes' }, `↑ ${(post.upvotes || 0).toLocaleString()}`),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', {}, (post.date_uploaded || '').slice(0, 10)),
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
    const card    = el('div', { class: 'card', 'data-id': post.post_id });
    card.addEventListener('click', () => { location.hash = `#post-${post.post_id}`; });
    const actions = el('div', { class: 'card-actions' });
    if (post.user_favourited) actions.append(el('span', { class: 'fav-dot' }, '♥'));
    card.append(renderCardMeta(post), el('h2', { class: 'card-title', title: post.title_raw }, post.title || post.title_raw), renderCardChips(post), renderCardTracks(post), actions);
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
        el('span', {}, post.date_uploaded || ''),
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
        src:   rawToSrc(`media/${entry.filename}`),
        title: entry.title || mid,
    }));
}

function makeTrackBtn(track) {
    const btn = el('button', { class: 'track-btn', title: track.title }, '▶');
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
    section.append(el('span', { class: 'track-count' }, String(tracks.length)), row);
    return section;
}

function renderPostBodyHtml(post) {
    const container = el('div', { class: 'post-body' });
    container.innerHTML = post.body_html || '';
    const links = container.querySelectorAll('a.media-link');
    console.log(`[body] found ${links.length} a.media-link elements in post ${post.post_id}`);
    for (const a of links) {
        const raw = a.getAttribute('data-local-media-src');
        console.log(`[body] link href="${a.href}" data-local-media-src="${raw}"`);
        const btn = el('button', { class: 'body-audio-btn' }, `▶ ${a.textContent.trim() || 'Listen'}`);
        if (raw) {
            const src   = rawToSrc(raw);
            const name  = raw.split('/').pop().replace(/^(?:\[.*?\]\s*)+/, '').trim();
            btn.addEventListener('click', () => playTrack(src, name || raw.split('/').pop()));
        } else {
            btn.disabled = true;
            btn.title    = 'Audio not yet downloaded';
        }
        a.replaceWith(btn);
    }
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
    if (c.body_html) body.innerHTML = c.body_html;
    else body.textContent = c.body || '';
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
    });
    wavesurfer.on('play',   () => { document.getElementById('player-play-btn').textContent = '⏸'; });
    wavesurfer.on('pause',  () => { document.getElementById('player-play-btn').textContent = '▶'; });
    wavesurfer.on('finish', () => { document.getElementById('player-play-btn').textContent = '▶'; });
}

function fmtTime(s) {
    const m   = Math.floor(s / 60);
    const sec = Math.floor(s % 60).toString().padStart(2, '0');
    return `${m}:${sec}`;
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

async function playTrack(src, label) {
    _waveformAbort?.abort();
    _waveformAbort = new AbortController();
    const { signal } = _waveformAbort;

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
        peaks = await fetchWaveformPeaks(mediaIdFromSrc(src), signal);
    } catch (e) {
        if (e.name === 'AbortError') return;
        console.warn('[waveform] fetch failed:', e);
    }
    delete waveEl.dataset.loading;

    await wavesurfer.load(src, peaks ? [logScalePeaks(peaks)] : undefined);
    playBtn.disabled = false;
    wavesurfer.play();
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
