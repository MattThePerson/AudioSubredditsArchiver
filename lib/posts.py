from pathlib import Path

from lib.io import load_interact, load_media_index, load_post, load_posts_index, load_user
from lib.models import MediaEntry, MediaRef, PostIndexEntry, UserEntry


def _build_media(media_refs: list[MediaRef], media_data: dict[str, MediaEntry]) -> dict:
    result = {}
    for ref in media_refs:
        entry = media_data.get(ref.media_id)
        result[ref.media_id] = entry.model_dump() if entry else {
            'url': ref.url, 'filename': ref.filename, 'title': ref.audio_title,
        }
    return result


def _entry_to_dict(entry: PostIndexEntry, user_entry: UserEntry, media_data: dict[str, MediaEntry]) -> dict:
    merged = entry.model_dump(exclude={'media'})
    merged['user_tags']       = user_entry.user_tags
    merged['user_favourited'] = user_entry.user_favourited
    merged['date_favourited'] = user_entry.date_favourited
    merged['media'] = _build_media(entry.media, media_data)
    return merged


def list_posts(data_dir: Path) -> list[dict]:
    posts_index = load_posts_index(data_dir)
    user        = load_user(data_dir)
    media_data  = load_media_index(data_dir)
    results = [
        _entry_to_dict(entry, user.get(post_id, UserEntry()), media_data)
        for post_id, entry in posts_index.items()
    ]
    results.sort(key=lambda p: p.get('date_added', ''), reverse=True)
    return results


def get_post(post_id: str, data_dir: Path) -> dict | None:
    entry = load_posts_index(data_dir).get(post_id)
    if entry is None:
        return None
    post       = load_post(data_dir / 'posts' / f"{post_id}.json")
    interact   = load_interact(data_dir / 'posts' / f"{post_id}-interact.json")
    user_entry = load_user(data_dir).get(post_id, UserEntry())
    media_data = load_media_index(data_dir)
    merged     = _entry_to_dict(entry, user_entry, media_data)
    merged['body_html'] = post.body_html if post else ''
    merged['comments']  = [c.model_dump() for c in interact.comments]
    return merged
