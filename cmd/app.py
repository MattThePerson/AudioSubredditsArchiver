from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

from lib import config, env
from lib import io, posts as post_lib

cfg = config.getConfig()
data_dir = Path(cfg.data_dir)
app = Flask("Audio Subreddits Archive Viewer", static_folder=str(env.STATIC), static_url_path="")


@app.route('/')
def home():
    return send_from_directory(env.STATIC, 'index.html')


@app.route('/api/posts')
def API_list_posts():
    return jsonify(post_lib.list_posts(data_dir))


@app.route('/api/posts/<post_id>')
def API_get_post(post_id):
    post = post_lib.get_post(post_id, data_dir)
    if post is None:
        return jsonify({'error': 'not found'}), 404
    return jsonify(post)


@app.route('/api/posts/<post_id>/tag', methods=['POST'])
def API_add_tag(post_id):
    tag = (request.json or {}).get('tag', '').strip()
    if not tag:
        return jsonify({'error': 'tag required'}), 400
    user = io.load_user(data_dir)
    entry = user.setdefault(post_id, {})
    tags = entry.setdefault('user_tags', [])
    if tag not in tags:
        tags.append(tag)
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/posts/<post_id>/tag', methods=['DELETE'])
def API_remove_tag(post_id):
    tag = (request.json or {}).get('tag', '').strip()
    if not tag:
        return jsonify({'error': 'tag required'}), 400
    user = io.load_user(data_dir)
    entry = user.get(post_id, {})
    entry['user_tags'] = [t for t in entry.get('user_tags', []) if t != tag]
    user[post_id] = entry
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/posts/<post_id>/favourite', methods=['POST'])
def API_toggle_favourite(post_id):
    user  = io.load_user(data_dir)
    entry = user.setdefault(post_id, {})
    now   = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    if entry.get('user_favourited'):
        entry['user_favourited'] = False
        # date_favourited intentionally preserved
    else:
        entry['user_favourited'] = True
        if not entry.get('date_favourited'):
            entry['date_favourited'] = now
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/downloads')
def API_downloads():
    return jsonify(io.load_downloads(data_dir))


@app.route('/media/<post_id>/<path:filename>')
def API_media(post_id, filename):
    media_dir = data_dir / 'media' / post_id
    return send_from_directory(str(media_dir), filename)


def _user_response(post_id: str, user: dict) -> dict:
    entry = user.get(post_id, {})
    return {
        'user_tags':       entry.get('user_tags', []),
        'user_favourited': entry.get('user_favourited', False),
        'date_favourited': entry.get('date_favourited', None),
    }


if __name__ == "__main__":
    port = 9014
    import sys
    if len(sys.argv) > 1:
        port = int(sys.argv[1])
    app.run(port=port)
