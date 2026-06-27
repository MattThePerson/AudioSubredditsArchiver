from pathlib import Path

from lib.io import load_interact, load_post, load_posts_index, load_user
from lib.models import Interact, Post, PostIndexEntry, UserEntry


def _merge_post(post: Post, interact: Interact, user_entry: UserEntry, parsed_entry: PostIndexEntry | None, include_body: bool) -> dict:
    merged = {k: v for k, v in post.model_dump(exclude={'upvotes'}).items() if include_body or k != 'body_html'}
    merged['title']           = parsed_entry.title if parsed_entry else post.title_raw
    merged['category']        = parsed_entry.category if parsed_entry else ''
    merged['tags']            = parsed_entry.tags if parsed_entry else []
    merged['date_scraped']    = interact.date_scraped
    merged['date_added']      = interact.date_added
    merged['upvotes']         = interact.upvotes
    merged['comments']        = [c.model_dump() for c in interact.comments]
    merged['user_tags']       = user_entry.user_tags
    merged['user_favourited'] = user_entry.user_favourited
    merged['date_favourited'] = user_entry.date_favourited
    return merged


def list_posts(data_dir: Path) -> list[dict]:
    posts_dir = data_dir / 'posts'
    if not posts_dir.exists():
        return []
    user = load_user(data_dir)
    parsed_all = load_posts_index(data_dir)
    results = []
    for post_file in posts_dir.glob('*.json'):
        if post_file.stem.endswith('-interact'):
            continue
        post = load_post(post_file)
        if not post:
            continue
        interact = load_interact(posts_dir / f"{post.post_id}-interact.json")
        parsed_entry = parsed_all.get(post.post_id)
        results.append(_merge_post(post, interact, user.get(post.post_id, UserEntry()), parsed_entry, include_body=False))
    results.sort(key=lambda p: p.get('date_added', ''), reverse=True)
    return results


def get_post(post_id: str, data_dir: Path) -> dict | None:
    post_file = data_dir / 'posts' / f"{post_id}.json"
    if not post_file.exists():
        return None
    post = load_post(post_file)
    if not post:
        return None
    interact     = load_interact(data_dir / 'posts' / f"{post_id}-interact.json")
    user_entry   = load_user(data_dir).get(post_id, UserEntry())
    parsed_entry = load_posts_index(data_dir).get(post_id)
    return _merge_post(post, interact, user_entry, parsed_entry, include_body=True)
