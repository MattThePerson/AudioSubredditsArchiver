import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory

from lib import config, env, io
from lib import posts as post_lib
from lib import waveform as waveform_lib
from lib.models import UserEntry

cfg = config.getConfig()
data_dir = Path(cfg.data_dir)
app = Flask("Audio Subreddits Archive Viewer", static_folder=str(env.STATIC), static_url_path="")


@app.route('/')
@app.route('/audios/')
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
    entry = user.setdefault(post_id, UserEntry())
    if tag not in entry.user_tags:
        entry.user_tags.append(tag)
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/posts/<post_id>/tag', methods=['DELETE'])
def API_remove_tag(post_id):
    tag = (request.json or {}).get('tag', '').strip()
    if not tag:
        return jsonify({'error': 'tag required'}), 400
    user = io.load_user(data_dir)
    entry = user.setdefault(post_id, UserEntry())
    entry.user_tags = [t for t in entry.user_tags if t != tag]
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/posts/<post_id>/favourite', methods=['POST'])
def API_toggle_favourite(post_id):
    user  = io.load_user(data_dir)
    entry = user.setdefault(post_id, UserEntry())
    now   = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    if entry.user_favourited:
        entry.user_favourited = False
        # date_favourited intentionally preserved
    else:
        entry.user_favourited = True
        if not entry.date_favourited:
            entry.date_favourited = now
    io.save_user(user, data_dir)
    return jsonify(_user_response(post_id, user))


@app.route('/api/media')
def API_media_list():
    index = io.load_media_index(data_dir)
    return jsonify({k: v.model_dump() for k, v in index.items()})


@app.route('/api/media/<media_id>/archive', methods=['POST'])
def API_archive_media(media_id):
    data_path = data_dir / 'media' / 'data.json'
    raw: dict = json.loads(data_path.read_text(encoding='utf-8')) if data_path.exists() else {}
    entry = raw.pop(media_id, None)
    if entry is None:
        return jsonify({'error': 'not found'}), 404
    filename = entry.get('filename', '')
    if filename:
        src = data_dir / 'media' / filename
        if src.exists():
            trash = data_dir / '.trash'
            trash.mkdir(exist_ok=True)
            shutil.move(str(src), str(trash / filename))
    data_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2), encoding='utf-8')
    return jsonify({'ok': True})


@app.route('/api/media/<media_id>')
def API_media_entry(media_id):
    entry = io.load_media_entry(media_id, data_dir)
    if entry is None:
        return jsonify({'error': 'not found'}), 404
    return jsonify(entry.model_dump())


@app.route('/api/waveform/<media_id>')
def API_waveform(media_id: str):
    try:
        peaks = waveform_lib.get_or_generate(media_id, data_dir)
    except RuntimeError as e:
        return jsonify({'error': str(e)}), 500
    if peaks is None:
        return jsonify({'error': 'media not found'}), 404
    return jsonify(peaks)


@app.route('/media/<path:filename>')
def API_media(filename):
    return send_from_directory(str(data_dir / 'media'), filename)


def _user_response(post_id: str, user: dict[str, UserEntry]) -> dict:
    entry = user.get(post_id, UserEntry())
    return {
        'user_tags':       entry.user_tags,
        'user_favourited': entry.user_favourited,
        'date_favourited': entry.date_favourited,
    }


if __name__ == "__main__":
    port = 9014
    import sys
    if len(sys.argv) > 1:
        port = int(sys.argv[1])
    app.run(port=port)
