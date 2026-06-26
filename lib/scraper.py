import html as html_module
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar

import requests
from bs4 import BeautifulSoup

from lib.models import Comment, Post

_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.36'

AUDIO_DOMAINS = [
    "soundgasm.net",
    "whyp.it",
]

def _has_audio(d: dict) -> bool:
    text = (d.get('url') or '') + ' ' + (d.get('selftext') or '')
    return any(domain in text for domain in AUDIO_DOMAINS)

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
    return [_parse_post(c['data']) for c in children if _has_audio(c['data'])]

def fetch_comments(post_id: str, subreddit: str, jar: MozillaCookieJar | None) -> list[Comment]:
    url = f"https://old.reddit.com/r/{subreddit}/comments/{post_id}.json"
    res = requests.get(url, cookies=jar, headers={'User-Agent': _UA})
    if res.status_code != 200:
        raise Exception(f"bad status {res.status_code}")
    data = res.json()
    children = data[1]['data']['children']
    return [_parse_comment(c['data']) for c in children if c['kind'] == 't1']

def split_raw_title(raw: str) -> tuple[str, str, list[str]]:
    if not raw.startswith('['):
        return '', raw, []
    parts = raw.split('] ', 1)
    if len(parts) < 2:
        return '', raw, []
    category = parts[0].lstrip('[')
    tag_parts = parts[1].split(' [')
    title = tag_parts[0]
    tags = [t.rstrip(']') for t in tag_parts[1:]]
    return category, title, tags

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
        href = a.get('href', '')
        if any(domain in href for domain in AUDIO_DOMAINS):
            a['class'] = 'media-link'
            if href not in media_urls:
                media_urls.append(href)
    return soup.prettify(), media_urls

def _parse_post(d: dict) -> Post:
    selftext = d.get('selftext') or ''
    if len(selftext) >= 39000:
        print(f"  warning: post {d['id']} body may be truncated ({len(selftext)} chars)")

    category, title, tags = split_raw_title(d.get('title', ''))
    body_html, media_urls = _extract_body(d)
    dt = datetime.fromtimestamp(d['created_utc'], tz=timezone.utc)

    return Post(
        post_id=       d['id'],
        url=           f"https://www.reddit.com{d['permalink']}",
        subreddit=     d['subreddit'],
        author=        d.get('author', '[deleted]'),
        date_uploaded= dt.strftime('%Y-%m-%d %H:%M'),
        title_raw=     d.get('title', ''),
        title=         title,
        category=      category,
        tags=          tags,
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
        id=      d['id'],
        author=  d.get('author', '[deleted]'),
        body=    d.get('body', ''),
        score=   d.get('score', 0),
        date=    dt.strftime('%Y-%m-%d %H:%M'),
        replies= replies,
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
