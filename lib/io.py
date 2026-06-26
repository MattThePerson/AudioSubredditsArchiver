import json
from datetime import datetime, timezone
from pathlib import Path

def read_json(path: Path) -> dict | list:
    if not path.exists():
        return {}
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)

def write_json(data: dict | list, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=4, ensure_ascii=False)

def load_downloads(data_dir: Path) -> dict:
    result = read_json(data_dir / 'downloads.json')
    return result if isinstance(result, dict) else {}

def save_downloads(downloads: dict, data_dir: Path):
    write_json(downloads, data_dir / 'downloads.json')

def save_post(post: dict, data_dir: Path):
    # immutable fields only
    keys = ['post_id', 'url', 'subreddit', 'author', 'date_uploaded',
            'title_raw', 'title', 'category', 'tags', 'flair', 'body_html', 'media_urls']
    write_json({k: post[k] for k in keys}, data_dir / 'posts' / f"{post['post_id']}.json")

def save_interact(post: dict, data_dir: Path):
    path = data_dir / 'posts' / f"{post['post_id']}-interact.json"
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    existing = read_json(path) if path.exists() else {}
    write_json({
        'date_scraped':    now,
        'date_added':      existing.get('date_added', now),
        'upvotes':         post.get('upvotes', 0),
        'comments':        existing.get('comments', []),
        'user_tags':       existing.get('user_tags', []),
        'user_favourited': existing.get('user_favourited', False),
    }, path)
