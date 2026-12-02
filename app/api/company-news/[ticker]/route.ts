import { NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase";
import { jsonOk, jsonError, cleanTicker } from "@/lib/api";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ ticker: string }> }
) {
  const { ticker: rawTicker } = await params;
  const ticker = cleanTicker(decodeURIComponent(rawTicker));
  if (!ticker) return jsonError("invalid ticker", 400);

  const sb = supabaseServer();
  const { data, error } = await sb
    .from("company_news")
    .select("id,title,url,source_name,published_at,snippet,thumbnail_url")
    .eq("ticker", ticker)
    .order("published_at", { ascending: false, nullsFirst: false })
    .limit(20);

  if (error) return jsonError(error.message, 500);

  return jsonOk({ articles: data ?? [] }, { cache: "long" });
}
