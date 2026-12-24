"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import TrendChart from "@/components/TrendChart";
import FreshnessIndicator from "@/components/FreshnessIndicator";
import EmptyState from "@/components/EmptyState";
import PdfLink from "@/components/PdfLink";
import InfoTooltip from "@/components/InfoTooltip";
import JsonLd from "@/components/JsonLd";
import { formatINR, formatPct, formatYoY, formatDate, pctToneClass } from "@/lib/format";
import { DISCLAIMER_SHORT, DISCLAIMER_PRICE } from "@/lib/disclaimer";
import { trackCompanyView } from "@/lib/analytics";
import { siteUrl } from "@/lib/site";
import SponsoredCard from "@/components/SponsoredCard";

interface DetailResp {
  company: {
    id: string; company_name: string; ticker: string; exchange: string;
    sector: string | null; industry: string | null; isin: string | null;
    market_cap_bucket: string | null; next_result_date: string | null;
    bse_scrip?: string | null;
  };
  quarters: Array<{
    id: string; ticker: string; quarter_label: string; quarter_end_date: string;
    fiscal_year: number; fiscal_quarter: number;
    revenue: number | null; net_profit: number | null; operating_profit: number | null;
    eps: number | null; currency: string; data_quality_status: any;
    fetched_at: string;
    source: string; revenue_qoq: number | null; revenue_yoy: number | null;
    profit_qoq: number | null; profit_yoy: number | null;
    filing_url: string | null;
  }>;
  latest_filing_url?: string | null;
}

type PriceInfo = {
  last_price: number | null; previous_close: number | null;
  change_pct: number | null; day_high: number | null; day_low: number | null;
  volume: number | null; updated_at: string;
};

// Resolved once at module load — avoids re-calling siteUrl() on every render.
const COMPANY_BASE = siteUrl();

function SourceChip({ source, quality }: { source: string; quality: string }) {
  const labels: Record<string, string> = {
    nse: "NSE XBRL", bse: "BSE", bse_pdf: "BSE PDF",
    screener: "Exchange", yahoo: "Market data",
  };
  const label = labels[source] ?? source;
  const isPartial = quality === "partial";
  const isMissing = quality === "missing";
  return (
    <span
      title={isMissing ? "Data incomplete" : isPartial ? "Some fields missing" : `Source: ${label}`}
      className={`inline-block text-[9px] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 rounded
        ${isMissing || isPartial
          ? "bg-amber-50 text-amber-700 border border-amber-200"
          : "bg-core-surface text-core-muted border border-core-line"}`}
    >
      {label}{isPartial ? " ·partial" : ""}
    </span>
  );
}

type Tab = "overview" | "news" | "peers" | "filings" | "announcements" | "annual-reports";

interface NewsArticle {
  id: string;
  title: string;
  url: string;
  source_name: string | null;
  published_at: string | null;
  snippet: string | null;
  thumbnail_url: string | null;
}

interface Announcement {
  id: string;
  date: string;
  subject: string;
  category: string;
  subcategory: string;
  pdf_url: string | null;
}

interface AnnualReport {
  id: string;
  year: string;
  title: string;
  pdf_url: string | null;
}

interface PeerCo {
  ticker: string; company_name: string; exchange: string;
  sector: string | null; industry: string | null; market_cap_bucket: string | null;
  latest: {
    quarter_label: string; quarter_end_date: string;
    revenue: number | null; net_profit: number | null; eps: number | null; source: string;
  } | null;
}

export default function CompanyDetail() {
  const params = useParams<{ ticker: string }>();
  const rawTicker = decodeURIComponent(params.ticker);
  // Bare tickers like "RELIANCE" won't match the DB — silently append .NS so
  // users who type or share links without the suffix still land correctly.
  const ticker = rawTicker.includes(".") ? rawTicker : `${rawTicker}.NS`;
  const [data, setData] = useState<DetailResp | null>(null);
  const [price, setPrice] = useState<PriceInfo | null>(null);
  const [priceStatus, setPriceStatus] = useState<"open" | "closed" | "stale" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [peers, setPeers] = useState<PeerCo[] | null>(null);
  const [peerSector, setPeerSector] = useState<string | null>(null);
  const [peersLoading, setPeersLoading] = useState(false);
  const [announcements, setAnnouncements] = useState<Announcement[] | null>(null);
  const [announcementsLoading, setAnnouncementsLoading] = useState(false);
  const [annualReports, setAnnualReports] = useState<AnnualReport[] | null>(null);
  const [annualReportsLoading, setAnnualReportsLoading] = useState(false);
  const [companyNews, setCompanyNews] = useState<NewsArticle[] | null>(null);
  const [newsLoading, setNewsLoading] = useState(false);

  // ── AEO structured data ────────────────────────────────────────────────
  // BreadcrumbList is stable once `data` arrives and never changes after
  // that, so useMemo is the right hook. The schema renders as a <script>
  // tag in the JSX — Google parses ld+json from anywhere in the HTML body,
  // so client-component pages don't need a special server wrapper for this.
  const BASE = COMPANY_BASE;
  const companyJsonLd = useMemo(() => {
    if (!data) return null;
    const co = data.company;
    const latest = data.quarters[data.quarters.length - 1];
    const companyUrl = `${BASE}/company/${encodeURIComponent(ticker)}`;

    const breadcrumb = {
      "@type": "BreadcrumbList",
      "@id": `${companyUrl}#breadcrumb`,
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Dashboard", "item": `${BASE}/` },
        ...(co.sector ? [{
          "@type": "ListItem", "position": 2, "name": co.sector, "item": `${BASE}/sectors`
        }] : []),
        {
          "@type": "ListItem",
          "position": co.sector ? 3 : 2,
          "name": co.company_name,
          "item": companyUrl
        }
      ]
    };

    const corporation = {
      "@type": "Corporation",
      "@id": `${companyUrl}#company`,
      "name": co.company_name,
      "tickerSymbol": ticker.replace(/\.(NS|BO)$/, ""),
      "exchange": co.exchange,
      ...(co.isin ? { "identifier": co.isin } : {}),
      ...(co.sector ? { "industry": co.sector } : {}),
      ...(co.industry ? { "description": co.industry } : {})
    };

    // Describe the financial data as a Dataset so AI engines can surface
    // the latest numbers directly in answers.
    const dataset = latest ? {
      "@type": "Dataset",
      "name": `${co.company_name} — ${latest.quarter_label} Results`,
      "description": `${co.company_name} (${ticker}) reported revenue of ${formatINR(latest.revenue)} and net profit of ${formatINR(latest.net_profit)} for ${latest.quarter_label}.`,
      "url": companyUrl,
      "temporalCoverage": latest.quarter_end_date,
      "creator": { "@id": `${BASE}/#organization` },
      "about": { "@id": `${companyUrl}#company` },
      "variableMeasured": [
        ...(latest.revenue != null ? [{
          "@type": "PropertyValue",
          "name": "Revenue",
          "value": (latest.revenue / 1e7).toFixed(2),
          "unitText": "Crore INR",
          "measurementTechnique": "NSE/BSE quarterly filing"
        }] : []),
        ...(latest.net_profit != null ? [{
          "@type": "PropertyValue",
          "name": "Net Profit",
          "value": (latest.net_profit / 1e7).toFixed(2),
          "unitText": "Crore INR",
          "measurementTechnique": "NSE/BSE quarterly filing"
        }] : []),
        ...(latest.eps != null ? [{
          "@type": "PropertyValue",
          "name": "EPS",
          "value": latest.eps.toFixed(2),
          "unitText": "INR per share"
        }] : [])
      ]
    } : null;

    // FAQPage schema — surfaces direct answers in Google AI Overviews / AEO.
    const faqs = latest ? {
      "@type": "FAQPage",
      "mainEntity": [
        {
          "@type": "Question",
          "name": `What is ${co.company_name} ${latest.quarter_label} revenue?`,
          "acceptedAnswer": {
            "@type": "Answer",
            "text": `${co.company_name} reported revenue of ${formatINR(latest.revenue)} in ${latest.quarter_label}${latest.revenue_yoy != null ? `, a ${latest.revenue_yoy >= 0 ? "+" : ""}${(latest.revenue_yoy * 100).toFixed(1)}% change year-over-year` : ""}.`
          }
        },
        {
          "@type": "Question",
          "name": `What is ${co.company_name} ${latest.quarter_label} net profit?`,
          "acceptedAnswer": {
            "@type": "Answer",
            "text": `${co.company_name} reported net profit of ${formatINR(latest.net_profit)} in ${latest.quarter_label}${latest.profit_yoy != null ? `, a ${latest.profit_yoy >= 0 ? "+" : ""}${(latest.profit_yoy * 100).toFixed(1)}% change year-over-year` : ""}.`
          }
        },
        ...(latest.eps != null ? [{
          "@type": "Question",
          "name": `What is ${co.company_name} EPS for ${latest.quarter_label}?`,
          "acceptedAnswer": {
            "@type": "Answer",
            "text": `${co.company_name} reported EPS (earnings per share) of ₹${latest.eps.toFixed(2)} for ${latest.quarter_label}.`
          }
        }] : []),
        {
          "@type": "Question",
          "name": `What sector is ${co.company_name} in?`,
          "acceptedAnswer": {
            "@type": "Answer",
            "text": `${co.company_name} (${ticker}) is listed on ${co.exchange} in the ${co.sector ?? ""}${co.industry ? ` / ${co.industry}` : ""} sector.`
          }
        },
        ...(co.next_result_date ? [{
          "@type": "Question",
          "name": `When does ${co.company_name} report next results?`,
          "acceptedAnswer": {
            "@type": "Answer",
            "text": `${co.company_name} is expected to report its next quarterly results on ${new Date(co.next_result_date).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}.`
          }
        }] : [])
      ]
    } : null;

    return {
      "@context": "https://schema.org",
      "@graph": [breadcrumb, corporation, ...(dataset ? [dataset] : []), ...(faqs ? [faqs] : [])]
    };
  }, [data, ticker, BASE]);
  // ──────────────────────────────────────────────────────────────────────

  useEffect(() => {
    fetch(`/api/companies/${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) {
          setData(j.data);
          // Fire a structured GA4 view_item event with ticker + sector.
          // Complements the automatic page_view so you can see "top viewed
          // companies" and "most-looked-at sectors" in GA4 reports.
          trackCompanyView({
            ticker: j.data.company.ticker,
            company_name: j.data.company.company_name,
            sector: j.data.company.sector,
          });
        } else {
          setErr(j.error);
        }
      })
      .catch((e) => setErr(String(e)));
    fetch(`/api/prices?tickers=${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) {
          setPrice(j.data.prices?.[ticker] ?? null);
          setPriceStatus(j.data.market_status ?? null);
        }
      })
      .catch(() => {});
  }, [ticker]);

  // Lazy-load peers only when the Peers tab is first opened.
  useEffect(() => {
    if (tab !== "peers" || peers !== null) return;
    setPeersLoading(true);
    fetch(`/api/peers/${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) { setPeers(j.data.peers); setPeerSector(j.data.sector); }
        else setPeers([]);
      })
      .catch(() => setPeers([]))
      .finally(() => setPeersLoading(false));
  }, [tab, ticker, peers]);

  useEffect(() => {
    if (tab !== "news" || companyNews !== null) return;
    setNewsLoading(true);
    fetch(`/api/company-news/${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => setCompanyNews(j.ok ? j.data.articles : []))
      .catch(() => setCompanyNews([]))
      .finally(() => setNewsLoading(false));
  }, [tab, ticker, companyNews]);

  useEffect(() => {
    if (tab !== "announcements" || announcements !== null) return;
    setAnnouncementsLoading(true);
    fetch(`/api/announcements/${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => setAnnouncements(j.ok ? j.data.announcements : []))
      .catch(() => setAnnouncements([]))
      .finally(() => setAnnouncementsLoading(false));
  }, [tab, ticker, announcements]);

  useEffect(() => {
    if (tab !== "annual-reports" || annualReports !== null) return;
    setAnnualReportsLoading(true);
    fetch(`/api/annual-reports/${encodeURIComponent(ticker)}`)
      .then((r) => r.json())
      .then((j) => setAnnualReports(j.ok ? j.data.reports : []))
      .catch(() => setAnnualReports([]))
      .finally(() => setAnnualReportsLoading(false));
  }, [tab, ticker, annualReports]);

  if (err) return (
    <div className="container-core py-10">
      <EmptyState title="Company not found" message="We couldn't find that company. Check the ticker, or search for it from the dashboard." cta={<Link href="/" className="link-pink text-sm">← Back to dashboard</Link>} />
    </div>
  );
  // SSR-visible H1 in the loading branch — Bing/Google crawlers don't
  // run JS, so without this they'd see only the "Loading…" placeholder
  // and flag "H1 tag missing". `ticker` comes from useParams() which is
  // resolved at server-render time, so the H1 text is correct in SSR.
  // Once the /api/companies fetch resolves, this branch unmounts and
  // the full data-loaded UI takes over with its own (richer) H1 using
  // the actual company_name. Exactly one H1 at any time.
  if (!data) return (
    <div className="container-core py-10">
      <h1 className="text-3xl md:text-5xl font-extrabold tracking-tightest leading-[1.05]">
        {ticker.replace(/\.(NS|BO)$/, "")}
        <span className="block text-core-muted text-[clamp(1rem,1.6vw,1.25rem)] font-semibold tracking-tight mt-2">
          Quarterly Results &amp; Earnings
        </span>
      </h1>
      <div className="card p-8 text-sm text-core-muted mt-6">Loading…</div>
    </div>
  );

  const latest = data.quarters[data.quarters.length - 1];
  const prevY  = data.quarters.length >= 5 ? data.quarters[data.quarters.length - 5] : null;

  return (
    <div className="container-core py-4 md:py-6 space-y-5">
      {/* AEO: BreadcrumbList + Corporation + Dataset schemas.
          Rendered as part of the initial HTML so Google + AI answer engines
          see the structured data without needing to execute additional JS. */}
      {companyJsonLd && <JsonLd data={companyJsonLd} />}

      {/* Breadcrumb */}
      <div className="text-[11px] uppercase tracking-[0.14em] text-core-muted flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href="/" className="hover:text-core-pink shrink-0">Dashboard</Link>
        <span className="text-core-line-2 shrink-0">/</span>
        <span className="truncate max-w-[180px] sm:max-w-none">{data.company.sector ?? "—"}</span>
        {data.company.industry ? (
          <><span className="text-core-line-2 shrink-0">/</span>
          <span className="truncate max-w-[180px] sm:max-w-none">{data.company.industry}</span></>
        ) : null}
      </div>

      {/* Editorial header */}
      <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-3 border-b border-core-line pb-4">
        <div className="min-w-0">
          <h1 className="text-3xl md:text-5xl font-extrabold tracking-tightest leading-[1.05]">
            {data.company.company_name}
            <span className="inline-block align-middle ml-2 -translate-y-0.5">
              <InfoTooltip text={DISCLAIMER_SHORT} size="md" />
            </span>
          </h1>
          <div className="text-sm text-core-muted mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-core-ink tabular-nums">{data.company.ticker}</span>
            <span className="text-core-line-2">·</span><span>{data.company.exchange}</span>
            {data.company.industry ? (<><span className="text-core-line-2">·</span><span>{data.company.industry}</span></>) : null}
            {data.company.isin ? (<><span className="text-core-line-2">·</span><span className="tabular-nums">ISIN {data.company.isin}</span></>) : null}
            {data.company.market_cap_bucket ? (<><span className="text-core-line-2">·</span><span>{data.company.market_cap_bucket} cap</span></>) : null}
            {data.company.bse_scrip ? (<><span className="text-core-line-2">·</span><span className="tabular-nums">BSE {data.company.bse_scrip}</span></>) : null}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            {data.company.next_result_date ? (
              <span className="chip chip-pink">Next results {formatDate(data.company.next_result_date)}</span>
            ) : null}
            {data.latest_filing_url ? (
              <PdfLink
                url={data.latest_filing_url}
                label="Latest filing"
                ticker={data.company.ticker}
                companyName={data.company.company_name}
                source="company_detail"
              />
            ) : null}
          </div>
        </div>
        {latest ? <FreshnessIndicator fetchedAt={latest.fetched_at} /> : null}
      </section>

      {/* Tab bar — right under the company header so the reader can switch
          context immediately without scrolling past charts and tables. */}
      {data.quarters.length > 0 && (
        <div className="border-b border-core-line -mx-4 md:-mx-0 px-4 md:px-0 flex gap-0 overflow-x-auto scrollbar-none">
          {(["overview", "news", "peers", "filings", "announcements", "annual-reports"] as Tab[]).map((t) => {
            const labels: Record<Tab, string> = {
              overview: "Overview",
              news: "News",
              peers: "Peers",
              filings: "Filings",
              announcements: "Announcements",
              "annual-reports": "Annual Reports",
            };
            const counts: Record<Tab, string | null> = {
              overview: null,
              news: companyNews != null ? String(companyNews.length) : null,
              peers: peers != null ? String(peers.length) : null,
              filings: String(data.quarters.filter((q) => q.filing_url).length) || null,
              announcements: announcements != null ? String(announcements.length) : null,
              "annual-reports": annualReports != null ? String(annualReports.length) : null,
            };
            return (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`relative shrink-0 px-4 py-2.5 text-[13px] font-semibold tracking-tight transition-colors whitespace-nowrap
                  ${tab === t ? "text-core-ink" : "text-core-muted hover:text-core-ink"}`}
              >
                {labels[t]}
                {counts[t] ? (
                  <span className="ml-1.5 text-[10px] font-bold text-core-muted">{counts[t]}</span>
                ) : null}
                {tab === t && (
                  <span className="absolute bottom-0 left-4 right-4 h-[2px] bg-core-pink rounded-t" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Trading price card — always visible if we have a price, regardless
          of whether quarterly data exists. Separates "what the market thinks
          right now" from "what the company last reported". */}
      {price && price.last_price != null ? (
        <section className="card p-4 md:p-5">
          {/* Row 1: label + LIVE/CLOSED badge. Always on its own line — a
              clean header slug that the big price hangs off. */}
          <div className="text-[11px] uppercase tracking-[0.16em] text-core-ink font-bold flex items-center gap-2">
            Trading price
            {priceStatus === "open" ? (
              <span className="inline-flex items-center gap-1 text-[9px] font-bold tracking-[0.15em] text-core-teal">
                <span className="w-1 h-1 rounded-full bg-core-teal animate-pulse" />
                LIVE
              </span>
            ) : priceStatus === "closed" ? (
              <span className="text-[9px] font-bold tracking-[0.15em] text-core-muted">CLOSED</span>
            ) : null}
          </div>

          {/* Row 2: the headline price and the 3 sub-stats. Stacks
              vertically on mobile; puts the stats on the right on
              desktop. Grid-based (not flex) so the stats columns never
              overlap each other at any viewport width. */}
          <div className="mt-3 grid grid-cols-1 md:grid-cols-[auto_1fr] gap-5 md:gap-8 md:items-end">
            <div className="min-w-0">
              <div className="flex items-baseline gap-3 flex-wrap">
                <div className="text-3xl md:text-4xl font-bold tabular-nums tracking-tightest leading-none">
                  ₹{price.last_price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                {price.change_pct != null ? (
                  <div className={`text-lg font-semibold tabular-nums leading-none ${price.change_pct >= 0 ? "text-core-teal" : "text-core-negative"}`}>
                    {price.change_pct >= 0 ? "+" : ""}
                    {(price.change_pct * 100).toFixed(2)}%
                  </div>
                ) : null}
              </div>
              {price.previous_close != null ? (
                <div className="mt-2 text-[11px] text-core-muted tabular-nums">
                  vs previous close ₹{price.previous_close.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              ) : null}
            </div>

            <div className="grid grid-cols-3 gap-x-4 gap-y-1 text-xs md:justify-self-end">
              <PriceStat
                label="Day high"
                value={price.day_high != null
                  ? `₹${price.day_high.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : "—"}
              />
              <PriceStat
                label="Day low"
                value={price.day_low != null
                  ? `₹${price.day_low.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : "—"}
              />
              <PriceStat
                label="Volume"
                value={price.volume != null ? formatVolume(price.volume) : "—"}
              />
            </div>
          </div>

          {/* Row 3: disclaimer — ALWAYS on its own line below the grid.
              The old layout tried to squeeze it into the flex row which
              made the text overlap the sub-stats at awkward widths. */}
          <div className="mt-3 pt-3 border-t border-core-line text-[11px] leading-relaxed text-core-muted italic">
            {DISCLAIMER_PRICE}
          </div>
        </section>
      ) : null}

      {data.quarters.length === 0 ? (
        <EmptyState
          title="No results filed yet"
          message="This company hasn't reported quarterly results to NSE or BSE since it listed here. They'll appear on this page as soon as it files."
        />
      ) : tab !== "overview" ? null : (
        <>
          {/* KPI row — hairline-separated cells (matches homepage) */}
          <section className="grid grid-cols-2 md:grid-cols-4 divide-x divide-core-line border-y border-core-line">
            <KPI label="Latest quarter" value={latest!.quarter_label} sub={formatDate(latest!.quarter_end_date)} />
            <KPI
              label="Revenue"
              value={formatINR(latest!.revenue)}
              sub={
                <span className={`${pctToneClass(latest!.revenue_yoy)} font-semibold`}>
                  {formatYoY(latest!.revenue_yoy)} YoY
                </span>
              }
            />
            <KPI
              label="Net profit"
              value={formatINR(latest!.net_profit)}
              sub={
                <span className={`${pctToneClass(latest!.profit_yoy)} font-semibold`}>
                  {formatYoY(latest!.profit_yoy)} YoY
                </span>
              }
            />
            <KPI
              label="EPS"
              value={latest!.eps != null ? `₹${latest!.eps.toFixed(2)}` : "—"}
              sub={prevY ? `vs ${prevY.quarter_label}` : undefined}
            />
          </section>


          {/* About this company — compact metadata card. Kept deliberately
              factual + verifiable: what we can source from exchange filings,
              not marketing blurbs. A future enrichment pass will add a
              one-paragraph business summary from yfinance (committed in a
              follow-up migration). */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
          <section className="card p-4">
            <h3 className="text-xs font-bold tracking-widest mb-3 text-core-muted uppercase">
              Company info
            </h3>
            <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-3 text-sm">
              <AboutField label="Exchange" value={data.company.exchange} />
              <AboutField label="Sector" value={data.company.sector} />
              <AboutField label="Industry" value={data.company.industry} />
              <AboutField label="Market cap" value={data.company.market_cap_bucket} />
              <AboutField label="ISIN" value={data.company.isin} mono />
              <AboutField
                label="NSE symbol"
                value={data.company.ticker.endsWith(".NS") ? data.company.ticker.replace(".NS", "") : null}
                mono
              />
              <AboutField label="BSE scrip" value={data.company.bse_scrip ?? null} mono />
              <AboutField
                label="Next results"
                value={data.company.next_result_date ? formatDate(data.company.next_result_date) : null}
              />
            </dl>
          </section>
            <div><SponsoredCard tile="" /></div>
          </div>

          {/* Charts */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="card p-4">
              <header className="flex items-baseline justify-between mb-2">
                <h3 className="text-sm font-semibold tracking-tight">Revenue trend</h3>
                <span className="text-[10px] uppercase tracking-wide text-core-muted">{data.quarters.length}Q</span>
              </header>
              <TrendChart rows={data.quarters} metric="revenue" height={220} />
            </div>
            <div className="card p-4">
              <header className="flex items-baseline justify-between mb-2">
                <h3 className="text-sm font-semibold tracking-tight">Net profit trend</h3>
                <span className="text-[10px] uppercase tracking-wide text-core-muted">{data.quarters.length}Q</span>
              </header>
              <TrendChart rows={data.quarters} metric="net_profit" height={220} />
            </div>
          </section>

          {/* Quarterly table */}
          <section>
            <header className="flex items-baseline justify-between mb-2">
              <h2 className="text-base font-bold tracking-tight">Quarter-by-quarter</h2>
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {data.quarters.length} quarters
              </span>
            </header>
            <div className="card overflow-x-auto">
              <table className="data-table" style={{ minWidth: "780px" }}>
                <thead>
                  <tr>
                    <th>Quarter</th>
                    <th className="hidden sm:table-cell">Period end</th>
                    <th className="text-right">Revenue</th>
                    <th className="text-right hidden sm:table-cell">QoQ</th>
                    <th className="text-right">YoY</th>
                    <th className="text-right">Net profit</th>
                    <th className="text-right">Profit YoY</th>
                    <th className="text-right hidden sm:table-cell">Op. profit</th>
                    <th className="text-right hidden sm:table-cell">EPS</th>
                    <th className="text-right hidden sm:table-cell">Source</th>
                    <th className="text-right">Filing</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.quarters].reverse().map((q) => (
                    <tr key={q.id} className={q.data_quality_status === "missing" ? "opacity-50" : ""}>
                      <td className="font-semibold tabular-nums">{q.quarter_label}</td>
                      <td className="hidden sm:table-cell text-sm text-core-muted tabular-nums">{formatDate(q.quarter_end_date)}</td>
                      <td className="text-right tabular-nums font-semibold">{formatINR(q.revenue)}</td>
                      <td className={`hidden sm:table-cell text-right tabular-nums whitespace-nowrap ${pctToneClass(q.revenue_qoq)}`}>{formatYoY(q.revenue_qoq)}</td>
                      <td className={`text-right tabular-nums font-semibold whitespace-nowrap ${pctToneClass(q.revenue_yoy)}`}>{formatYoY(q.revenue_yoy)}</td>
                      <td className="text-right tabular-nums font-semibold">{formatINR(q.net_profit)}</td>
                      <td className={`text-right tabular-nums font-semibold whitespace-nowrap ${pctToneClass(q.profit_yoy)}`}>{formatYoY(q.profit_yoy)}</td>
                      <td className="hidden sm:table-cell text-right tabular-nums">{formatINR(q.operating_profit)}</td>
                      <td className="hidden sm:table-cell text-right tabular-nums">{q.eps != null ? q.eps.toFixed(2) : "—"}</td>
                      <td className="hidden sm:table-cell text-right">
                        <SourceChip source={q.source} quality={q.data_quality_status} />
                      </td>
                      <td className="text-right">
                        <PdfLink
                          url={q.filing_url}
                          compact
                          ticker={data.company.ticker}
                          companyName={data.company.company_name}
                          source="company_quarters_table"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Footnote — last refresh timestamp only. */}
          <section className="text-[11px] text-core-muted pt-2 border-t border-core-line">
            Last updated {formatDate(latest?.fetched_at ?? null)}.
          </section>
        </>
      )}

      {/* ── News tab ──────────────────────────────────────────────────── */}
      {tab === "news" && (
        <section>
          <header className="flex items-baseline justify-between mb-3">
            <h2 className="text-base font-bold tracking-tight">Latest news</h2>
            {companyNews && (
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {companyNews.length} articles
              </span>
            )}
          </header>
          {newsLoading && (
            <div className="card p-8 text-sm text-core-muted">Loading news…</div>
          )}
          {!newsLoading && companyNews && companyNews.length === 0 && (
            <div className="card p-8 text-sm text-core-muted">
              No news found yet. Articles are fetched daily by the pipeline.
            </div>
          )}
          {!newsLoading && companyNews && companyNews.length > 0 && (
            <div className="card divide-y divide-core-line">
              {companyNews.map((a) => (
                <a
                  key={a.id}
                  href={a.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex gap-3 py-3 px-4 hover:bg-core-surface transition-colors group"
                >
                  {a.thumbnail_url && (
                    <img
                      src={a.thumbnail_url}
                      alt=""
                      className="w-16 h-14 object-cover rounded shrink-0 mt-0.5"
                      loading="lazy"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-core-ink leading-snug group-hover:text-core-pink transition-colors line-clamp-2">
                      {a.title}
                    </p>
                    {a.snippet && (
                      <p className="text-[12px] text-core-muted mt-1 leading-snug line-clamp-2">
                        {a.snippet}
                      </p>
                    )}
                    <div className="flex items-center gap-2 mt-1.5 text-[11px] text-core-muted">
                      {a.source_name && <span className="font-medium">{a.source_name}</span>}
                      {a.source_name && a.published_at && <span>·</span>}
                      {a.published_at && <span>{formatDate(a.published_at)}</span>}
                    </div>
                  </div>
                </a>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Peers tab ─────────────────────────────────────────────────── */}
      {tab === "peers" && data.quarters.length > 0 && (
        <section>
          <header className="flex items-baseline justify-between mb-2">
            <h2 className="text-base font-bold tracking-tight">
              {peerSector ? `${peerSector} peers` : "Sector peers"}
            </h2>
            {peers && (
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {peers.length} companies · by revenue
              </span>
            )}
          </header>
          {peersLoading && (
            <div className="card p-8 text-sm text-core-muted">Loading peers…</div>
          )}
          {!peersLoading && peers && peers.length === 0 && (
            <div className="card p-8 text-sm text-core-muted">No sector peers found.</div>
          )}
          {!peersLoading && peers && peers.length > 0 && (
            <div className="card overflow-x-auto">
              <table className="data-table" style={{ minWidth: "640px" }}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Company</th>
                    <th className="hidden sm:table-cell">Quarter</th>
                    <th className="text-right">Revenue</th>
                    <th className="text-right">Net profit</th>
                    <th className="text-right hidden sm:table-cell">EPS</th>
                  </tr>
                </thead>
                <tbody>
                  {peers.map((p, i) => (
                    <tr key={p.ticker}>
                      <td className="text-core-muted tabular-nums">{i + 1}</td>
                      <td>
                        <Link
                          href={`/company/${encodeURIComponent(p.ticker)}`}
                          className="font-semibold hover:text-core-pink transition-colors"
                        >
                          {p.company_name}
                        </Link>
                        <div className="text-[10px] text-core-muted tabular-nums">{p.ticker}</div>
                      </td>
                      <td className="hidden sm:table-cell text-sm text-core-muted tabular-nums">
                        {p.latest?.quarter_label ?? "—"}
                      </td>
                      <td className="text-right tabular-nums font-semibold">
                        {formatINR(p.latest?.revenue ?? null)}
                      </td>
                      <td className="text-right tabular-nums font-semibold">
                        {formatINR(p.latest?.net_profit ?? null)}
                      </td>
                      <td className="hidden sm:table-cell text-right tabular-nums">
                        {p.latest?.eps != null ? `₹${p.latest.eps.toFixed(2)}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ── Announcements tab ────────────────────────────────────────── */}
      {tab === "announcements" && data.quarters.length > 0 && (
        <section>
          <header className="flex items-baseline justify-between mb-2">
            <h2 className="text-base font-bold tracking-tight">BSE announcements</h2>
            {announcements && (
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {announcements.length} recent
              </span>
            )}
          </header>
          {announcementsLoading && (
            <div className="card p-8 text-sm text-core-muted">Loading announcements…</div>
          )}
          {!announcementsLoading && announcements && announcements.length === 0 && (
            <div className="card p-8 text-sm text-core-muted">
              No announcements found. BSE scrip code may not be linked yet.
            </div>
          )}
          {!announcementsLoading && announcements && announcements.length > 0 && (
            <div className="card divide-y divide-core-line">
              {announcements.map((a) => (
                <div
                  key={a.id}
                  className="flex items-start justify-between gap-4 px-4 py-3 hover:bg-core-surface transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 mb-0.5">
                      <span className="text-[10px] tabular-nums text-core-muted shrink-0">
                        {a.date}
                      </span>
                      {a.subcategory && (
                        <span className="text-[9px] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 rounded bg-core-surface text-core-muted border border-core-line">
                          {a.subcategory}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-medium text-core-ink leading-snug line-clamp-2">
                      {a.subject}
                    </p>
                    {a.category && (
                      <p className="text-[10px] text-core-muted mt-0.5 truncate">{a.category}</p>
                    )}
                  </div>
                  {a.pdf_url ? (
                    <a
                      href={a.pdf_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-[11px] font-medium text-core-pink hover:text-core-ink hover:underline underline-offset-2 inline-flex items-center gap-1 mt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden className="shrink-0">
                        <path d="M3 1h6l3 3v9a0.5 0.5 0 0 1-0.5 0.5h-8.5a0.5 0.5 0 0 1-0.5-0.5v-11.5a0.5 0.5 0 0 1 0.5-0.5z" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" fill="none"/>
                        <path d="M9 1v3h3" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" fill="none"/>
                        <rect x="3.5" y="7" width="7" height="1" fill="currentColor" rx="0.5"/>
                        <rect x="3.5" y="9" width="5" height="1" fill="currentColor" rx="0.5"/>
                      </svg>
                      PDF
                    </a>
                  ) : (
                    <span className="shrink-0 text-[11px] text-core-line-2 mt-1">—</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Annual Reports tab ────────────────────────────────────────── */}
      {tab === "annual-reports" && data.quarters.length > 0 && (
        <section>
          <header className="flex items-baseline justify-between mb-2">
            <h2 className="text-base font-bold tracking-tight">Annual reports</h2>
            {annualReports && (
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {annualReports.length} years
              </span>
            )}
          </header>
          {annualReportsLoading && (
            <div className="card p-8 text-sm text-core-muted">Loading annual reports…</div>
          )}
          {!annualReportsLoading && annualReports && annualReports.length === 0 && (
            <div className="card p-8 text-sm text-core-muted">
              No annual reports found. BSE scrip code may not be linked yet.
            </div>
          )}
          {!annualReportsLoading && annualReports && annualReports.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {annualReports.map((r) => (
                <div
                  key={r.id}
                  className="card p-4 flex flex-col gap-3 hover:border-core-pink/40 transition-colors"
                >
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-core-muted">
                      Annual Report
                    </div>
                    <div className="text-xl font-bold tracking-tight tabular-nums mt-1 leading-none">
                      {r.year || r.title}
                    </div>
                    {r.year && r.title && r.title !== r.year && (
                      <div className="text-[11px] text-core-muted mt-0.5 truncate">{r.title}</div>
                    )}
                  </div>
                  {r.pdf_url ? (
                    <a
                      href={r.pdf_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-auto text-[11px] font-semibold text-core-pink hover:text-core-ink inline-flex items-center gap-1 hover:underline underline-offset-2"
                    >
                      <svg width="11" height="11" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden className="shrink-0">
                        <path d="M3 1h6l3 3v9a0.5 0.5 0 0 1-0.5 0.5h-8.5a0.5 0.5 0 0 1-0.5-0.5v-11.5a0.5 0.5 0 0 1 0.5-0.5z" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" fill="none"/>
                        <path d="M9 1v3h3" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" fill="none"/>
                        <rect x="3.5" y="7" width="7" height="1" fill="currentColor" rx="0.5"/>
                        <rect x="3.5" y="9" width="5" height="1" fill="currentColor" rx="0.5"/>
                      </svg>
                      Download PDF
                    </a>
                  ) : (
                    <span className="mt-auto text-[11px] text-core-line-2">Not linked</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Filings tab ───────────────────────────────────────────────── */}
      {tab === "filings" && data.quarters.length > 0 && (() => {
        const withFilings = [...data.quarters]
          .reverse()
          .filter((q) => q.filing_url);
        return (
          <section>
            <header className="flex items-baseline justify-between mb-2">
              <h2 className="text-base font-bold tracking-tight">Exchange filings</h2>
              <span className="text-[10px] uppercase tracking-wide text-core-muted">
                {withFilings.length} filing{withFilings.length !== 1 ? "s" : ""}
              </span>
            </header>
            {withFilings.length === 0 ? (
              <div className="card p-8 text-sm text-core-muted">No filing PDFs linked yet.</div>
            ) : (
              <div className="card divide-y divide-core-line">
                {withFilings.map((q) => (
                  <div key={q.id} className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-core-surface transition-colors">
                    <div>
                      <div className="font-semibold text-sm">{q.quarter_label}</div>
                      <div className="text-[11px] text-core-muted tabular-nums mt-0.5">
                        {formatDate(q.quarter_end_date)} · <SourceChip source={q.source} quality={q.data_quality_status} />
                      </div>
                    </div>
                    <PdfLink
                      url={q.filing_url}
                      label="View filing"
                      ticker={data.company.ticker}
                      companyName={data.company.company_name}
                      source="company_filings_tab"
                    />
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })()}
    </div>
  );
}

function KPI({ label, value, sub }: { label: string; value: string; sub?: React.ReactNode }) {
  return (
    <div className="px-4 py-3 md:px-5 md:py-4">
      <div className="text-[10px] uppercase tracking-[0.14em] text-core-muted">{label}</div>
      <div className="mt-1.5 text-xl md:text-2xl font-bold tabular-nums tracking-tightest leading-none">
        {value}
      </div>
      {sub ? <div className="mt-2 text-[11px]">{sub}</div> : null}
    </div>
  );
}

// One of the three stats (high / low / volume) shown beside the trading
// price. Tight label + value, tabular-nums so they align vertically
// across rows regardless of digit count.
function PriceStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 text-right">
      <div className="text-[9px] uppercase tracking-[0.14em] text-core-muted whitespace-nowrap">
        {label}
      </div>
      <div className="mt-1 tabular-nums font-semibold text-sm whitespace-nowrap">
        {value}
      </div>
    </div>
  );
}

function formatVolume(v: number): string {
  if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `${(v / 1e5).toFixed(1)} L`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)} K`;
  return String(v);
}

function AboutField({ label, value, mono }: { label: string; value: string | null; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-[0.14em] text-core-muted">{label}</dt>
      <dd className={`mt-0.5 text-sm text-core-ink font-medium ${mono ? "tabular-nums" : ""} truncate`}>
        {value && value.trim().length > 0 ? value : "—"}
      </dd>
    </div>
  );
}
