import html as html_module
import re
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar

import requests
from bs4 import BeautifulSoup
from bs4.element import NavigableString

from lib.models import Comment, ParsedPost, Post

_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.36'

AUDIO_DOMAINS = [
    "soundgasm.net",
    "whyp.it",
]

_AUDIO_URL_RE = re.compile(
    r'https?://(?:' + '|'.join(re.escape(d) for d in AUDIO_DOMAINS) + r')[^\s)\]"\'<>]*'
)
# Matches [text](audio-url) markdown links
_MD_AUDIO_RE = re.compile(
    r'\[([^\]]+)\]\((' + _AUDIO_URL_RE.pattern + r')\)'
)
# Kept for compatibility — same pattern as _AUDIO_URL_RE
_COMMENT_URL_RE = _AUDIO_URL_RE
_BRACKET_RE = re.compile(r'\[([^\]]+)\]')

def normalise_subreddit(value: str) -> str:
    # accepts slug or any reddit URL
    if '/r/' not in value.lower():
        return value.strip('/')
    start = value.lower().find('/r/') + 3
    end = value.find('/', start)
    return value[start:] if end == -1 else value[start:end]

def fetch_listing(subreddit: str, sort: str, jar: MozillaCookieJar | None, limit: int = 100, timeframe: str | None = None) -> list[Post]:
    url = f"https://old.reddit.com/r/{subreddit}/{sort}.json?limit={min(limit, 100)}"
    if timeframe:
        url += f"&t={timeframe}"
    res = requests.get(url, cookies=jar, headers={'User-Agent': _UA})
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code} for {url}")
    data = res.json()
    children = data['data']['children']
    return [_parse_post(c['data']) for c in children]

def _parse_post_id(id_or_url: str) -> str:
    m = re.search(r'/comments/([a-z0-9]+)', id_or_url)
    return m.group(1) if m else id_or_url.strip('/')

def fetch_post(id_or_url: str, jar: MozillaCookieJar | None) -> Post:
    post_id = _parse_post_id(id_or_url)
    url = f"https://old.reddit.com/comments/{post_id}.json"
    res = requests.get(url, cookies=jar, headers={'User-Agent': _UA})
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code} for {url}")
    data = res.json()
    return _parse_post(data[0]['data']['children'][0]['data'])

def fetch_comments(post_id: str, subreddit: str, jar: MozillaCookieJar | None) -> list[Comment]:
    url = f"https://old.reddit.com/r/{subreddit}/comments/{post_id}.json"
    res = requests.get(url, cookies=jar, headers={'User-Agent': _UA})
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code}")
    data = res.json()
    children = data[1]['data']['children']
    return [_parse_comment(c['data']) for c in children if c['kind'] == 't1']

def fetch_archived_post(id_or_url: str, jar: MozillaCookieJar | None=None) -> Post:
    post_id = _parse_post_id(id_or_url)
    res = requests.get(
        "https://api.pullpush.io/reddit/submission/search",
        params={"ids": post_id},
        headers={'User-Agent': _UA},
        timeout=15,
        cookies=jar,
    )
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code}")
    data = res.json().get('data', [])
    if not data:
        raise Exception(f"post {post_id} not found in archive")
    post = _parse_post(data[0])
    post.source = "ihsoyct.github.io"
    return post

def fetch_archived_comments(post_id: str, jar: MozillaCookieJar|None = None) -> list[Comment]:
    res = requests.get(
        "https://api.pullpush.io/reddit/comment/search",
        params={"link_id": f"t3_{post_id}", "limit": 100},
        headers={'User-Agent': _UA},
        timeout=15,
        cookies=jar,
    )
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code}")
    items = res.json().get('data', [])

    by_id: dict[str, Comment] = {}
    for d in items:
        dt = datetime.fromtimestamp(d['created_utc'], tz=timezone.utc)
        by_id[d['id']] = Comment(
            id=        d['id'],
            author=    d.get('author', '[deleted]'),
            body=      d.get('body', ''),
            body_html= _body_to_comment_html(d.get('body', '')),
            score=     d.get('score', 0),
            date=      dt.strftime('%Y-%m-%d %H:%M'),
        )

    roots: list[Comment] = []
    for d in items:
        parent_id = d.get('parent_id') or ''
        if parent_id.startswith('t1_') and (parent := by_id.get(parent_id[3:])):
            parent.replies.append(by_id[d['id']])
        else:
            roots.append(by_id[d['id']])
    return roots

def split_raw_title(raw: str) -> tuple[str, str, list[str]]:
    matches = list(_BRACKET_RE.finditer(raw))
    if not matches:
        return '', raw.strip(), []
    if raw.startswith('['):
        category = matches[0].group(1)
        tags = [m.group(1) for m in matches[1:]]
    else:
        category = ''
        tags = [m.group(1) for m in matches]
    title = _BRACKET_RE.sub('', raw).strip()
    return category, title, tags

def _wrap_text_urls(soup: BeautifulSoup, media_urls: list[str]):
    """Find bare audio URLs in HTML text nodes and wrap them in <a class="media-link">."""
    for node in list(soup.find_all(string=_AUDIO_URL_RE)):
        if node.parent and node.parent.name == 'a':
            continue
        text = str(node)
        segs = _AUDIO_URL_RE.split(text)
        found_urls = _AUDIO_URL_RE.findall(text)
        if not found_urls:
            continue
        new_nodes: list = []
        for i, seg in enumerate(segs):
            if seg:
                new_nodes.append(NavigableString(seg))
            if i < len(found_urls):
                url = found_urls[i].rstrip('.,')
                a = soup.new_tag('a', href=url)
                a['class'] = 'media-link'
                a.string = url
                new_nodes.append(a)
                if url not in media_urls:
                    media_urls.append(url)
        for new_node in reversed(new_nodes):
            node.insert_after(new_node)
        node.extract()

def _mark_comment_html(raw_html: str) -> str:
    """Parse Reddit's HTML-encoded comment body_html, mark audio links as media-link."""
    if not raw_html:
        return ''
    soup = BeautifulSoup(html_module.unescape(raw_html), 'html.parser')
    for a in soup.select('a[href]'):
        href = a.get('href') or ''
        if isinstance(href, str) and any(domain in href for domain in AUDIO_DOMAINS):
            a['class'] = 'media-link'
    _wrap_text_urls(soup, [])
    return soup.prettify()

def _body_to_comment_html(body: str) -> str:
    """Convert raw markdown comment body to minimal HTML, wrapping audio links."""
    if not body:
        return ''
    # Combined pattern: markdown links take priority over bare URLs
    combined = re.compile(
        r'\[([^\]]+)\]\((' + _AUDIO_URL_RE.pattern + r')\)'
        r'|(' + _AUDIO_URL_RE.pattern + r')'
    )
    parts: list[str] = []
    cursor = 0
    for m in combined.finditer(body):
        parts.append(html_module.escape(body[cursor:m.start()]))
        if m.group(1):
            url = m.group(2).rstrip('.,')
            parts.append(f'<a class="media-link" href="{html_module.escape(url)}">{html_module.escape(m.group(1))}</a>')
        else:
            url = m.group(3).rstrip('.,')
            parts.append(f'<a class="media-link" href="{html_module.escape(url)}">{html_module.escape(url)}</a>')
        cursor = m.end()
    parts.append(html_module.escape(body[cursor:]))
    return ''.join(parts)

def _extract_body(d: dict) -> tuple[str, list[str]]:
    media_urls = []

    post_url = d.get('url') or ''
    if any(domain in post_url for domain in AUDIO_DOMAINS):
        media_urls.append(post_url)

    raw_html = d.get('selftext_html') or ''
    if not raw_html:
        return '', media_urls

    soup = BeautifulSoup(html_module.unescape(raw_html), 'html.parser')
    for a in soup.select('a[href]'):
        href = a.get('href') or ''
        if not isinstance(href, str):
            continue
        if any(domain in href for domain in AUDIO_DOMAINS):
            a['class'] = 'media-link'
            if href not in media_urls:
                media_urls.append(href)
    _wrap_text_urls(soup, media_urls)
    for m in _AUDIO_URL_RE.finditer(d.get('selftext') or ''):
        url = m.group().rstrip('.,')
        if url not in media_urls:
            media_urls.append(url)
    return soup.prettify(), media_urls

def extract_comment_media_urls(comments: list[Comment]) -> list[str]:
    urls: list[str] = []
    stack = list(comments)
    while stack:
        c = stack.pop()
        for m in _COMMENT_URL_RE.finditer(c.body):
            url = m.group().rstrip('.,')
            if url not in urls:
                urls.append(url)
        stack.extend(c.replies)
    return urls

def parse_title(title_raw: str) -> ParsedPost:
    category, title, tags = split_raw_title(title_raw)
    return ParsedPost(title=title, category=category, tags=tags)

def _parse_post(d: dict) -> Post:
    selftext = d.get('selftext') or ''
    if len(selftext) >= 39000:
        print(f"  warning: post {d['id']} body may be truncated ({len(selftext)} chars)")

    body_html, media_urls = _extract_body(d)
    dt = datetime.fromtimestamp(d['created_utc'], tz=timezone.utc)

    return Post(
        post_id=       d['id'],
        url=           f"https://www.reddit.com{d['permalink']}",
        subreddit=     d['subreddit'],
        author=        d.get('author', '[deleted]'),
        date_uploaded= dt.strftime('%Y-%m-%d %H:%M'),
        title_raw=     d.get('title', ''),
        flair=         d.get('link_flair_text') or '',
        body_html=     body_html,
        media_urls=    media_urls,
        upvotes=       d.get('score', 0),
    )

def _parse_comment(d: dict) -> Comment:
    dt = datetime.fromtimestamp(d['created_utc'], tz=timezone.utc)
    replies_raw = d.get('replies') or ''
    replies = []
    if isinstance(replies_raw, dict):
        for c in replies_raw['data']['children']:
            if c['kind'] == 't1':
                replies.append(_parse_comment(c['data']))
    return Comment(
        id=        d['id'],
        author=    d.get('author', '[deleted]'),
        body=      d.get('body', ''),
        body_html= _mark_comment_html(d.get('body_html') or ''),
        score=     d.get('score', 0),
        date=      dt.strftime('%Y-%m-%d %H:%M'),
        replies=   replies,
    )

def parse_int(value: str) -> int:
    value = value.strip().lower()
    if not value or value == '•':
        return 0
    multipliers = {'k': 1_000, 'm': 1_000_000, 'b': 1_000_000_000}
    if value[-1] in multipliers:
        return int(float(value[:-1]) * multipliers[value[-1]])
    try:
        return int(value)
    except ValueError:
        return 0
