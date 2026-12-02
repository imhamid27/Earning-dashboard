"""
Fetch company-specific news via Google News RSS and store in company_news table.

For each active company, fetches the Google News RSS feed for the company name
+ "earnings results" and upserts up to 10 articles. Skips companies already
refreshed within --fresh-hours hours (default 20).

No API key required. Uses direct PostgREST HTTP (no supabase SDK).

Usage:
    py scripts/fetch_company_news.py                   # all active companies
    py scripts/fetch_company_news.py --ticker RELIANCE.NS
    py scripts/fetch_company_news.py --limit 100       # cap count
    py scripts/fetch_company_news.py --fresh-hours 0   # force refresh all
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
import traceback
from datetime import date, datetime, timezone, timedelta
from urllib.parse import quote as urlquote

try:
    from dotenv import load_dotenv
    load_dotenv()
except Exception:
    pass

import feedparser
import requests as _req

SUPABASE_URL = (os.environ.get("NEXT_PUBLIC_SUPABASE_URL") or "").rstrip("/")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or os.environ.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
    or ""
)

GNEWS_RSS = "https://news.google.com/rss/search"

# Only store articles from these credible financial news outlets.
# Matched case-insensitively as a substring of source_name.
_ALLOWED_SOURCES = {
    # Indian financial press
    "economic times", "et markets", "et now",
    "mint", "livemint",
    "business standard",
    "financial express",
    "moneycontrol",
    "cnbc-tv18", "cnbctv18", "cnbc tv18",
    "ndtv profit", "ndtv",
    "hindu businessline", "business line", "businessline",
    "the hindu",
    "outlook business", "outlook money",
    "india today business",
    "zee business",
    "firstpost",
    "the core", "thecore",
    "news18",
    "inc42",
    "entrackr",
    "vccircle",
    # Wire services / international
    "reuters",
    "bloomberg",
    "associated press", "ap news",
    "afp",
    "press trust of india", "pti",
    "ians",
    # Exchanges / regulators (for official announcements)
    "bse", "nse",
    "sebi",
}


# ---------------------------------------------------------------------------
# Supabase PostgREST helpers
# ---------------------------------------------------------------------------

def _sb_headers() -> dict:
    return {
        "apikey": SUPABASE_KEY,
        "Authorization": f"Bearer {SUPABASE_KEY}",
        "Content-Type": "application/json",
    }


def sb_select(table: str, select: str, filters: dict) -> list[dict]:
    params = {"select": select}
    for k, v in filters.items():
        params[k] = f"eq.{v}"
    r = _req.get(
        f"{SUPABASE_URL}/rest/v1/{table}",
        headers=_sb_headers(),
        params=params,
        timeout=30,
    )
    r.raise_for_status()
    return r.json()


def sb_upsert(table: str, records: list[dict], on_conflict: str) -> None:
    r = _req.post(
        f"{SUPABASE_URL}/rest/v1/{table}",
        headers={**_sb_headers(), "Prefer": "resolution=merge-duplicates,return=minimal"},
        params={"on_conflict": on_conflict},
        json=records,
        timeout=30,
    )
    r.raise_for_status()


def latest_news_date(ticker: str) -> str | None:
    r = _req.get(
        f"{SUPABASE_URL}/rest/v1/company_news",
        headers=_sb_headers(),
        params={
            "select": "fetched_at",
            "ticker": f"eq.{ticker}",
            "order": "fetched_at.desc",
            "limit": "1",
        },
        timeout=15,
    )
    r.raise_for_status()
    rows = r.json()
    return rows[0]["fetched_at"] if rows else None


# ---------------------------------------------------------------------------
# Name normalisation
# ---------------------------------------------------------------------------

_STRIP = re.compile(
    r"\s+(Limited|Ltd\.?|Inc\.?|Corp\.?|Corporation|PLC|LLP"
    r"|Industries|Company|Industrial|Infrastructure|Enterprises?|Services?)\b.*$",
    re.IGNORECASE,
)


def short_name(raw: str) -> str:
    s = _STRIP.sub("", raw.strip()).strip()
    if len(s) < 4:
        s = raw.strip()
    return s


# ---------------------------------------------------------------------------
# Google News RSS
# ---------------------------------------------------------------------------

def fetch_news(company_name: str) -> list:
    name = short_name(company_name)
    q = f"{name} earnings results quarterly"
    url = f"{GNEWS_RSS}?q={urlquote(q)}&hl=en-IN&gl=IN&ceid=IN:en"
    try:
        feed = feedparser.parse(url)
        return feed.entries[:10]
    except Exception as e:
        print(f"    [warn] RSS fetch error: {e}", file=sys.stderr)
        return []


def _strip_source_suffix(title: str) -> str:
    """Google News titles often end with ' - Source Name'. Strip the suffix."""
    idx = title.rfind(" - ")
    if idx > 20:
        return title[:idx].strip()
    return title


def _entry_source(entry) -> str:
    src = getattr(entry, "source", None)
    if src:
        t = getattr(src, "title", "") or ""
        if t:
            return t
    # Fall back: last " - " segment of raw title
    raw = getattr(entry, "title", "") or ""
    idx = raw.rfind(" - ")
    if idx > 0:
        return raw[idx + 3:].strip()
    return ""


def _entry_date(entry) -> str | None:
    pt = getattr(entry, "published_parsed", None)
    if pt:
        try:
            return datetime(*pt[:3]).strftime("%Y-%m-%d")
        except Exception:
            pass
    return None


def _entry_snippet(entry) -> str | None:
    raw = getattr(entry, "summary", None) or ""
    plain = re.sub(r"<[^>]+>", " ", raw).strip()
    plain = re.sub(r"\s+", " ", plain)
    return plain[:1000] or None


def _is_allowed(source: str) -> bool:
    s = source.lower().strip()
    return any(a in s for a in _ALLOWED_SOURCES)


def upsert_news(ticker: str, entries: list) -> int:
    if not entries:
        return 0
    today = date.today().isoformat()
    records = []
    for e in entries:
        url = getattr(e, "link", "") or ""
        if not url:
            continue
        title = _strip_source_suffix((getattr(e, "title", "") or "").strip())
        if not title:
            continue
        source = _entry_source(e)
        if not _is_allowed(source):
            continue
        records.append({
            "ticker":        ticker,
            "title":         title[:500],
            "url":           url[:1000],
            "source_name":   source[:200] or None,
            "published_at":  _entry_date(e),
            "snippet":       _entry_snippet(e),
            "thumbnail_url": None,
            "fetched_at":    today,
        })
    if not records:
        return 0
    sb_upsert("company_news", records, "ticker,url")
    return len(records)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ticker", help="Single ticker to process")
    ap.add_argument("--limit", type=int, default=0, help="Cap number of companies")
    ap.add_argument("--fresh-hours", type=float, default=20,
                    help="Skip companies with news fetched within this many hours")
    ap.add_argument("--delay", type=float, default=0.5,
                    help="Seconds between RSS requests")
    args = ap.parse_args()

    if not SUPABASE_URL or not SUPABASE_KEY:
        print("Missing SUPABASE env vars", file=sys.stderr)
        sys.exit(1)

    filters: dict = {"is_active": "true"}
    if args.ticker:
        filters["ticker"] = args.ticker.upper()

    companies = sb_select("companies", "ticker,company_name", filters)
    if args.limit:
        companies = companies[:args.limit]

    fresh_cutoff: str | None = None
    if args.fresh_hours > 0:
        fresh_cutoff = (
            datetime.now(timezone.utc) - timedelta(hours=args.fresh_hours)
        ).strftime("%Y-%m-%d")

    print(f"Processing {len(companies)} companies (fresh_hours={args.fresh_hours})…")
    ok = skipped = err = 0

    for co in companies:
        ticker = co["ticker"]
        name   = co["company_name"]

        if fresh_cutoff:
            last = latest_news_date(ticker)
            if last and last >= fresh_cutoff:
                skipped += 1
                continue

        try:
            entries = fetch_news(name)
            n = upsert_news(ticker, entries)
            print(f"  {ticker:22s}  {n:2d} articles")
            ok += 1
        except Exception:
            print(f"  {ticker} ERROR:")
            traceback.print_exc()
            err += 1

        time.sleep(args.delay)

    print(f"\nDone. ok={ok} skipped={skipped} err={err}")


if __name__ == "__main__":
    main()
