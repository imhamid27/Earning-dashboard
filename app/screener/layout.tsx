import type { Metadata } from "next";
import { canonical, buildBreadcrumbLd, SOCIAL_CARD_DEFAULTS } from "@/lib/seo";
import { getActiveQuarter } from "@/lib/getActiveQuarter";
import { siteUrl } from "@/lib/site";
import JsonLd from "@/components/JsonLd";

const URL_PATH = "/screener";

export async function generateMetadata(): Promise<Metadata> {
  const q = await getActiveQuarter();
  return {
    title: `Earnings Screener ${q} — Filter Indian Stocks by Revenue & Profit Growth`,
    description: `Screen Indian listed companies by revenue growth, profit growth, net margin, sector and market cap for ${q}. All data from official NSE and BSE filings.`,
    alternates: { canonical: canonical(URL_PATH) },
    openGraph: {
      ...SOCIAL_CARD_DEFAULTS,
      title: `Earnings Screener ${q} — India`,
      description: `Filter Indian companies by revenue growth, profit growth and net margin for ${q}.`,
      url: canonical(URL_PATH),
    },
    twitter: {
      card: "summary_large_image",
      title: `Earnings Screener ${q} — India`,
      description: `Filter by revenue growth, profit and margin for ${q}.`,
    },
    robots: { index: true, follow: true },
  };
}

export default async function ScreenerLayout({ children }: { children: React.ReactNode }) {
  const q = await getActiveQuarter();
  const base = siteUrl();
  const url = canonical(URL_PATH);

  const breadcrumbLd = buildBreadcrumbLd([
    { name: "Dashboard", url: `${base}/` },
    { name: "Screener", url },
  ]);

  const collectionLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": `${url}#collection`,
    name: `Earnings Screener — ${q}`,
    description: `Filter Indian listed companies by revenue growth, profit growth and net margin for ${q}.`,
    url,
    isPartOf: { "@id": `${base}/#website` },
    inLanguage: "en-IN",
  };

  return (
    <>
      <JsonLd data={breadcrumbLd} />
      <JsonLd data={collectionLd} />
      {children}
    </>
  );
}
