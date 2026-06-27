import json
import subprocess
import time
from collections.abc import Generator
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from bs4 import BeautifulSoup

from lib import io
from lib.models import MediaEntry, MediaRef, MediaResult, Post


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

def iter_download_post_media(post: Post, data_dir: Path, media_data: dict[str, MediaEntry]) -> Generator[tuple[Literal['pending'], str] | tuple[Literal['result'], MediaResult], None, None]:
    """Generator: yields ('pending', filename) before each download, ('result', MediaResult) after.
    Mutates post.body_html with local src paths and populates media_data in-place."""
    soup = BeautifulSoup(post.body_html, 'html.parser') if post.body_html else None
    now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')

    for url in post.media_urls:
        result = MediaResult(status='failed')
        t0 = time.time()
        try:
            meta = _get_metadata(url)
            media_id = f"{meta['extractor']}_{meta['id']}"
            filename = f"{media_id}.{meta['ext']}"
            savepath = data_dir / 'media' / filename
            result.filename = filename

            if savepath.exists():
                result.status = 'exists'
            else:
                yield ('pending', filename)
                t0 = time.time()
                _download(url, savepath)
                result.status = 'ok'

            if media_id not in media_data:
                media_data[media_id] = MediaEntry(
                    url=url,
                    filename=filename,
                    date_downloaded=now,
                    duration=meta.get('duration'),
                    filesize=meta.get('filesize') or meta.get('filesize_approx'),
                    title=meta.get('title'),
                    description=meta.get('description'),
                )
                io.save_media_data(media_data, data_dir)

            if soup:
                for a in soup.select('a.media-link'):
                    if a.get('href') == url:
                        a['data-local-media-src'] = f"media/{filename}"

            post.media.append(MediaRef(
                url=url,
                media_id=media_id,
                filename=filename,
                audio_title=meta.get('title'),
            ))
        except Exception as e:
            result.error = str(e)[:120]

        result.elapsed = time.time() - t0
        yield ('result', result)

    if soup:
        post.body_html = soup.prettify()
