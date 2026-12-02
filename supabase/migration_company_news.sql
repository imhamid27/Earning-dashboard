-- company_news: SerpAPI Google News articles per company.
-- Populated by scripts/fetch_company_news.py.
-- Served by /api/company-news/[ticker].

CREATE TABLE IF NOT EXISTS company_news (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticker       text        NOT NULL,
  title        text        NOT NULL,
  url          text        NOT NULL,
  source_name  text,
  published_at date,
  snippet      text,
  thumbnail_url text,
  fetched_at   date        NOT NULL DEFAULT CURRENT_DATE,
  UNIQUE (ticker, url)
);

CREATE INDEX IF NOT EXISTS company_news_ticker_date
  ON company_news (ticker, published_at DESC NULLS LAST);

-- RLS: allow anon reads (dashboard reads without auth)
ALTER TABLE company_news ENABLE ROW LEVEL SECURITY;

CREATE POLICY "anon read" ON company_news
  FOR SELECT USING (true);
