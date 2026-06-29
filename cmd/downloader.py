import argparse
import shutil
import sys
import time
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from typing import Literal

from lib import config, cookies, io, media, scraper
from lib.models import (
    Comment,
    DownloadEntry,
    MediaRef,
    MediaResult,
    Post,
    PostIndexEntry,
)

_RESET = '\033[0m'
_BLUE  = '\033[94m'
_GREEN = '\033[92m'
_RED   = '\033[91m'
_DIM   = '\033[2m'
_SEP   = ' · '

# ====================================================================================================
# Helpers
# ====================================================================================================

def _count_comments(comments: list[Comment]) -> int:
    total = 0
    stack = list(comments)
    while stack:
        c = stack.pop()
        total += 1
        stack.extend(c.replies)
    return total

def _download_audio(url: str, data_dir: Path):
    """Download a single media URL directly into media/ and update media/metadata/."""
    pending = False
    for event, data in media.iter_download_url(url, data_dir):
        if event == 'pending':
            assert isinstance(data, str)
            _print_pending(data)
            pending = True
        else:
            assert isinstance(data, MediaResult)
            _print_result(data, overwrite=pending)
            pending = False
    io.build_media_index(data_dir)

def _rebuild_posts_index(data_dir: Path):
    """Rebuild posts.json from scratch by reading all individual post + interact files."""
    posts_dir = data_dir / 'posts'
    if not posts_dir.exists():
        print("  no posts directory found")
        return
    media_index = io.load_media_index(data_dir)
    # URL → MediaRef mapping for reconstructing old-format post files (which store media_urls not media)
    url_to_ref = {
        e.url: MediaRef(url=e.url, media_id=mid, filename=e.filename, audio_title=e.title)
        for mid, e in media_index.items()
    }
    index = {}
    count = 0
    for post_file in posts_dir.glob('*.json'):
        if post_file.stem.endswith('-interact'):
            continue
        post = io.load_post(post_file)
        if not post:
            continue
        interact = io.load_interact(posts_dir / f"{post.post_id}-interact.json")
        parsed = scraper.parse_title(post.title_raw)
        # post.media is populated in new-format files; reconstruct from url_to_ref for old-format files
        post_media = post.media or [url_to_ref[u] for u in post.media_urls if u in url_to_ref]
        index[post.post_id] = PostIndexEntry(
            post_id=        post.post_id,
            url=            post.url,
            subreddit=      post.subreddit,
            author=         post.author,
            date_uploaded=  post.date_uploaded,
            title_raw=      post.title_raw,
            flair=          post.flair,
            media=          post_media,
            title=          parsed.title,
            category=       parsed.category,
            tags=           parsed.tags,
            date_scraped=   interact.date_scraped,
            date_added=     interact.date_added,
            upvotes=        interact.upvotes,
            comments_count= _count_comments(interact.comments),
            source=         post.source,
        )
        count += 1
    io.save_posts_index(index, data_dir)
    print(f"  indexed {count} posts -> posts.json")

def _resolve_sort(args: argparse.Namespace) -> tuple[str, str | None]:
    if args.new:
        return 'new', None
    if args.hot:
        return 'hot', None
    if args.rising:
        return 'rising', None
    return 'top', args.top or 'month'

def _trunc(s: str, n: int) -> str:
    return s if len(s) <= n else s[:n - 1] + '…'

def _print_status(msg: str, color: str = _DIM):
    print(f"  {color}{msg}{_RESET}")

def _print_header(post: Post, idx: int, total: int):
    n = len(post.media_urls)
    parts = [
        f"[{idx}/{total}]",
        post.date_uploaded[:10],
        f"{post.upvotes:,}♥",
        f"{n} audio {'link' if n == 1 else 'links'}",
    ]
    prefix = _SEP.join(parts) + _SEP + '"'
    term_w = shutil.get_terminal_size((120, 24)).columns
    max_title = min(140, term_w - len(prefix) - 1)
    print(prefix + _trunc(post.title_raw, max(10, max_title)) + '"')

def _print_pending(filename: str):
    sys.stdout.write(f"  {_BLUE}{_trunc(filename, 60)}  (downloading...){_RESET}")
    sys.stdout.flush()

def _print_result(r: MediaResult, overwrite: bool):
    name = _trunc(r.filename or '(unknown)', 60)
    if r.status == 'ok':
        sys.stdout.write(f"\r  {_GREEN}{name}  (done in {r.elapsed:.1f}s){_RESET}\033[K\n")
    elif r.status == 'exists':
        line = f"  {_DIM}{name}  (already exists){_RESET}"
        sys.stdout.write(f"\r{line}\033[K\n" if overwrite else f"{line}\n")
    else:
        err = _trunc(r.error or 'unknown error', 80)
        line = f"  {_RED}FAILED ({r.elapsed:.1f}s): {err}{_RESET}"
        sys.stdout.write(f"\r{line}\033[K\n" if overwrite else f"{line}\n")
    sys.stdout.flush()

def _update_interactions(post: Post, data_dir: Path, stats: dict, jar: MozillaCookieJar | None, skip_comments: bool, index: dict[str, PostIndexEntry]):
    if post.source != "reddit.com":
        _print_status("archived post — skipping interaction update")
        return

    existing = io.load_interact(data_dir / 'posts' / f"{post.post_id}-interact.json")
    old_upvotes = existing.upvotes
    old_comment_count = len(existing.comments)

    comments = None
    if not skip_comments:
        try:
            comments = scraper.fetch_comments(post.post_id, post.subreddit, jar)
            time.sleep(1)
        except Exception as e:
            print(f"  {_RED}comments failed: {e}{_RESET}")

    new_comment_count = len(comments) if comments is not None else old_comment_count
    upvotes_changed = post.upvotes != old_upvotes
    comments_changed = comments is not None and new_comment_count != old_comment_count

    if not upvotes_changed and not comments_changed:
        _print_status("no new interaction data")
        return

    changes = []
    if upvotes_changed:
        changes.append(f"{old_upvotes:,}♥ → {post.upvotes:,}♥")
    if comments_changed:
        diff = new_comment_count - old_comment_count
        changes.append(f"{abs(diff)} {'new' if diff > 0 else 'fewer'} comment{'s' if abs(diff) != 1 else ''}")

    _print_status(' · '.join(changes), _GREEN)
    io.save_interact(post, data_dir, comments=comments)
    stats['posts_updated'] += 1

    if post.post_id in index:
        index[post.post_id].upvotes = post.upvotes
        index[post.post_id].comments_count = _count_comments(comments) if comments is not None else new_comment_count

def _fetch_comments(post: Post, jar: MozillaCookieJar | None, skip_comments: bool, archived: bool = False) -> list[Comment] | None:
    if skip_comments:
        return None
    try:
        if archived:
            comments = scraper.fetch_archived_comments(post.post_id, jar)
        else:
            comments = scraper.fetch_comments(post.post_id, post.subreddit, jar)
            time.sleep(1)
        n = len(comments)
        print(f"  scraped {n} comment{'s' if n != 1 else ''}")
        return comments
    except Exception as e:
        print(f"  {_RED}comments failed: {e}{_RESET}")
        return None

def _process_post(post: Post, data_dir: Path, stats: dict, now: str, index: dict[str, PostIndexEntry], comments: list[Comment] | None) -> Literal['ok', 'failed']:
    all_ok = True
    pending = False

    for event, data in media.iter_download_post_media(post, data_dir):
        if event == 'pending':
            assert isinstance(data, str)
            _print_pending(data)
            pending = True
        else:
            assert isinstance(data, MediaResult)
            _print_result(data, overwrite=pending)
            pending = False
            if data.status == 'ok':
                stats['media_ok'] += 1
            elif data.status == 'exists':
                stats['media_exists'] += 1
            else:
                stats['media_failed'] += 1
                all_ok = False

    if comments:
        media.inject_comment_media_srcs(comments, post.media)
    io.save_post(post, data_dir)
    io.save_interact(post, data_dir, comments=comments)

    parsed = scraper.parse_title(post.title_raw)
    index[post.post_id] = PostIndexEntry(
        post_id=        post.post_id,
        url=            post.url,
        subreddit=      post.subreddit,
        author=         post.author,
        date_uploaded=  post.date_uploaded,
        title_raw=      post.title_raw,
        flair=          post.flair,
        media=          post.media,
        title=          parsed.title,
        category=       parsed.category,
        tags=           parsed.tags,
        date_scraped=   now,
        date_added=     now,
        upvotes=        post.upvotes,
        comments_count= _count_comments(comments) if comments is not None else _count_comments(io.load_interact(data_dir / 'posts' / f"{post.post_id}-interact.json").comments),
        source=         post.source,
    )

    return 'ok' if all_ok else 'failed'

def _print_report(fetched: int, stats: dict, elapsed: float):
    mins, secs = divmod(int(elapsed), 60)
    time_str = f"{mins}m {secs}s" if mins else f"{secs}s"
    print()
    print("=" * 48)
    print(f"  Posts fetched:      {fetched}")
    print(f"  Posts downloaded:   {stats['posts_new']}")
    print(f"  Posts updated:      {stats['posts_updated']}")
    print(f"  Posts no audio:     {stats['no_audio']}")
    print(f"  Posts skipped:      {stats['posts_skipped']}")
    print(f"  Media downloaded:   {stats['media_ok']}")
    print(f"  Media pre-existed:  {stats['media_exists']}")
    print(f"  Media failed:       {stats['media_failed']}")
    print(f"  Total time:         {time_str}")
    print("=" * 48)

# ====================================================================================================
# Handle
# ====================================================================================================

def _scrapePosts(posts, data_dir, jar, only_list=False, min_sleep=0.05, archived: bool = False):
    downloads = io.load_downloads(data_dir / "logs")
    index = io.load_posts_index(data_dir)
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    stats = {'posts_new': 0, 'posts_updated': 0, 'posts_skipped': 0, 'no_audio': 0, 'media_ok': 0, 'media_exists': 0, 'media_failed': 0}

    for i, post in enumerate(posts, 1):
        _print_header(post, i, len(posts))

        if only_list:
            _print_status("only listing")
            time.sleep(min_sleep)
            continue

        if post.post_id in downloads and not args.redo_scraped:
            if args.update:
                _print_status("updating interactions", _BLUE)
                _update_interactions(post, data_dir, stats, jar, args.skip_comments, index)
            else:
                _print_status("already scraped, not redoing")
                stats['posts_skipped'] += 1
            print()
            time.sleep(min_sleep)
            continue

        comments = _fetch_comments(post, jar, args.skip_comments, archived)
        if comments:
            extra = [u for u in scraper.extract_comment_media_urls(comments) if u not in post.media_urls]
            if extra:
                _print_status(f"{len(extra)} extra audio link{'s' if len(extra) != 1 else ''} found in comments", _BLUE)
                post.media_urls.extend(extra)

        if not post.media_urls:
            _print_status("skipping (no audio links)")
            stats['no_audio'] += 1
            print()
            time.sleep(min_sleep)
            continue

        if post.post_id in downloads:
            _print_status("already exists, replacing")

        status = _process_post(post, data_dir, stats, now, index, comments)
        downloads[post.post_id] = DownloadEntry(url=post.url, date_downloaded=now, media_status=status)
        stats['posts_new'] += 1
        print()

    return downloads, index, stats

# ====================================================================================================
# Main
# ====================================================================================================

def main(cfg: config.Config, args: argparse.Namespace):
    if args.parse_data:
        print("rebuilding posts index...")
        _rebuild_posts_index(Path(cfg.data_dir))
        return

    if args.download_audio:
        _download_audio(args.download_audio, Path(cfg.data_dir))
        return

    if args.list:
        print("(--list not yet implemented)")
        return

    if args.retry_failed:
        print("(--retry-failed not yet implemented)")
        return

    jar = cookies.get_jar(args)
    data_dir = Path(cfg.data_dir)

    # fetch posts
    if args.post or args.bookmarks_from_browser:
        if args.post:
            post_ids = [args.post]
        elif args.bookmarks_from_browser:
            post_ids = [] # placeholder
        print("fetching post...")
        post_fetcher = scraper.fetch_archived_post if args.archived else scraper.fetch_post
        try:
            posts = [ post_fetcher(id_or_url, jar) for id_or_url in post_ids ]
        except Exception as e:
            print(f"error: {e}")
            return
    elif args.subreddit:
        sort, timeframe = _resolve_sort(args)
        sort_label = f"{sort}/{timeframe}" if timeframe else sort
        sub = scraper.normalise_subreddit(args.subreddit)
        print(f"fetching r/{sub} ({sort_label})...")
        posts = scraper.fetch_listing(sub, sort, jar, limit=args.limit, timeframe=timeframe)
        print(f"  {len(posts)} posts found\n")
    else:
        print("error: provide a subreddit name/URL or use --post / --list")
        return

    # filter
    if args.exclude_term:
        posts = [ p for p in posts if args.exclude_term.lower() not in p.title_raw.lower() ]

    # handle
    t_start = time.time()
    downloads, index, stats = _scrapePosts(posts, data_dir, jar, only_list=args.only_list, archived=args.archived)

    io.save_downloads(downloads, data_dir / "logs")
    io.save_posts_index(index, data_dir)
    io.build_media_index(data_dir)
    _print_report(len(posts), stats, time.time() - t_start)


# ====================================================================================================
# CLI
# ====================================================================================================

WELCOME_MSG = """

******************************************************
*                                                    *
*  Welcome to Audio Subreddit Archiver (Downloader)  *
*                                                    *
******************************************************

quick start:
    -m cmd.downloader --top all -em "M4F" <subreddit_name>
    -m cmd.downloader --post <post_id>
    -m cmd.downloader --download-audio <audiogasm_url>

*************************************************************

"""

if __name__ == "__main__":
    parser = argparse.ArgumentParser(WELCOME_MSG)
    parser.add_argument("subreddit", nargs='?', help="subreddit name or URL")

    parser.add_argument("--top", nargs='?', const='month', default=None,
                        metavar="TIMEFRAME", help="sort by top (all/year/month/week/day/hour), default: month")
    parser.add_argument("--new",    action="store_true", help="sort by new")
    parser.add_argument("--hot",    action="store_true", help="sort by hot")
    parser.add_argument("--rising", action="store_true", help="sort by rising")
    parser.add_argument("--limit",  type=int, default=100, metavar="N",
                        help="max posts to fetch (default 100, max 100)")

    parser.add_argument("--post",          metavar="ID_OR_URL", help="download a single post")
    parser.add_argument("--bookmarks-from-browser", type=str, help="")
    parser.add_argument("--browser-profile", default="Default", help="With bookmarks")
    parser.add_argument("--browser-folder", default="", help="With bookmarks")
    parser.add_argument("--limit-domains", default="", help="With bookmarks: limit domains of bookmarks")

    parser.add_argument("--download-audio", metavar="URL", dest="download_audio",
                        help="download a single audio URL directly into media/ (no Reddit post needed)")
    parser.add_argument("--list",         action="store_true",  help="list already-downloaded posts")
    parser.add_argument("--only-list",    action="store_true",  help="Only list fetched posts")
    parser.add_argument("--retry-failed", action="store_true",  dest="retry_failed",
                        help="retry posts with failed media downloads")
    parser.add_argument("--skip-comments", action="store_true", dest="skip_comments",
                        help="skip comment scraping")
    parser.add_argument("--exclude-term", "-em", help="exclude posts by title")
    parser.add_argument("--update", action="store_true",
                        help="re-fetch interactions (upvotes, comments) for already-scraped posts")
    parser.add_argument("--redo-scraped", action="store_true", dest="redo_scraped",
                        help="re-download already-scraped posts from scratch")
    parser.add_argument("--parse-data", action="store_true", dest="parse_data",
                        help="rebuild posts.json index from all individual post files")
    parser.add_argument("--archived", action="store_true",
                        help="fetch post and comments from Pullpush archive instead of live Reddit (use with --post or --from-bookmarks)")

    cookies_group = parser.add_mutually_exclusive_group()
    cookies_group.add_argument("--cookies-from-browser", default="firefox", metavar="BROWSER",
                                help="load cookies from browser")
    cookies_group.add_argument("--cookies", metavar="FILE",
                                help="path to a Mozilla-format cookies.txt file")

    args = parser.parse_args()
    cfg = config.getConfig(create=True)
    main(cfg, args)
