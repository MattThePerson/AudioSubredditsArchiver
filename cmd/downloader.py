import argparse
import time
from datetime import datetime, timezone
from http.cookiejar import MozillaCookieJar
from pathlib import Path

from lib import config, cookies, io, media, scraper
from lib.models import DownloadEntry, Post

# ====================================================================================================
# Helpers
# ====================================================================================================

def _resolve_sort(args: argparse.Namespace) -> tuple[str, str | None]:
    if args.new:    return 'new', None
    if args.hot:    return 'hot', None
    if args.rising: return 'rising', None
    return 'top', args.top or 'month'

def _process_post(post: Post, data_dir: Path, stats: dict, jar: MozillaCookieJar | None, skip_comments: bool) -> str:
    """Download media and fetch comments for one post. Returns media_status."""
    n = len(post.media_urls)
    print(f"[{post.upvotes:>6} ^] [{n} url{'s' if n != 1 else ' '}] {post.title_raw[:65]}")

    results = media.download_post_media(post, data_dir)
    all_ok = True

    for r in results:
        if r.status == 'ok':
            print(f"  + {r.filename[:70]}  ({r.elapsed:.1f}s)")
            stats['media_ok'] += 1
        elif r.status == 'exists':
            print(f"  = {r.filename[:70]}  (exists)")
            stats['media_exists'] += 1
        else:
            print(f"  ! FAILED ({r.elapsed:.1f}s): {r.error}")
            stats['media_failed'] += 1
            all_ok = False

    comments = None
    if not skip_comments:
        try:
            comments = scraper.fetch_comments(post.post_id, post.subreddit, jar)
            print(f"  # {len(comments)} comment{'s' if len(comments) != 1 else ''}")
            time.sleep(1)  # pace Reddit requests
        except Exception as e:
            print(f"  ! comments failed: {e}")

    io.save_post(post, data_dir)
    io.save_interact(post, data_dir, comments=comments)
    return 'ok' if all_ok else 'failed'

def _print_report(fetched: int, stats: dict, elapsed: float):
    mins, secs = divmod(int(elapsed), 60)
    time_str = f"{mins}m {secs}s" if mins else f"{secs}s"
    print()
    print("=" * 48)
    print(f"  Posts fetched:      {fetched}")
    print(f"  Posts new:          {stats['posts_new']}")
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
    print(f"  {len(posts)} audio posts found\n")

    downloads = io.load_downloads(data_dir)
    now = datetime.now(tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S')
    stats = {'posts_new': 0, 'posts_skipped': 0, 'media_ok': 0, 'media_exists': 0, 'media_failed': 0}
    t_start = time.time()

    for post in posts:
        if post.post_id in downloads:
            stats['posts_skipped'] += 1
            continue

        status = _process_post(post, data_dir, stats, jar, skip_comments=args.skip_comments)
        downloads[post.post_id] = DownloadEntry(url=post.url, date_downloaded=now, media_status=status)
        stats['posts_new'] += 1
        print()

    io.save_downloads(downloads, data_dir)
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

    cookies_group = parser.add_mutually_exclusive_group()
    cookies_group.add_argument("--cookies-from-browser", metavar="BROWSER",
                                help="load cookies from browser")
    cookies_group.add_argument("--cookies", metavar="FILE",
                                help="path to a Mozilla-format cookies.txt file")

    args = parser.parse_args()
    cfg = config.getConfig(create=True)
    main(cfg, args)
