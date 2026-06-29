import json
from datetime import datetime, timezone
from pathlib import Path

from lib.models import Comment, DownloadEntry, Interact, MediaEntry, Post, PostIndexEntry, UserEntry


def read_json(path: Path) -> dict | list:
    if not path.exists():
        return {}
    with open(path, encoding='utf-8') as f:
        return json.load(f)

def write_json(data: dict | list, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=4, ensure_ascii=False)

def load_post(path: Path) -> Post | None:
    raw = read_json(path)
    if not isinstance(raw, dict) or not raw:
        return None
    return Post.model_validate(raw)

def load_interact(path: Path) -> Interact:
    raw = read_json(path)
    if not isinstance(raw, dict) or not raw:
        return Interact()
    return Interact.model_validate(raw)

def load_downloads(dir: Path) -> dict[str, DownloadEntry]:
    raw = read_json(dir / 'downloads.json')
    if not isinstance(raw, dict):
        return {}
    return {k: DownloadEntry.model_validate(v) for k, v in raw.items()}

def save_downloads(downloads: dict[str, DownloadEntry], dir: Path):
    write_json({k: v.model_dump() for k, v in downloads.items()}, dir / 'downloads.json')

def save_post(post: Post, data_dir: Path):
    write_json(post.model_dump(exclude={'upvotes'}), data_dir / 'posts' / f"{post.post_id}.json")

def load_user(data_dir: Path) -> dict[str, UserEntry]:
    raw = read_json(data_dir / 'user.json')
    if not isinstance(raw, dict):
        return {}
    return {k: UserEntry.model_validate(v) for k, v in raw.items()}

def save_user(user: dict[str, UserEntry], data_dir: Path):
    write_json({k: v.model_dump() for k, v in user.items()}, data_dir / 'user.json')

def load_posts_index(data_dir: Path) -> dict[str, PostIndexEntry]:
    raw = read_json(data_dir / 'posts.json')
    if not isinstance(raw, dict):
        return {}
    return {k: PostIndexEntry.model_validate(v) for k, v in raw.items()}

def save_posts_index(index: dict[str, PostIndexEntry], data_dir: Path):
    write_json({k: v.model_dump() for k, v in index.items()}, data_dir / 'posts.json')

def media_entry_exists(media_id: str, data_dir: Path) -> bool:
    return (data_dir / 'media' / 'metadata' / f"{media_id}.json").exists()

def save_media_entry(media_id: str, entry: MediaEntry, data_dir: Path):
    write_json(entry.model_dump(), data_dir / 'media' / 'metadata' / f"{media_id}.json")

def _resolve_media_filename(media_id: str, media_dir: Path) -> str:
    """Find the audio file for media_id by stem match; returns filename or ''."""
    if not media_dir.is_dir():
        return ''
    match = next((f for f in media_dir.glob(f"{media_id}.*") if f.is_file()), None)
    return match.name if match else ''

def load_media_entry(media_id: str, data_dir: Path) -> MediaEntry | None:
    raw = read_json(data_dir / 'media' / 'metadata' / f"{media_id}.json")
    if not isinstance(raw, dict) or not raw:
        return None
    entry = MediaEntry.model_validate(raw)
    if not entry.filename:
        entry.filename = _resolve_media_filename(media_id, data_dir / 'media')
    return entry

def build_media_index(data_dir: Path):
    """Aggregate all media/metadata/<id>.json files into media.json."""
    metadata_dir = data_dir / 'media' / 'metadata'
    index = {}
    for f in sorted(metadata_dir.glob('*.json')):
        raw = read_json(f)
        if isinstance(raw, dict) and raw:
            index[f.stem] = raw
    write_json(index, data_dir / 'media.json')

def load_media_index(data_dir: Path) -> dict[str, MediaEntry]:
    """Load the aggregated media.json index."""
    raw = read_json(data_dir / 'media.json')
    if not isinstance(raw, dict):
        return {}
    media_dir = data_dir / 'media'
    stem_map = {f.stem: f.name for f in media_dir.iterdir() if f.is_file()} \
        if media_dir.is_dir() else {}
    result = {}
    for k, v in raw.items():
        entry = MediaEntry.model_validate(v)
        if not entry.filename:
            entry.filename = stem_map.get(k, '')
        result[k] = entry
    return result

def save_interact(post: Post, data_dir: Path, comments: list[Comment] | None = None):
    path = data_dir / 'posts' / f"{post.post_id}-interact.json"
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    existing = load_interact(path)
    serialized_comments = [c.model_dump() for c in comments] if comments is not None else [c.model_dump() for c in existing.comments]
    write_json({
        'date_scraped': now,
        'date_added':   existing.date_added or now,
        'upvotes':      post.upvotes,
        'comments':     serialized_comments,
    }, path)
