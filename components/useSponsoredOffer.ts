"use client";

// Picks the sponsored offer for the current page view. Every slot on the page shows the same one;
// when several match, it rotates on each visit (a counter in localStorage).
// Returns null until offers arrive, and when none are on.
import { useEffect, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";
import { pageKeyForPath } from "@/lib/ads/pages";

export type SponsoredOffer = { id: string; title: string; text: string; cta: string; note: string; url: string; direct?: boolean };

const REL = "sponsored nofollow noopener noreferrer";

// Link attributes for a card. A direct link (our own ad) must not be turned into an affiliate
// redirect by the Cuelinks script in app/layout.tsx. That script rewrites href on mousedown and
// click; these handlers run just after it and put the real address back.
export function sponsoredLink(o: SponsoredOffer) {
  const restore = o.direct ? (e: MouseEvent<HTMLAnchorElement>) => { e.currentTarget.href = o.url; } : undefined;
  return { href: o.url, target: "_blank", rel: REL, onMouseDown: restore, onClick: restore };
}

async function choose(page: string): Promise<SponsoredOffer | null> {
  const r = await fetch(`/api/ads?page=${encodeURIComponent(page)}`);
  const j = r.ok ? await r.json() : { offers: [] };
  const list: SponsoredOffer[] = (Array.isArray(j.offers) ? j.offers : []).filter((o: SponsoredOffer) => o && typeof o.url === "string" && /^https:\/\//.test(o.url) && o.title && o.text && o.cta);
  if (!list.length) return null;
  let n = 0;
  if (list.length > 1) {
    try {
      const k = "core-promo-n:" + page;
      n = (parseInt(localStorage.getItem(k) || "0", 10) || 0) + 1;
      localStorage.setItem(k, String(n));
    } catch { n = Math.floor(Math.random() * 1000); }
  }
  return list[n % list.length];
}

// The choice shared by the slots that are on screen now.
let shared: { path: string; users: number; pick: Promise<SponsoredOffer | null> } | null = null;

export function useSponsoredOffer(): SponsoredOffer | null {
  const pathname = usePathname() || "/";
  const page = pageKeyForPath(pathname);
  const [card, setCard] = useState<SponsoredOffer | null>(null);

  useEffect(() => {
    setCard(null);
    if (!page) return;
    if (!shared || shared.path !== pathname) shared = { path: pathname, users: 0, pick: choose(page).catch(() => null) };
    const mine = shared;
    mine.users++;
    let gone = false;
    mine.pick.then((c) => { if (!gone) setCard(c); });
    return () => {
      gone = true;
      mine.users--;
      // Forget the choice once no slot is left, so the next visit picks again.
      setTimeout(() => { if (mine.users === 0 && shared === mine) shared = null; }, 0);
    };
  }, [pathname, page]);

  return card;
}
