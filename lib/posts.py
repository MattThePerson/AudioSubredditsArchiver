from pathlib import Path

from lib.io import load_posts_index, load_user, read_json


def _merge_post(post: dict, interact: dict, user_entry: dict, parsed_entry: dict, include_body: bool) -> dict:
    merged = {k: v for k, v in post.items() if include_body or k != 'body_html'}
    merged['title']           = parsed_entry.get('title', post.get('title_raw', ''))
    merged['category']        = parsed_entry.get('category', '')
    merged['tags']            = parsed_entry.get('tags', [])
    merged['date_scraped']    = interact.get('date_scraped', '')
    merged['date_added']      = interact.get('date_added', '')
    merged['upvotes']         = interact.get('upvotes', 0)
    merged['comments']        = interact.get('comments', [])
    merged['user_tags']       = user_entry.get('user_tags', [])
    merged['user_favourited'] = user_entry.get('user_favourited', False)
    merged['date_favourited'] = user_entry.get('date_favourited', None)
    return merged


def list_posts(data_dir: Path) -> list[dict]:
    posts_dir = data_dir / 'posts'
    if not posts_dir.exists():
        return []
    user = load_user(data_dir)
    parsed_all = {k: v.model_dump() for k, v in load_posts_index(data_dir).items()}
    results = []
    for post_file in posts_dir.glob('*.json'):
        if post_file.stem.endswith('-interact'):
            continue
        post = read_json(post_file)
        if not post:
            continue
        post_id = post.get('post_id', post_file.stem)
        interact = read_json(posts_dir / f"{post_id}-interact.json")
        parsed_entry = parsed_all.get(post_id, {})
        results.append(_merge_post(post, interact, user.get(post_id, {}), parsed_entry, include_body=False))
    results.sort(key=lambda p: p.get('date_added', ''), reverse=True)
    return results


def get_post(post_id: str, data_dir: Path) -> dict | None:
    post_file = data_dir / 'posts' / f"{post_id}.json"
    if not post_file.exists():
        return None
    post       = read_json(post_file)
    interact   = read_json(data_dir / 'posts' / f"{post_id}-interact.json")
    user_entry = load_user(data_dir).get(post_id, {})
    parsed_all = {k: v.model_dump() for k, v in load_posts_index(data_dir).items()}
    parsed_entry = parsed_all.get(post_id, {})
    return _merge_post(post, interact, user_entry, parsed_entry, include_body=True)
