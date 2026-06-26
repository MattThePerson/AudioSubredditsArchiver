import json
import subprocess
import time
from pathlib import Path

from bs4 import BeautifulSoup

from lib.models import MediaResult, Post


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

def download_post_media(post: Post, data_dir: Path) -> list[MediaResult]:
    """Download all media for a post. Mutates post.body_html with local src paths."""
    soup = BeautifulSoup(post.body_html, 'html.parser') if post.body_html else None
    results = []

    for url in post.media_urls:
        result = MediaResult(status='failed')
        t0 = time.time()
        try:
            meta = _get_metadata(url)
            filename = f"[{meta['extractor']}] [{meta['id']}] {meta['title']}.{meta['ext']}"
            rel_path = Path("media") / post.post_id / filename
            savepath = data_dir / rel_path

            if savepath.exists():
                result.status = 'exists'
            else:
                _download(url, savepath)
                result.status = 'ok'

            result.filename = filename
            if soup:
                for a in soup.select('a.media-link'):
                    if a.get('href') == url:
                        a['data-local-media-src'] = rel_path.as_posix()

        except Exception as e:
            result.error = str(e)[:120]

        result.elapsed = time.time() - t0
        results.append(result)

    if soup:
        post.body_html = soup.prettify()
    return results
