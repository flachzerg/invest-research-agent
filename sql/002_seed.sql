-- 002_seed.sql: Baseline 6 companies, core + extension source catalog, and initial semantic memory

INSERT INTO companies (ticker, name, aliases, is_public, sector_tags, cik)
VALUES
  ('NVDA', 'NVIDIA Corporation', '["NVIDIA", "Nvidia", "NVDA", "Jensen Huang", "Blackwell", "Hopper", "CUDA"]'::jsonb, true, '["semiconductors", "ai-infrastructure", "gpu"]'::jsonb, '0001045810'),
  ('MSFT', 'Microsoft Corporation', '["Microsoft", "MSFT", "Satya Nadella", "Azure", "Copilot"]'::jsonb, true, '["cloud", "enterprise-software", "ai"]'::jsonb, '0000789019'),
  ('META', 'Meta Platforms, Inc.', '["Meta", "Meta Platforms", "Facebook", "META", "Mark Zuckerberg", "Llama"]'::jsonb, true, '["social", "ads", "ai"]'::jsonb, '0001326801'),
  ('GOOGL', 'Alphabet Inc.', '["Alphabet", "Google", "GOOGL", "GOOG", "DeepMind", "Gemini", "Sundar Pichai"]'::jsonb, true, '["search", "cloud", "ai"]'::jsonb, '0001652044'),
  ('TSM', 'Taiwan Semiconductor Manufacturing Company', '["TSMC", "TSM", "Taiwan Semiconductor", "CoWoS"]'::jsonb, true, '["semiconductors", "foundry"]'::jsonb, '0001046179'),
  ('OPENAI', 'OpenAI', '["OpenAI", "ChatGPT", "Sam Altman", "GPT-4", "GPT-5", "GPT-6", "o1", "o3", "Sora"]'::jsonb, false, '["foundation-models", "ai-lab", "private"]'::jsonb, NULL)
ON CONFLICT (ticker) DO NOTHING;

INSERT INTO sources (source_type, name, url, publisher_group, credibility_tier, role_label, config, enabled)
VALUES
  ('sec_edgar', 'SEC EDGAR', 'https://data.sec.gov', 'sec_gov', 1, '官方事实', '{}'::jsonb, true),
  ('rss', 'NVIDIA Official Blog', 'https://blogs.nvidia.com/feed/', 'nvidia_official', 2, '本人公开发言/官方博客', '{"company_tickers":["NVDA"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'OpenAI News', 'https://openai.com/news/rss.xml', 'openai_official', 2, '本人公开发言/官方博客', '{"company_tickers":["OPENAI"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'Microsoft Official Blog', 'https://blogs.microsoft.com/feed/', 'microsoft_official', 2, '本人公开发言/官方博客', '{"company_tickers":["MSFT"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'Google DeepMind Blog', 'https://deepmind.google/blog/rss.xml', 'google_official', 2, '本人公开发言/官方博客', '{"company_tickers":["GOOGL"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'Meta Engineering Blog', 'https://engineering.fb.com/feed/', 'meta_official', 2, '本人公开发言/官方博客', '{"company_tickers":["META"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'SemiAnalysis Newsletter', 'https://www.semianalysis.com/feed', 'semianalysis', 3, '行业研究/深度专栏', '{"company_tickers":["NVDA","TSM","MSFT","META","GOOGL","OPENAI"],"kind":"research_blog"}'::jsonb, true),
  ('podcast', 'Dwarkesh Podcast', 'https://www.dwarkesh.com/feed', 'dwarkesh_podcast', 2, '深度播客/本人访谈', '{"company_tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"kind":"podcast"}'::jsonb, true),
  ('youtube', 'YouTube Official & Tech Channels', 'https://www.youtube.com/feeds/videos.xml', 'youtube_channels', 2, '视频访谈/频道字幕', '{"channels":[{"name":"NVIDIA","channelId":"UCHuiy8bXnmK5nisYHUd1J5g","tickers":["NVDA"],"official":true},{"name":"OpenAI","channelId":"UCXZCJLdBC09xxGZ6gcdrc6A","tickers":["OPENAI"],"official":true},{"name":"Google DeepMind","channelId":"UCP7jMXSY2xbc3KCAE0MHQ-A","tickers":["GOOGL"],"official":true},{"name":"Microsoft Developer","channelId":"UCsMica-v34Irf9KVTh6xx-g","tickers":["MSFT"],"official":true},{"name":"Dwarkesh Patel","channelId":"UCXl4i9dYBrFOabk0xGmbkRA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false},{"name":"Lex Fridman","channelId":"UCSHZKyawb77ixDdsGog4iWA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false}]}'::jsonb, true),
  ('twitter_x', 'Twitter/X Public Snapshots', 'https://x.com', 'x_public', 3, '公开动态/高管与行业帖子', '{"mode":"snapshot_or_opencli"}'::jsonb, true),
  ('hacker_news', 'Hacker News Algolia', 'https://hn.algolia.com/api/v1/search_by_date', 'ycombinator_hn', 4, '社区情绪/开发者反馈', '{"hits_per_page":20}'::jsonb, true),
  ('reddit', 'Reddit Tech Communities', 'https://www.reddit.com', 'reddit_public', 4, '散户与技术社区线索', '{"subreddits":["LocalLLaMA","MachineLearning","nvidia"]}'::jsonb, true),
  ('arxiv', 'arXiv Research Papers', 'https://export.arxiv.org/api/query', 'arxiv_org', 2, '论文与研究者单位变动', '{"max_results":8}'::jsonb, true)
ON CONFLICT (source_type, name) DO NOTHING;

INSERT INTO semantic_memory (scope, company_id, memory_key, memory_value, confidence, source_note, valid_from)
SELECT
  'company_aliases',
  c.id,
  'canonical_aliases',
  jsonb_build_object('ticker', c.ticker, 'name', c.name, 'aliases', c.aliases),
  1.0,
  'Baseline company entity aliases seed',
  '1970-01-01T00:00:00Z'::timestamptz
FROM companies c
ON CONFLICT (scope, company_id, memory_key, valid_from) DO NOTHING;

INSERT INTO semantic_memory (scope, company_id, memory_key, memory_value, confidence, source_note, valid_from)
VALUES
  (
    'key_people',
    (SELECT id FROM companies WHERE ticker = 'NVDA'),
    'executives',
    '[{"name":"Jensen Huang","role":"CEO & Founder"},{"name":"Colette Kress","role":"CFO"}]'::jsonb,
    1.0,
    'Baseline leadership map',
    '1970-01-01T00:00:00Z'::timestamptz
  ),
  (
    'key_people',
    (SELECT id FROM companies WHERE ticker = 'OPENAI'),
    'executives',
    '[{"name":"Sam Altman","role":"CEO"},{"name":"Greg Brockman","role":"President"}]'::jsonb,
    1.0,
    'Baseline leadership map',
    '1970-01-01T00:00:00Z'::timestamptz
  ),
  (
    'key_people',
    (SELECT id FROM companies WHERE ticker = 'MSFT'),
    'executives',
    '[{"name":"Satya Nadella","role":"CEO"},{"name":"Amy Hood","role":"CFO"}]'::jsonb,
    1.0,
    'Baseline leadership map',
    '1970-01-01T00:00:00Z'::timestamptz
  ),
  (
    'key_people',
    (SELECT id FROM companies WHERE ticker = 'META'),
    'executives',
    '[{"name":"Mark Zuckerberg","role":"CEO & Founder"},{"name":"Susan Li","role":"CFO"}]'::jsonb,
    1.0,
    'Baseline leadership map',
    '1970-01-01T00:00:00Z'::timestamptz
  ),
  (
    'filter_rules',
    NULL,
    'community_rumor_policy',
    '{"min_hn_points_for_high_signal":50,"tier4_max_confidence":0.45,"require_corroboration_for_official_fact":true}'::jsonb,
    1.0,
    'Baseline signal quality policy',
    '1970-01-01T00:00:00Z'::timestamptz
  )
ON CONFLICT (scope, company_id, memory_key, valid_from) DO NOTHING;
