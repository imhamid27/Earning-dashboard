"""
Fetch company-specific news via SerpAPI Google News and store in
company_news table.

For each active company, runs one Google News search targeting the
company name + "earnings results" and upserts up to 10 articles.
Skips companies already refreshed within --fresh-hours hours (default 20)
to avoid burning API credits on repeat runs.

Requires SERPAPI_KEY env var.
Uses direct PostgREST HTTP (no supabase SDK — avoids pydantic_core).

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

try:
    from dotenv import load_dotenv
    load_dotenv()
except Exception:
    pass

import requests as _req

SUPABASE_URL = (os.environ.get("NEXT_PUBLIC_SUPABASE_URL") or "").rstrip("/")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or os.environ.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
    or ""
)
SERPAPI_KEY = os.environ.get("SERPAPI_KEY", "")

SERPAPI_ENDPOINT = "https://serpapi.com/search"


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
    """Return ISO date of the most recently fetched article for ticker, or None."""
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
# SerpAPI
# ---------------------------------------------------------------------------

def fetch_news(company_name: str) -> list[dict]:
    name = short_name(company_name)
    q = f"{name} earnings results quarterly"
    try:
        r = _req.get(
            SERPAPI_ENDPOINT,
            params={
                "engine": "google_news",
                "q": q,
                "gl": "in",
                "hl": "en",
                "num": "10",
                "api_key": SERPAPI_KEY,
            },
            timeout=20,
        )
        r.raise_for_status()
        return r.json().get("news_results") or []
    except Exception as e:
        print(f"    [warn] SerpAPI error: {e}", file=sys.stderr)
        return []


def parse_date(raw: str | None) -> str | None:
    """Convert SerpAPI date strings to YYYY-MM-DD. Returns None on failure."""
    if not raw:
        return None
    raw = raw.strip()
    # Already ISO
    if re.match(r"\d{4}-\d{2}-\d{2}", raw):
        return raw[:10]
    # "2 days ago", "3 hours ago", etc.
    m = re.match(r"(\d+)\s+(hour|day|week|month)s?\s+ago", raw, re.I)
    if m:
        n, unit = int(m[1]), m[2].lower()
        delta = {
            "hour": timedelta(hours=n),
            "day": timedelta(days=n),
            "week": timedelta(weeks=n),
            "month": timedelta(days=n * 30),
        }.get(unit, timedelta(days=0))
        return (datetime.now(timezone.utc) - delta).strftime("%Y-%m-%d")
    # Try common formats
    for fmt in ("%b %d, %Y", "%B %d, %Y", "%d %b %Y", "%d %B %Y"):
        try:
            return datetime.strptime(raw[:20].strip(), fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return None


def upsert_news(ticker: str, articles: list[dict]) -> int:
    if not articles:
        return 0
    today = date.today().isoformat()
    records = []
    for a in articles:
        url = a.get("link") or a.get("url") or ""
        if not url:
            continue
        title = (a.get("title") or "").strip()
        if not title:
            continue
        source = ""
        src = a.get("source")
        if isinstance(src, dict):
            source = src.get("name", "")
        elif isinstance(src, str):
            source = src
        records.append({
            "ticker":        ticker,
            "title":         title[:500],
            "url":           url[:1000],
            "source_name":   source[:200] or None,
            "published_at":  parse_date(a.get("date")),
            "snippet":       (a.get("snippet") or "")[:1000] or None,
            "thumbnail_url": (a.get("thumbnail", {}) or {}).get("src", None),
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
    ap.add_argument("--delay", type=float, default=1.2,
                    help="Seconds between API calls")
    args = ap.parse_args()

    if not SERPAPI_KEY:
        print("Missing SERPAPI_KEY", file=sys.stderr)
        sys.exit(1)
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

        # Skip if recently fetched
        if fresh_cutoff:
            last = latest_news_date(ticker)
            if last and last >= fresh_cutoff:
                skipped += 1
                continue

        try:
            articles = fetch_news(name)
            n = upsert_news(ticker, articles)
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
