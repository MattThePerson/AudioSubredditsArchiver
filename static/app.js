// ── State ────────────────────────────────────────────────────────────────

let allPosts = [];
let filterState   = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '' };
let sortState     = { field: 'date_added', dir: 'desc' };
let filterOptions = { subreddits: [], categories: [], tags: [], authors: [], flairs: [] };
let savedScroll   = 0;
let detailCache   = {};

// ── Init ─────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', init);

function init() {
    const overlay = el('div', { id: 'overlay' });
    overlay.hidden = true;
    overlay.addEventListener('click', e => { if (!e.target.closest('.overlay-inner')) closeOverlay(); });
    document.body.append(overlay, createPlayerEl());
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') closeOverlay(); });
    fetchPosts();
}

function createPlayerEl() {
    const player  = el('div', { id: 'audio-player' });
    player.hidden = true;
    const closeBtn = el('button', { class: 'player-close' }, '×');
    closeBtn.addEventListener('click', () => {
        document.getElementById('player-audio').pause();
        player.hidden = true;
    });
    const labelEl = el('span', { id: 'player-label', class: 'player-label' });
    const audio   = document.createElement('audio');
    audio.id       = 'player-audio';
    audio.controls = true;
    player.append(closeBtn, labelEl, audio);
    return player;
}

// ── Data ─────────────────────────────────────────────────────────────────

async function fetchPosts() {
    document.getElementById('list-view').innerHTML = '<p class="loading">Loading…</p>';
    try {
        const res = await fetch('/api/posts');
        allPosts = await res.json();
        buildFilterOptions();
        renderList();
        onHashChange();
    } catch {
        document.getElementById('list-view').innerHTML = '<p class="error">Failed to load posts.</p>';
    }
}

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
    lv.innerHTML = '';
    const filtered   = applyFilters(allPosts);
    const countText  = filtered.length === allPosts.length
        ? `${allPosts.length} posts`
        : `${filtered.length} of ${allPosts.length} posts`;
    const main = el('div', { class: 'main' });
    main.append(el('p', { class: 'count' }, countText));
    if (!filtered.length) main.append(el('p', { class: 'empty-state' }, 'No posts match your filters.'));
    else filtered.forEach(p => main.append(renderCard(p)));
    lv.append(renderHeader(), renderSidebar(), main);
}

function renderHeader() {
    const header = el('div', { class: 'top-bar' });
    header.append(el('h1', { class: 'site-title' }, 'Audio Archive'));

    const search = el('input', { type: 'text', class: 'search-input', placeholder: 'Search title or author…' });
    search.value = filterState.search;
    search.addEventListener('input', e => { filterState.search = e.target.value; renderList(); });

    const sortSel = el('select', { class: 'sort-select' });
    for (const [val, lbl] of [['date_added', 'Date added'], ['date_uploaded', 'Date uploaded'], ['upvotes', 'Upvotes']]) {
        const opt = el('option', { value: val }, lbl);
        if (sortState.field === val) opt.selected = true;
        sortSel.append(opt);
    }
    sortSel.addEventListener('change', e => { sortState.field = e.target.value; renderList(); });

    const dirBtn = el('button', { class: 'dir-btn' }, sortState.dir === 'desc' ? '↓' : '↑');
    dirBtn.addEventListener('click', () => { sortState.dir = sortState.dir === 'desc' ? 'asc' : 'desc'; renderList(); });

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
    const sel = el('select', {});
    sel.append(el('option', { value: '' }, 'All'));
    for (const o of options) {
        const opt = el('option', { value: o }, o);
        if (filterState[key] === o) opt.selected = true;
        sel.append(opt);
    }
    sel.addEventListener('change', e => { filterState[key] = e.target.value; renderList(); });
    group.append(sel);
    return group;
}

function makeFavFilter() {
    const group = el('div', { class: 'filter-group' });
    const label = el('label', { class: 'fav-toggle' });
    const check = el('input', { type: 'checkbox' });
    check.checked = filterState.favourites;
    check.addEventListener('change', e => { filterState.favourites = e.target.checked; renderList(); });
    label.append(check, ' Favourites only');
    group.append(label);
    return group;
}

function makeResetBtn() {
    const btn = el('button', { class: 'reset-btn' }, 'Reset filters');
    btn.addEventListener('click', () => {
        filterState = { subreddit: '', category: '', tag: '', author: '', flair: '', favourites: false, search: '' };
        renderList();
    });
    return btn;
}

// ── Card ──────────────────────────────────────────────────────────────────

function renderCard(post) {
    const card = el('div', { class: 'card', 'data-id': post.post_id });
    card.addEventListener('click', () => { location.hash = `#post-${post.post_id}`; });

    const meta = el('div', { class: 'card-meta' });
    meta.append(
        el('span', {}, `r/${post.subreddit || '?'}`),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', {}, post.author || ''),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', { class: 'meta-upvotes' }, `▲ ${(post.upvotes || 0).toLocaleString()}`),
        el('span', { class: 'meta-sep' }, '·'),
        el('span', {}, (post.date_uploaded || '').slice(0, 10)),
    );

    const chips = el('div', { class: 'card-chips' });
    if (post.category) chips.append(el('span', { class: 'chip chip-cat' }, post.category));
    if (post.flair)    chips.append(el('span', { class: 'chip chip-flair' }, post.flair));
    for (const t of (post.tags || []))      chips.append(el('span', { class: 'chip chip-tag' }, t));
    for (const t of (post.user_tags || [])) chips.append(el('span', { class: 'chip chip-utag' }, t));

    const actions = el('div', { class: 'card-actions' });
    if (post.user_favourited) actions.append(el('span', { class: 'fav-dot' }, '♥'));
    const playBtn = el('button', { class: 'play-btn' }, '▶');
    playBtn.addEventListener('click', e => { e.stopPropagation(); playCard(post.post_id); });
    actions.append(playBtn);

    card.append(meta, el('h2', { class: 'card-title' }, post.title || post.title_raw), chips, actions);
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
    const header = el('div', { class: 'post-header' });
    const meta   = el('div', { class: 'post-meta' });
    meta.append(
        el('a', { class: 'post-author', href: post.url || '#', target: '_blank' }, post.author || ''),
        el('span', {}, `r/${post.subreddit || '?'}`),
        el('span', {}, `▲ ${(post.upvotes || 0).toLocaleString()}`),
        el('span', {}, post.date_uploaded || ''),
    );
    const chips = el('div', { class: 'post-chips' });
    if (post.category) chips.append(el('span', { class: 'chip chip-cat' }, post.category));
    if (post.flair)    chips.append(el('span', { class: 'chip chip-flair' }, post.flair));
    for (const t of (post.tags || [])) chips.append(el('span', { class: 'chip chip-tag' }, t));
    header.append(el('h1', { class: 'post-title' }, post.title_raw), meta, chips);
    const tracks = getMediaTracks(post.body_html || '');
    col.append(header, renderPostBodyHtml(post, tracks), renderAudioList(tracks));
    return col;
}

function rawToSrc(raw) {
    return '/' + raw.split('/').map(encodeURIComponent).join('/');
}

function getMediaTracks(bodyHtml) {
    const tmp = document.createElement('div');
    tmp.innerHTML = bodyHtml;
    const tracks = [...tmp.querySelectorAll('a.media-link[data-local-media-src]')].map(a => {
        const raw  = a.getAttribute('data-local-media-src');
        const name = raw.split('/').pop().replace(/^(?:\[.*?\]\s*)+/, '').trim();
        return { src: rawToSrc(raw), label: name || raw.split('/').pop() };
    });
    console.log('[tracks]', tracks.length, 'local tracks found:', tracks.map(t => t.src));
    return tracks;
}

function renderPostBodyHtml(post, tracks) {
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

function renderAudioList(tracks) {
    if (!tracks.length) return el('div', {});
    const section = el('div', { class: 'audio-list' });
    section.append(el('h3', { class: 'audio-list-title' }, 'Audio'));
    const list = el('div', { class: 'audio-track-list' });
    for (const t of tracks) {
        const btn = el('button', { class: 'audio-track-btn' }, `▶  ${t.label}`);
        btn.addEventListener('click', () => playTrack(t.src, t.label));
        list.append(btn);
    }
    section.append(list);
    return section;
}

// ── Post right column ─────────────────────────────────────────────────────

function renderPostRight(post) {
    const col = el('div', { class: 'overlay-right' });
    col.append(renderFavourite(post), renderTags(post), renderComments(post.comments || []));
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

    div.append(el('label', {}, 'Your tags'), list, input);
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

function renderCommentNode(c, depth) {
    const node = el('div', { class: 'comment' });
    if (depth > 0) node.style.marginLeft = `${depth * 14}px`;
    const header = el('div', { class: 'comment-header' });
    header.append(
        el('span', { class: 'comment-author' }, c.author || '[deleted]'),
        el('span', { class: 'comment-score'  }, `▲ ${c.score ?? c.upvotes ?? 0}`),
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

// ── Audio player ──────────────────────────────────────────────────────────

function playTrack(src, label) {
    console.log(`[playTrack] src="${src}" label="${label}"`);
    const player  = document.getElementById('audio-player');
    const audio   = document.getElementById('player-audio');
    const labelEl = document.getElementById('player-label');
    player.hidden = false;
    labelEl.textContent = label || '';
    const resolved = new URL(src, location.href).href;
    console.log(`[playTrack] resolved="${resolved}" current="${audio.src}" same=${audio.src === resolved}`);
    if (audio.src !== resolved) audio.src = src;
    audio.play().catch(err => console.error('[playTrack] play() failed:', err));
}

async function playCard(postId) {
    console.log(`[playCard] postId=${postId}`);
    const post   = await fetchDetail(postId);
    const tracks = getMediaTracks(post?.body_html || '');
    if (tracks.length) playTrack(tracks[0].src, tracks[0].label);
    else console.warn('[playCard] no tracks found for post', postId);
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

function patchPost(postId, fields) {
    const post = allPosts.find(p => p.post_id === postId);
    if (post) Object.assign(post, fields);
    if (detailCache[postId]) Object.assign(detailCache[postId], fields);
}

// ── DOM helper ────────────────────────────────────────────────────────────

function el(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
}
