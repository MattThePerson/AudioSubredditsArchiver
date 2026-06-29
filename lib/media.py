import json
import subprocess
import time
from collections.abc import Generator
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Literal

import mutagen
import requests
from bs4 import BeautifulSoup

from lib import io
from lib.models import Comment, MediaEntry, MediaRef, MediaResult, Post


def _ytdlp(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(["yt-dlp"] + args, capture_output=True, text=True)

def _get_metadata(url: str) -> dict:
    r = _ytdlp(["--dump-json", "--no-playlist", url])
    if r.returncode != 0:
        raise Exception(r.stderr.strip() or "yt-dlp metadata failed")
    return json.loads(r.stdout)

def _probe_file(path: Path) -> tuple[int, float | None]:
    filesize = path.stat().st_size
    try:
        f = mutagen.File(path)
        duration = f.info.length if f else None
    except Exception:
        duration = None
    return filesize, duration

def _download(url: str, savepath: Path):
    savepath.parent.mkdir(parents=True, exist_ok=True)
    r = _ytdlp(["--no-playlist", "-o", str(savepath), url])
    if r.returncode != 0:
        raise Exception(r.stderr.strip() or "yt-dlp download failed")

def _enrich_meta(meta: dict) -> tuple[str | None, str | None]:
    """Return (date_uploaded, author) from yt-dlp metadata, with per-extractor logic.
    Returns (None, None) for unknown extractors or when data is unavailable."""
    extractor = meta.get('extractor', '')
    author = meta.get('uploader') or meta.get('channel') or None

    if extractor == 'whyp':
        ts = meta.get('timestamp')
        date_uploaded = datetime.fromtimestamp(ts, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S') if ts else None
        return date_uploaded, author

    if extractor == 'soundgasm':
        # yt-dlp exposes the direct audio URL in meta['url']; HEAD it for Last-Modified
        audio_url = meta.get('url')
        if audio_url:
            try:
                r = requests.head(audio_url, allow_redirects=True, timeout=8)
                lm = r.headers.get('Last-Modified')
                if lm:
                    dt = parsedate_to_datetime(lm).astimezone(timezone.utc)
                    return dt.strftime('%Y-%m-%d %H:%M:%S'), author
            except Exception:
                pass
        return None, author

    return None, author

MediaEvent = tuple[Literal['pending'], str] | tuple[Literal['result'], MediaResult]

def iter_download_url(url: str, data_dir: Path) -> Generator[MediaEvent, None, None]:
    """Generator: yields ('pending', filename) before downloading, ('result', MediaResult) after.
    Saves media/metadata/<media_id>.json if not already present."""
    result = MediaResult(status='failed')
    t0 = time.time()
    now = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    try:
        meta = _get_metadata(url)
        media_id = f"{meta['extractor']}_{meta['id']}"
        filename = f"{media_id}.{meta['ext']}"
        savepath = data_dir / 'media' / filename
        result.filename = filename
        result.media_id = media_id
        result.audio_title = meta.get('title')

        if savepath.exists():
            result.status = 'exists'
        else:
            yield ('pending', filename)
            t0 = time.time()
            _download(url, savepath)
            result.status = 'ok'

        filesize, duration = _probe_file(savepath)
        date_uploaded, author = _enrich_meta(meta)
        io.save_media_entry(media_id, MediaEntry(
            url=url,
            filename=filename,
            date_downloaded=now,
            duration=duration,
            filesize=filesize,
            title=meta.get('title'),
            description=meta.get('description'),
            date_uploaded=date_uploaded,
            author=author,
            extractor=meta.get('extractor'),
        ), data_dir)
        # if not io.media_entry_exists(media_id, data_dir):
    except Exception as e:
        result.error = str(e)[:120]

    result.elapsed = time.time() - t0
    yield ('result', result)


def iter_download_post_media(post: Post, data_dir: Path) -> Generator[MediaEvent, None, None]:
    """Generator: yields ('pending', filename) before each download, ('result', MediaResult) after.
    Mutates post.body_html with local src paths."""
    soup = BeautifulSoup(post.body_html, 'html.parser') if post.body_html else None

    for url in post.media_urls:
        result: MediaResult | None = None
        for event, data in iter_download_url(url, data_dir):
            if event == 'result':
                assert isinstance(data, MediaResult)
                result = data
            yield (event, data)  # type: ignore[misc]

        if result and result.status != 'failed' and result.media_id and result.filename:
            if soup:
                for a in soup.select('a.media-link'):
                    if a.get('href') == url:
                        a['data-local-media-src'] = f"media/{result.filename}"
            post.media.append(MediaRef(
                url=url,
                media_id=result.media_id,
                filename=result.filename,
                audio_title=result.audio_title,
            ))

    if soup:
        post.body_html = soup.prettify()


def inject_comment_media_srcs(comments: list[Comment], media_refs: list[MediaRef]):
    """Inject data-local-media-src into <a class="media-link"> elements in comment body_html."""
    url_to_filename = {ref.url: ref.filename for ref in media_refs}
    stack = list(comments)
    while stack:
        c = stack.pop()
        if c.body_html:
            soup = BeautifulSoup(c.body_html, 'html.parser')
            changed = False
            for a in soup.select('a.media-link'):
                href = str(a.get('href', ''))
                if href in url_to_filename:
                    a['data-local-media-src'] = f"media/{url_to_filename[href]}"
                    changed = True
            if changed:
                c.body_html = soup.prettify()
        stack.extend(c.replies)
