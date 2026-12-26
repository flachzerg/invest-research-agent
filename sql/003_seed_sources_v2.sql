-- 003_seed_sources_v2.sql: Add Meta Engineering, SemiAnalysis, and expanded YouTube channel catalog

INSERT INTO sources (source_type, name, url, publisher_group, credibility_tier, role_label, config, enabled)
VALUES
  ('rss', 'Meta Engineering Blog', 'https://engineering.fb.com/feed/', 'meta_official', 2, '本人公开发言/官方博客', '{"company_tickers":["META"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'SemiAnalysis Newsletter', 'https://www.semianalysis.com/feed', 'semianalysis', 3, '行业研究/深度专栏', '{"company_tickers":["NVDA","TSM","MSFT","META","GOOGL","OPENAI"],"kind":"research_blog"}'::jsonb, true),
  ('youtube', 'YouTube Official & Tech Channels', 'https://www.youtube.com/feeds/videos.xml', 'youtube_channels', 2, '视频访谈/频道字幕', '{"channels":[{"name":"NVIDIA","channelId":"UCHuiy8bXnmK5nisYHUd1J5g","tickers":["NVDA"]},{"name":"OpenAI","channelId":"UCXZCJLdBC09xxGZ6gcdrc6A","tickers":["OPENAI"]},{"name":"Google DeepMind","channelId":"UCP7jMXSY2xbc3KCAE0MHQ-A","tickers":["GOOGL"]},{"name":"Microsoft Developer","channelId":"UCsMica-v34Irf9KVTh6xx-g","tickers":["MSFT"]},{"name":"Dwarkesh Patel","channelId":"UCXl4i9dYBrFOabk0xGmbkRA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"]},{"name":"Lex Fridman","channelId":"UCSHZKyawb77ixDdsGog4iWA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"]}]}'::jsonb, true),
  ('arxiv', 'arXiv Research Papers', 'https://export.arxiv.org/api/query', 'arxiv_org', 2, '论文与研究者单位变动', '{"max_results":8}'::jsonb, true)
ON CONFLICT (source_type, name) DO UPDATE SET
  url = EXCLUDED.url,
  config = EXCLUDED.config,
  enabled = EXCLUDED.enabled;
