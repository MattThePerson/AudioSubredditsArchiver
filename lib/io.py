import json
from datetime import datetime, timezone
from pathlib import Path

from lib.models import Comment, DownloadEntry, ParsedPost, Post, PostIndexEntry

def read_json(path: Path) -> dict | list:
    if not path.exists():
        return {}
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)

def write_json(data: dict | list, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=4, ensure_ascii=False)

def load_downloads(data_dir: Path) -> dict[str, DownloadEntry]:
    raw = read_json(data_dir / 'downloads.json')
    if not isinstance(raw, dict):
        return {}
    return {k: DownloadEntry.model_validate(v) for k, v in raw.items()}

def save_downloads(downloads: dict[str, DownloadEntry], data_dir: Path):
    write_json({k: v.model_dump() for k, v in downloads.items()}, data_dir / 'downloads.json')

def save_post(post: Post, data_dir: Path):
    write_json(post.model_dump(exclude={'upvotes'}), data_dir / 'posts' / f"{post.post_id}.json")

def load_user(data_dir: Path) -> dict:
    result = read_json(data_dir / 'user.json')
    return result if isinstance(result, dict) else {}

def save_user(user: dict, data_dir: Path):
    write_json(user, data_dir / 'user.json')

def load_posts_index(data_dir: Path) -> dict[str, PostIndexEntry]:
    raw = read_json(data_dir / 'posts.json')
    if not isinstance(raw, dict):
        return {}
    return {k: PostIndexEntry.model_validate(v) for k, v in raw.items()}

def save_posts_index(index: dict[str, PostIndexEntry], data_dir: Path):
    write_json({k: v.model_dump() for k, v in index.items()}, data_dir / 'posts.json')

def save_interact(post: Post, data_dir: Path, comments: list[Comment] | None = None):
    path = data_dir / 'posts' / f"{post.post_id}-interact.json"
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    existing = read_json(path) if path.exists() else {}
    serialized_comments = [c.model_dump() for c in comments] if comments is not None else existing.get('comments', [])
    write_json({
        'date_scraped': now,
        'date_added':   existing.get('date_added', now),
        'upvotes':      post.upvotes,
        'comments':     serialized_comments,
    }, path)
