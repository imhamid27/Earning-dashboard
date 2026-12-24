"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { TURNED_PROFITABLE, TURNED_LOSS_MAKING } from "@/lib/growth";
import { formatINR } from "@/lib/format";
import type { LatestQuarterRow } from "@/lib/types";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SENTINELS = new Set([TURNED_PROFITABLE, TURNED_LOSS_MAKING]);

function fmtCr(v: number | null): string {
  return formatINR(v);
}

function fmtPct(v: number | null): { text: string; arrow: string; cls: string } {
  if (v == null) return { text: "—", arrow: "", cls: "text-core-muted" };
  if (v === TURNED_PROFITABLE)  return { text: "Turned profitable", arrow: "▲", cls: "text-core-teal" };
  if (v === TURNED_LOSS_MAKING) return { text: "Turned loss-making", arrow: "▼", cls: "text-core-negative" };
  const pct = (v * 100).toFixed(1) + "%";
  if (v > 0) return { text: pct, arrow: "▲", cls: "text-core-teal" };
  if (v < 0) return { text: pct, arrow: "▼", cls: "text-core-negative" };
  return { text: pct, arrow: "", cls: "text-core-muted" };
}

function fmtMargin(v: number | null): string {
  if (v == null) return "—";
  return v.toFixed(1) + "%";
}

function sortVal(v: number | null): number {
  if (v == null) return -Infinity;
  if (v === TURNED_PROFITABLE)  return  10_000;
  if (v === TURNED_LOSS_MAKING) return -10_000;
  return v;
}

function capLabel(b: string | null): string {
  if (!b) return "";
  return { LARGE: "Large", MID: "Mid", SMALL: "Small" }[b.toUpperCase()] ?? b;
}

function capCls(b: string | null): string {
  const up = b?.toUpperCase();
  if (up === "LARGE") return "bg-blue-100 text-blue-700";
  if (up === "MID")   return "bg-amber-100 text-amber-700";
  if (up === "SMALL") return "bg-green-100 text-green-700";
  return "bg-core-line text-core-muted";
}

// ─── Types ────────────────────────────────────────────────────────────────────

type SortCol = "name" | "sector" | "cap" | "rev" | "rev_g" | "pft" | "pft_g" | "margin";
type SortDir = 1 | -1;

interface ScreenerRow {
  ticker: string;
  company_name: string;
  sector: string;
  cap: string | null;
  rev: number;
  rev_g: number | null;
  pft: number;
  pft_g: number | null;
  margin: number | null;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ScreenerPage() {
  const [quarters, setQuarters]   = useState<string[]>([]);
  const [quarter,  setQuarter]    = useState<string>("");
  const [rows,     setRows]       = useState<ScreenerRow[]>([]);
  const [loading,  setLoading]    = useState(true);

  // Filters
  const [revMin,    setRevMin]    = useState("");
  const [pftMin,    setPftMin]    = useState("");
  const [marginMin, setMarginMin] = useState("");
  const [sector,    setSector]    = useState("");
  const [cap,       setCap]       = useState("all");

  // Sort
  const [sortCol, setSortCol] = useState<SortCol>("rev");
  const [sortDir, setSortDir] = useState<SortDir>(-1);

  // Quarters
  useEffect(() => {
    fetch("/api/quarters").then((r) => r.json()).then((data) => {
      if (data.ok && data.data?.length) {
        setQuarters(data.data);
        setQuarter(data.data[0]);
      }
    });
  }, []);

  // Data
  useEffect(() => {
    if (!quarter) return;
    setLoading(true);
    fetch(`/api/dashboard?quarter=${encodeURIComponent(quarter)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!data.ok) { setRows([]); setLoading(false); return; }
        const mapped: ScreenerRow[] = (data.data?.rows ?? [])
          .filter((r: LatestQuarterRow) =>
            r.status === "announced_with_numbers" &&
            r.revenue != null && r.net_profit != null
          )
          .map((r: LatestQuarterRow): ScreenerRow => ({
            ticker:       r.ticker,
            company_name: r.company_name,
            sector:       r.sector ?? "",
            cap:          r.market_cap_bucket ?? null,
            rev:          r.revenue!,
            rev_g:        r.revenue_yoy ?? null,
            pft:          r.net_profit!,
            pft_g:        r.profit_yoy ?? null,
            margin:       r.revenue! > 0 ? (r.net_profit! / r.revenue!) * 100 : null,
          }));
        setRows(mapped);
        setLoading(false);
      });
  }, [quarter]);

  // Unique sectors from data
  const sectors = useMemo(() => {
    const s = new Set(rows.map((r) => r.sector).filter(Boolean));
    return Array.from(s).sort();
  }, [rows]);

  // Filter + sort
  const filtered = useMemo(() => {
    const revMinN    = revMin    !== "" ? parseFloat(revMin)    / 100 : null;
    const pftMinN    = pftMin    !== "" ? parseFloat(pftMin)    / 100 : null;
    const marginMinN = marginMin !== "" ? parseFloat(marginMin)       : null;

    return rows
      .filter((r) => {
        if (revMinN    != null && sortVal(r.rev_g)  < revMinN)    return false;
        if (pftMinN    != null && sortVal(r.pft_g)  < pftMinN)    return false;
        if (marginMinN != null && (r.margin == null || r.margin < marginMinN)) return false;
        if (sector && r.sector !== sector) return false;
        if (cap !== "all" && r.cap?.toUpperCase() !== cap.toUpperCase()) return false;
        return true;
      })
      .sort((a, b) => {
        let av: number | string | null, bv: number | string | null;
        switch (sortCol) {
          case "name":   av = a.company_name; bv = b.company_name; break;
          case "sector": av = a.sector;       bv = b.sector;       break;
          case "cap":    av = a.cap ?? "";    bv = b.cap ?? "";    break;
          case "rev":    av = a.rev;          bv = b.rev;          break;
          case "rev_g":  av = sortVal(a.rev_g); bv = sortVal(b.rev_g); break;
          case "pft":    av = a.pft;          bv = b.pft;          break;
          case "pft_g":  av = sortVal(a.pft_g); bv = sortVal(b.pft_g); break;
          case "margin": av = a.margin ?? -Infinity; bv = b.margin ?? -Infinity; break;
          default:       av = a.rev; bv = b.rev;
        }
        if (av == null) return 1;
        if (bv == null) return -1;
        if (typeof av === "string") return sortDir * av.localeCompare(bv as string);
        return sortDir * ((av as number) - (bv as number));
      });
  }, [rows, revMin, pftMin, marginMin, sector, cap, sortCol, sortDir]);

  function handleSort(col: SortCol) {
    if (sortCol === col) {
      setSortDir((d) => (d === 1 ? -1 : 1));
    } else {
      setSortCol(col);
      setSortDir(col === "name" || col === "sector" || col === "cap" ? 1 : -1);
    }
  }

  function resetFilters() {
    setRevMin(""); setPftMin(""); setMarginMin("");
    setSector(""); setCap("all");
  }

  function thCls(col: SortCol, align = "left") {
    const base = `px-3 py-2.5 text-[10px] uppercase tracking-[0.12em] font-semibold whitespace-nowrap cursor-pointer select-none transition-colors ${
      align === "right" ? "text-right" : "text-left"
    }`;
    return `${base} ${sortCol === col ? "text-core-pink" : "text-core-muted hover:text-core-ink"}`;
  }

  function sortArrow(col: SortCol) {
    if (sortCol !== col) return <span className="ml-0.5 opacity-25">↕</span>;
    return <span className="ml-0.5">{sortDir === -1 ? "↓" : "↑"}</span>;
  }

  return (
    <div className="container-core py-8 md:py-12 pb-20">
      {/* Masthead */}
      <section className="border-b border-core-line pb-6 mb-6">
        <div className="text-[10px] uppercase tracking-[0.22em] text-core-muted font-semibold">
          Corporate Earnings Dashboard
        </div>
        <h1 className="text-3xl md:text-4xl font-extrabold tracking-tightest mt-1 mb-2">
          Earnings Screener
        </h1>
        <p className="text-[13px] text-core-muted max-w-xl leading-snug">
          Filter companies that have reported for{" "}
          <select
            value={quarter}
            onChange={(e) => setQuarter(e.target.value)}
            className="border border-core-line bg-white text-[13px] px-2 py-0.5 rounded font-semibold text-core-ink focus:outline-none focus:border-core-pink"
          >
            {quarters.map((q) => <option key={q} value={q}>{q}</option>)}
          </select>
          {" "}by revenue, profit and margin.
        </p>
      </section>

      {/* Filter bar */}
      <div className="bg-core-surface border border-core-line rounded-xl px-4 py-3.5 mb-5 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-x-4 gap-y-3">
        <FilterInput
          label="Min Rev Growth %"
          value={revMin}
          onChange={setRevMin}
          placeholder="e.g. 10"
        />
        <FilterInput
          label="Min Profit Growth %"
          value={pftMin}
          onChange={setPftMin}
          placeholder="e.g. 5"
        />
        <FilterInput
          label="Min Net Margin %"
          value={marginMin}
          onChange={setMarginMin}
          placeholder="e.g. 10"
        />
        <div className="flex flex-col gap-1">
          <div className="text-[10px] uppercase tracking-[0.12em] font-semibold text-core-muted">Sector</div>
          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="h-[30px] px-2 border border-core-line rounded-md bg-white text-core-ink font-normal text-[12px] focus:outline-none focus:border-core-pink"
          >
            <option value="">All sectors</option>
            {sectors.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <div className="text-[10px] uppercase tracking-[0.12em] font-semibold text-core-muted">Market Cap</div>
          <div className="flex gap-1.5 flex-wrap">
            {(["all", "large", "mid", "small"] as const).map((c) => (
              <button
                key={c}
                onClick={() => setCap(c)}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                  cap === c
                    ? "bg-core-pink border-core-pink text-white"
                    : "border-core-line text-core-muted hover:border-core-ink"
                }`}
              >
                {c === "all" ? "All" : c.charAt(0).toUpperCase() + c.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Count + reset */}
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <div className="text-[12px] text-core-muted">
          <span className="font-bold text-core-ink tabular-nums">{loading ? "…" : filtered.length}</span> companies match
          {!loading && rows.length > 0 && (
            <span className="ml-1.5 text-[11px]">of {rows.length} reported</span>
          )}
        </div>
        <button
          onClick={resetFilters}
          className="text-[11px] text-core-muted border border-core-line rounded-md px-3 py-1 hover:text-core-pink hover:border-core-pink transition-colors"
        >
          Reset filters
        </button>
      </div>

      {/* Table */}
      <div className="overflow-x-auto border border-core-line rounded-xl">
        <table className="w-full border-collapse text-[12px]" style={{ fontVariantNumeric: "tabular-nums" }}>
          <thead>
            <tr className="bg-core-surface">
              <th className={thCls("name")} onClick={() => handleSort("name")}>
                Company {sortArrow("name")}
              </th>
              <th className={thCls("sector")} onClick={() => handleSort("sector")}>
                Sector {sortArrow("sector")}
              </th>
              <th className={thCls("cap")} onClick={() => handleSort("cap")}>
                Cap {sortArrow("cap")}
              </th>
              <th className={thCls("rev", "right")} onClick={() => handleSort("rev")}>
                Revenue {sortArrow("rev")}
              </th>
              <th className={thCls("rev_g", "right")} onClick={() => handleSort("rev_g")}>
                Rev Growth {sortArrow("rev_g")}
              </th>
              <th className={thCls("pft", "right")} onClick={() => handleSort("pft")}>
                Net Profit {sortArrow("pft")}
              </th>
              <th className={thCls("pft_g", "right")} onClick={() => handleSort("pft_g")}>
                Profit Growth {sortArrow("pft_g")}
              </th>
              <th className={thCls("margin", "right")} onClick={() => handleSort("margin")}>
                Net Margin {sortArrow("margin")}
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              [...Array(10)].map((_, i) => (
                <tr key={i} className="border-t border-core-line animate-pulse">
                  {[...Array(8)].map((_, j) => (
                    <td key={j} className="px-3 py-3">
                      <div className="h-3 bg-core-line rounded w-3/4" />
                    </td>
                  ))}
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-core-muted text-[13px]">
                  No companies match — try relaxing the filters.
                </td>
              </tr>
            ) : (
              filtered.map((r) => {
                const rg  = fmtPct(r.rev_g);
                const pg  = fmtPct(r.pft_g);
                return (
                  <tr key={r.ticker} className="border-t border-core-line hover:bg-core-surface transition-colors group">
                    <td className="px-3 py-2.5">
                      <Link
                        href={`/company/${encodeURIComponent(r.ticker)}`}
                        className="font-semibold text-core-ink group-hover:text-core-pink leading-tight block"
                      >
                        {r.company_name}
                      </Link>
                      <div className="text-[10px] text-core-muted mt-0.5">{r.ticker}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="inline-block bg-core-surface border border-core-line rounded px-1.5 py-0.5 text-[10px] font-semibold text-core-muted whitespace-nowrap">
                        {r.sector || "—"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      {r.cap ? (
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${capCls(r.cap)}`}>
                          {capLabel(r.cap)}
                        </span>
                      ) : (
                        <span className="text-core-muted">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">{fmtCr(r.rev)}</td>
                    <td className={`px-3 py-2.5 text-right font-semibold ${rg.cls}`}>
                      {rg.arrow && <span className="mr-0.5">{rg.arrow}</span>}
                      {rg.text}
                    </td>
                    <td className="px-3 py-2.5 text-right">{fmtCr(r.pft)}</td>
                    <td className={`px-3 py-2.5 text-right font-semibold ${pg.cls}`}>
                      {pg.arrow && <span className="mr-0.5">{pg.arrow}</span>}
                      {pg.text}
                    </td>
                    <td className={`px-3 py-2.5 text-right font-semibold ${
                      r.margin == null ? "text-core-muted" : r.margin >= 0 ? "text-core-ink" : "text-core-negative"
                    }`}>
                      {fmtMargin(r.margin)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footnote */}
      {!loading && filtered.length > 0 && (
        <p className="mt-4 text-[11px] text-core-muted">
          Figures in ₹ Crore from latest filed quarterly results (NSE / BSE filings). YoY growth vs same quarter prior year.
        </p>
      )}
    </div>
  );
}

// ─── FilterInput ──────────────────────────────────────────────────────────────

function FilterInput({
  label, value, onChange, placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[10px] uppercase tracking-[0.12em] font-semibold text-core-muted">{label}</div>
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-[30px] px-2 border border-core-line rounded-md bg-white text-core-ink text-[12px] focus:outline-none focus:border-core-pink w-full"
      />
    </div>
  );
}
