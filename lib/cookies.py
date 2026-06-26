import argparse
from http.cookiejar import MozillaCookieJar

import rookiepy

_BROWSERS = {
    'chrome':   rookiepy.chrome,
    'firefox':  rookiepy.firefox,
    'brave':    rookiepy.brave,
    'edge':     rookiepy.edge,
    'chromium': rookiepy.chromium,
    'opera':    rookiepy.opera,
    'vivaldi':  rookiepy.vivaldi,
}

def fetch_from_browser(browser: str) -> MozillaCookieJar:
    fn = _BROWSERS.get(browser.lower())
    if fn is None:
        raise ValueError(f"unsupported browser '{browser}'. supported: {list(_BROWSERS)}")
    raw = fn(domains=['reddit.com'])
    jar = MozillaCookieJar()
    for c in raw:
        jar.set_cookie(rookiepy.create_cookie(
            c['domain'], c['path'], c['secure'], c['expires'],
            c['name'], c['value'], c['http_only'],
        ))
    return jar

def load_from_file(path: str) -> MozillaCookieJar:
    jar = MozillaCookieJar(path)
    jar.load()
    return jar

def get_jar(args: argparse.Namespace) -> MozillaCookieJar|None:
    if getattr(args, 'cookies_from_browser', None):
        return fetch_from_browser(args.cookies_from_browser)
    if getattr(args, 'cookies', None):
        return load_from_file(args.cookies)
    return None
