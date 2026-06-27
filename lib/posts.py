from pathlib import Path

from lib.io import load_interact, load_media_data, load_post, load_posts_index, load_user
from lib.models import MediaEntry, PostIndexEntry, UserEntry

UrlToItem = dict[str, tuple[str, MediaEntry]]


def _entry_to_dict(entry: PostIndexEntry, user_entry: UserEntry, url_to_item: UrlToItem | None = None) -> dict:
    merged = entry.model_dump()
    merged['user_tags']       = user_entry.user_tags
    merged['user_favourited'] = user_entry.user_favourited
    merged['date_favourited'] = user_entry.date_favourited
    if url_to_item is not None:
        merged['media'] = _build_media(entry.media_urls, url_to_item)
    return merged


def _build_media(media_urls: list[str], url_to_item: UrlToItem) -> dict:
    result = {}
    for url in media_urls:
        item = url_to_item.get(url)
        if item:
            mid, entry = item
            result[mid] = entry.model_dump()
    return result


def _make_url_to_item(data_dir: Path) -> UrlToItem:
    media_data = load_media_data(data_dir)
    return {e.url: (mid, e) for mid, e in media_data.items()}


def list_posts(data_dir: Path) -> list[dict]:
    posts_index = load_posts_index(data_dir)
    user        = load_user(data_dir)
    url_to_item = _make_url_to_item(data_dir)
    results = [
        _entry_to_dict(entry, user.get(post_id, UserEntry()), url_to_item)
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
    merged     = _entry_to_dict(entry, user_entry, _make_url_to_item(data_dir))
    merged['body_html'] = post.body_html if post else ''
    merged['comments']  = [c.model_dump() for c in interact.comments]
    return merged
