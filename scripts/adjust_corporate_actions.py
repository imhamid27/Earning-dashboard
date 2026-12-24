"""
Back-adjust stock_price_history for new splits and bonus issues.

Why: eod_price_history.py stores each day's price as fetched, so on the ex-date
of a split/bonus the series jumps (e.g. 1 -> 5 split shows as an 80% crash) and
the market-movers page reports a bogus loser. NSE publishes the ex-dates, so
we multiply every row BEFORE the ex-date by the adjustment factor.

Handles:
  * Face-value split  "From Rs 10/- ... To Rs 5/-"   factor = new / old
  * Bonus A:B                                         factor = B / (A + B)
  (a subject containing both multiplies the two factors)
Ignored (logged only): demergers, rights, buy-backs, dividends - NSE gives no
clean price factor for them.

Idempotent without extra tables: an action is applied only when the data still
shows the jump, i.e. close(first row on/after ex-date) / close(last row before)
is nearer the factor than nearer 1. A re-run, or a series already adjusted by
hand, is left untouched. If no row exists on/after the ex-date yet (EOD job
hasn't loaded it), the action is retried on the next run.

Usage:
    python scripts/adjust_corporate_actions.py                # last 10 days
    python scripts/adjust_corporate_actions.py --days 30
    python scripts/adjust_corporate_actions.py --dry-run
"""

from __future__ import annotations

import argparse
import math
import os
import re
import sys
from datetime import datetime, timedelta, timezone

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

from supabase import create_client

from nse_common import nse_get

SUPABASE_URL = os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")

MAX_FACTOR = 0.8   # ignore adjustments smaller than a 20% price effect (ambiguous vs. normal moves)
PRICE_COLS = ("open", "high", "low", "close", "adj_close")

_NUM = r"([\d]+(?:\.\d+)?)"
_SPLIT_RE = re.compile(r"from\s+(?:rs\.?|re\.?|inr)?\s*" + _NUM + r".*?to\s+(?:rs\.?|re\.?|inr)?\s*" + _NUM, re.I)
_BONUS_RE = re.compile(r"bonus\s+" + _NUM + r"\s*:\s*" + _NUM, re.I)


def factor_from_subject(subject: str) -> float | None:
    """Return the combined price factor for split/bonus text, or None."""
    s = subject or ""
    factor = 1.0
    found = False
    if re.search(r"split|sub-?division", s, re.I):
        m = _SPLIT_RE.search(s)
        if m and float(m.group(1)) > 0:
            factor *= float(m.group(2)) / float(m.group(1))
            found = True
    m = _BONUS_RE.search(s)
    if m and (float(m.group(1)) + float(m.group(2))) > 0:
        factor *= float(m.group(2)) / (float(m.group(1)) + float(m.group(2)))
        found = True
    return factor if found else None


def fetch_actions(days: int) -> list[dict]:
    ist = timezone(timedelta(hours=5, minutes=30))
    today = datetime.now(ist).date()
    frm = today - timedelta(days=days)
    data = nse_get("/api/corporates-corporateActions", {
        "index": "equities",
        "from_date": frm.strftime("%d-%m-%Y"),
        "to_date": today.strftime("%d-%m-%Y"),
    })
    if not isinstance(data, list):
        raise RuntimeError(f"Unexpected corporate actions response: {str(data)[:200]}")
    out = []
    for a in data:
        sym = (a.get("symbol") or "").strip()
        subj = a.get("subject") or a.get("purpose") or ""
        ex = a.get("exDate") or ""
        try:
            ex_date = datetime.strptime(ex.strip(), "%d-%b-%Y").date()
        except ValueError:
            continue
        if ex_date > today:
            continue  # not effective yet
        f = factor_from_subject(subj)
        if sym and f is not None:
            out.append({"symbol": sym, "ex": ex_date.isoformat(), "factor": round(f, 6), "subject": subj})
    # Merge actions sharing symbol + ex-date: a split and a bonus on the same
    # day (e.g. BOSCHLTD) compound; NSE can also repeat the same row per series.
    merged: dict[tuple[str, str], dict] = {}
    seen: set[tuple[str, str, str]] = set()
    for a in out:
        key = (a["symbol"], a["ex"])
        sig = key + (a["subject"].strip().lower(),)
        if sig in seen:
            continue
        seen.add(sig)
        if key in merged:
            merged[key]["factor"] = round(merged[key]["factor"] * a["factor"], 6)
            merged[key]["subject"] += " + " + a["subject"]
        else:
            merged[key] = dict(a)
    return list(merged.values())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=10)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not SUPABASE_URL or not SUPABASE_KEY:
        print("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY", file=sys.stderr)
        return 2
    sb = create_client(SUPABASE_URL, SUPABASE_KEY)

    actions = fetch_actions(args.days)
    print(f"{len(actions)} split/bonus action(s) with ex-date in the last {args.days} days")

    applied = 0
    for a in actions:
        ticker = f"{a['symbol']}.NS"
        f, ex = a["factor"], a["ex"]
        tag = f"{ticker} ex {ex} x{f} ({a['subject'][:60]})"
        if f > MAX_FACTOR or f <= 0:
            print(f"  [skip] {tag}: factor outside adjustable range")
            continue

        before = (sb.table("stock_price_history").select("date,close").eq("ticker", ticker)
                  .lt("date", ex).order("date", desc=True).limit(1).execute().data)
        after = (sb.table("stock_price_history").select("date,close").eq("ticker", ticker)
                 .gte("date", ex).order("date").limit(1).execute().data)
        if not before:
            print(f"  [skip] {tag}: no history before ex-date")
            continue
        if not after:
            print(f"  [wait] {tag}: no price on/after ex-date yet, will retry")
            continue
        b, af = float(before[0]["close"] or 0), float(after[0]["close"] or 0)
        if b <= 0 or af <= 0:
            print(f"  [skip] {tag}: bad close values")
            continue
        r = af / b
        if abs(math.log(r / f)) >= abs(math.log(r)):
            print(f"  [done] {tag}: already adjusted (after/before = {r:.3f})")
            continue

        rows = []
        page = 0
        while True:
            chunk = (sb.table("stock_price_history").select("*").eq("ticker", ticker)
                     .lt("date", ex).order("date").range(page * 1000, page * 1000 + 999).execute().data)
            rows.extend(chunk)
            if len(chunk) < 1000:
                break
            page += 1
        new_rows = []
        for row in rows:
            n = dict(row)
            for k in PRICE_COLS:
                if row.get(k) is not None:
                    n[k] = round(float(row[k]) * f, 4)
            if row.get("volume") is not None:
                n["volume"] = int(round(float(row["volume"]) / f))
            new_rows.append(n)

        print(f"  [adjust] {tag}: {len(new_rows)} rows, close {b} -> {round(b * f, 4)} (next day {af})")
        if args.dry_run:
            continue
        for i in range(0, len(new_rows), 500):
            sb.table("stock_price_history").upsert(new_rows[i:i + 500], on_conflict="ticker,date").execute()
        applied += 1

    print(f"Done. Adjusted {applied} ticker(s){' (dry run)' if args.dry_run else ''}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
