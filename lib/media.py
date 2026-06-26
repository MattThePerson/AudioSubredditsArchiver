import json
import subprocess
import time
from pathlib import Path

from bs4 import BeautifulSoup


def _ytdlp(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(["yt-dlp"] + args, capture_output=True, text=True)

def _get_metadata(url: str) -> dict:
    r = _ytdlp(["--dump-json", "--no-playlist", url])
    if r.returncode != 0:
        raise Exception(r.stderr.strip() or "yt-dlp metadata failed")
    return json.loads(r.stdout)

def _download(url: str, savepath: Path):
    savepath.parent.mkdir(parents=True, exist_ok=True)
    r = _ytdlp(["--no-playlist", "-o", str(savepath), url])
    if r.returncode != 0:
        raise Exception(r.stderr.strip() or "yt-dlp download failed")

def download_post_media(post: dict, data_dir: Path) -> tuple[str, list[dict]]:
    """Download all media for a post. Returns (updated_body_html, results)."""
    body = post.get('body_html', '')
    soup = BeautifulSoup(body, 'html.parser') if body else None
    results = []

    for url in post.get('media_urls', []):
        entry = {'url': url, 'status': None, 'filename': None, 'elapsed': 0.0, 'error': None}
        t0 = time.time()
        try:
            meta = _get_metadata(url)
            filename = f"[{meta['extractor']}] [{meta['id']}] {meta['title']}.{meta['ext']}"
            rel_path = Path("media") / post['post_id'] / filename
            savepath = data_dir / rel_path

            if savepath.exists():
                entry['status'] = 'exists'
            else:
                _download(url, savepath)
                entry['status'] = 'ok'

            entry['filename'] = filename
            if soup:
                for a in soup.select('a.media-link'):
                    if a.get('href') == url:
                        a['data-local-media-src'] = rel_path.as_posix()

        except Exception as e:
            entry['status'] = 'failed'
            entry['error'] = str(e)[:120]

        entry['elapsed'] = time.time() - t0
        results.append(entry)

    return (soup.prettify() if soup else body), results
