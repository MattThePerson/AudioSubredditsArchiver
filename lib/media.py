import json
import subprocess
import time
from collections.abc import Generator
from pathlib import Path
from typing import Literal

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

def iter_download_post_media(post: Post, data_dir: Path) -> Generator[tuple[Literal['pending'], str] | tuple[Literal['result'], MediaResult], None, None]:
    """Generator: yields ('pending', filename) before download, ('result', MediaResult) after.
    Mutates post.body_html with local src paths once the generator is exhausted."""
    soup = BeautifulSoup(post.body_html, 'html.parser') if post.body_html else None

    for url in post.media_urls:
        result = MediaResult(status='failed')
        t0 = time.time()
        try:
            meta = _get_metadata(url)
            filename = f"{meta['extractor']}_{meta['id']}.{meta['ext']}"
            rel_path = Path("media") / post.post_id / filename
            savepath = data_dir / rel_path
            result.filename = filename

            if savepath.exists():
                result.status = 'exists'
            else:
                yield ('pending', filename)
                t0 = time.time()  # measure only the download, not metadata
                _download(url, savepath)
                result.status = 'ok'

            if soup:
                for a in soup.select('a.media-link'):
                    if a.get('href') == url:
                        a['data-local-media-src'] = rel_path.as_posix()
        except Exception as e:
            result.error = str(e)[:120]

        result.elapsed = time.time() - t0
        yield ('result', result)

    if soup:
        post.body_html = soup.prettify()
