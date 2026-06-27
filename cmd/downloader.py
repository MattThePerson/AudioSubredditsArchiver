import argparse
import shutil
import sys
import time
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar
from pathlib import Path

from lib import config, cookies, io, media, scraper
from lib.models import DownloadEntry, Post, PostIndexEntry

_RESET = '\033[0m'
_BLUE  = '\033[94m'
_GREEN = '\033[92m'
_RED   = '\033[91m'
_DIM   = '\033[2m'
_SEP   = ' · '

# ====================================================================================================
# Helpers
# ====================================================================================================

def _rebuild_posts_index(data_dir: Path):
    """Rebuild posts.json from scratch by reading all individual post + interact files."""
    posts_dir = data_dir / 'posts'
    if not posts_dir.exists():
        print("  no posts directory found")
        return
    index = {}
    count = 0
    for post_file in posts_dir.glob('*.json'):
        if post_file.stem.endswith('-interact'):
            continue
        raw = io.read_json(post_file)
        if not raw or 'title_raw' not in raw:
            continue
        post_id = raw.get('post_id', post_file.stem)
        interact = io.read_json(posts_dir / f"{post_id}-interact.json")
        if not isinstance(interact, dict):
            interact = {}
        parsed = scraper.parse_title(raw['title_raw'])
        index[post_id] = PostIndexEntry(
            post_id=      post_id,
            url=          raw.get('url', ''),
            subreddit=    raw.get('subreddit', ''),
            author=       raw.get('author', ''),
            date_uploaded=raw.get('date_uploaded', ''),
            title_raw=    raw.get('title_raw', ''),
            flair=        raw.get('flair', ''),
            media_urls=   raw.get('media_urls', []),
            title=        parsed.title,
            category=     parsed.category,
            tags=         parsed.tags,
            date_scraped= interact.get('date_scraped', ''),
            date_added=   interact.get('date_added', ''),
            upvotes=      interact.get('upvotes', 0),
        )
        count += 1
    io.save_posts_index(index, data_dir)
    print(f"  indexed {count} posts -> posts.json")

def _resolve_sort(args: argparse.Namespace) -> tuple[str, str | None]:
    if args.new:    return 'new', None
    if args.hot:    return 'hot', None
    if args.rising: return 'rising', None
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

def _print_result(r, overwrite: bool):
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
    existing = io.read_json(data_dir / 'posts' / f"{post.post_id}-interact.json")
    old_upvotes = existing.get('upvotes', 0)
    old_comment_count = len(existing.get('comments', []))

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

def _process_post(post: Post, data_dir: Path, stats: dict, jar: MozillaCookieJar | None, skip_comments: bool, now: str, index: dict[str, PostIndexEntry]) -> str:
    """Download media and fetch comments for one post. Returns media_status."""
    all_ok = True
    pending = False

    for event, data in media.iter_download_post_media(post, data_dir):
        if event == 'pending':
            _print_pending(data)
            pending = True
        else:
            _print_result(data, overwrite=pending)
            pending = False
            if data.status == 'ok':       stats['media_ok'] += 1
            elif data.status == 'exists': stats['media_exists'] += 1
            else:
                stats['media_failed'] += 1
                all_ok = False

    comments = None
    if not skip_comments:
        try:
            comments = scraper.fetch_comments(post.post_id, post.subreddit, jar)
            n = len(comments)
            print(f"  scraped {n} comment{'s' if n != 1 else ''}")
            time.sleep(1)
        except Exception as e:
            print(f"  {_RED}comments failed: {e}{_RESET}")

    io.save_post(post, data_dir)
    io.save_interact(post, data_dir, comments=comments)

    parsed = scraper.parse_title(post.title_raw)
    index[post.post_id] = PostIndexEntry(
        post_id=      post.post_id,
        url=          post.url,
        subreddit=    post.subreddit,
        author=       post.author,
        date_uploaded=post.date_uploaded,
        title_raw=    post.title_raw,
        flair=        post.flair,
        media_urls=   post.media_urls,
        title=        parsed.title,
        category=     parsed.category,
        tags=         parsed.tags,
        date_scraped= now,
        date_added=   now,
        upvotes=      post.upvotes,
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
# Main
# ====================================================================================================

def main(cfg: config.Config, args: argparse.Namespace):
    if args.parse_data:
        print("rebuilding posts index...")
        _rebuild_posts_index(Path(cfg.data_dir))
        return

    if args.list:
        print("(--list not yet implemented)")
        return

    if args.post:
        print("(--post not yet implemented)")
        return

    if args.retry_failed:
        print("(--retry-failed not yet implemented)")
        return

    if not args.subreddit:
        print("error: provide a subreddit name/URL or use --post / --list")
        return

    sort, timeframe = _resolve_sort(args)
    sort_label = f"{sort}/{timeframe}" if timeframe else sort
    sub = scraper.normalise_subreddit(args.subreddit)
    data_dir = Path(cfg.data_dir)

    print(f"fetching r/{sub} ({sort_label})...")
    jar = cookies.get_jar(args)
    posts = scraper.fetch_listing(sub, sort, jar, limit=args.limit, timeframe=timeframe)
    print(f"  {len(posts)} posts found\n")

    downloads = io.load_downloads(data_dir)
    index = io.load_posts_index(data_dir)
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    stats = {'posts_new': 0, 'posts_updated': 0, 'posts_skipped': 0, 'no_audio': 0, 'media_ok': 0, 'media_exists': 0, 'media_failed': 0}
    t_start = time.time()
    min_sleep = 0.1

    for i, post in enumerate(posts, 1):
        _print_header(post, i, len(posts))

        if not post.media_urls:
            _print_status("skipping (no audio links)")
            stats['no_audio'] += 1
            print()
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

        if post.post_id in downloads:
            _print_status("already exists, replacing")

        status = _process_post(post, data_dir, stats, jar, skip_comments=args.skip_comments, now=now, index=index)
        downloads[post.post_id] = DownloadEntry(url=post.url, date_downloaded=now, media_status=status)
        stats['posts_new'] += 1
        print()

    io.save_downloads(downloads, data_dir)
    io.save_posts_index(index, data_dir)
    _print_report(len(posts), stats, time.time() - t_start)

# ====================================================================================================
# CLI
# ====================================================================================================

WELCOME_MSG = """
****************************************************
* Welcome to Audio Subreddit Archiver (Downloader) *
****************************************************
"""

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=WELCOME_MSG)
    parser.add_argument("subreddit", nargs='?', help="subreddit name or URL")

    parser.add_argument("--top", nargs='?', const='month', default=None,
                        metavar="TIMEFRAME", help="sort by top (all/year/month/week/day/hour), default: month")
    parser.add_argument("--new",    action="store_true", help="sort by new")
    parser.add_argument("--hot",    action="store_true", help="sort by hot")
    parser.add_argument("--rising", action="store_true", help="sort by rising")
    parser.add_argument("--limit",  type=int, default=100, metavar="N",
                        help="max posts to fetch (default 100, max 100)")

    parser.add_argument("--post",         metavar="ID_OR_URL", help="download a single post")
    parser.add_argument("--list",         action="store_true",  help="list already-downloaded posts")
    parser.add_argument("--retry-failed", action="store_true",  dest="retry_failed",
                        help="retry posts with failed media downloads")
    parser.add_argument("--skip-comments", action="store_true", dest="skip_comments",
                        help="skip comment scraping")
    parser.add_argument("--update", action="store_true",
                        help="re-fetch interactions (upvotes, comments) for already-scraped posts")
    parser.add_argument("--redo-scraped", action="store_true", dest="redo_scraped",
                        help="re-download already-scraped posts from scratch")
    parser.add_argument("--parse-data", action="store_true", dest="parse_data",
                        help="rebuild posts.json index from all individual post files")

    cookies_group = parser.add_mutually_exclusive_group()
    cookies_group.add_argument("--cookies-from-browser", metavar="BROWSER",
                                help="load cookies from browser")
    cookies_group.add_argument("--cookies", metavar="FILE",
                                help="path to a Mozilla-format cookies.txt file")

    args = parser.parse_args()
    cfg = config.getConfig(create=True)
    main(cfg, args)
