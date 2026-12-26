-- 003_seed_sources_v2.sql: Non-destructive source catalog upgrade (preserves user config and enabled flags)

INSERT INTO sources (source_type, name, url, publisher_group, credibility_tier, role_label, config, enabled)
VALUES
  ('rss', 'Meta Engineering Blog', 'https://engineering.fb.com/feed/', 'meta_official', 2, '本人公开发言/官方博客', '{"company_tickers":["META"],"kind":"official_blog"}'::jsonb, true),
  ('rss', 'SemiAnalysis Newsletter', 'https://www.semianalysis.com/feed', 'semianalysis', 3, '行业研究/深度专栏', '{"company_tickers":["NVDA","TSM","MSFT","META","GOOGL","OPENAI"],"kind":"research_blog"}'::jsonb, true),
  ('youtube', 'YouTube Official & Tech Channels', 'https://www.youtube.com/feeds/videos.xml', 'youtube_channels', 2, '视频访谈/频道字幕', '{"channels":[{"name":"NVIDIA","channelId":"UCHuiy8bXnmK5nisYHUd1J5g","tickers":["NVDA"],"official":true},{"name":"OpenAI","channelId":"UCXZCJLdBC09xxGZ6gcdrc6A","tickers":["OPENAI"],"official":true},{"name":"Google DeepMind","channelId":"UCP7jMXSY2xbc3KCAE0MHQ-A","tickers":["GOOGL"],"official":true},{"name":"Microsoft Developer","channelId":"UCsMica-v34Irf9KVTh6xx-g","tickers":["MSFT"],"official":true},{"name":"Dwarkesh Patel","channelId":"UCXl4i9dYBrFOabk0xGmbkRA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false},{"name":"Lex Fridman","channelId":"UCSHZKyawb77ixDdsGog4iWA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false}]}'::jsonb, true),
  ('arxiv', 'arXiv Research Papers', 'https://export.arxiv.org/api/query', 'arxiv_org', 2, '论文与研究者单位变动', '{"max_results":8}'::jsonb, true)
ON CONFLICT (source_type, name) DO NOTHING;

-- Merge newly added default YouTube channels by channelId and backfill missing `official` flag
-- on known default official channels without overwriting explicit user `official: false` or enabled state.
UPDATE sources s
SET config = jsonb_set(
  s.config,
  '{channels}',
  (
    SELECT jsonb_agg(ch)
    FROM (
      SELECT
        CASE
          WHEN NOT (elem ? 'official')
            AND elem->>'channelId' IN (
              'UCHuiy8bXnmK5nisYHUd1J5g',
              'UCXZCJLdBC09xxGZ6gcdrc6A',
              'UCP7jMXSY2xbc3KCAE0MHQ-A',
              'UCsMica-v34Irf9KVTh6xx-g'
            )
          THEN elem || '{"official":true}'::jsonb
          ELSE elem
        END AS ch
      FROM jsonb_array_elements(COALESCE(s.config->'channels', '[]'::jsonb)) elem
      UNION ALL
      SELECT def AS ch
      FROM jsonb_array_elements(
        '[{"name":"NVIDIA","channelId":"UCHuiy8bXnmK5nisYHUd1J5g","tickers":["NVDA"],"official":true},{"name":"OpenAI","channelId":"UCXZCJLdBC09xxGZ6gcdrc6A","tickers":["OPENAI"],"official":true},{"name":"Google DeepMind","channelId":"UCP7jMXSY2xbc3KCAE0MHQ-A","tickers":["GOOGL"],"official":true},{"name":"Microsoft Developer","channelId":"UCsMica-v34Irf9KVTh6xx-g","tickers":["MSFT"],"official":true},{"name":"Dwarkesh Patel","channelId":"UCXl4i9dYBrFOabk0xGmbkRA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false},{"name":"Lex Fridman","channelId":"UCSHZKyawb77ixDdsGog4iWA","tickers":["NVDA","MSFT","META","GOOGL","TSM","OPENAI"],"official":false}]'::jsonb
      ) def
      WHERE NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(s.config->'channels', '[]'::jsonb)) existing
        WHERE existing->>'channelId' = def->>'channelId'
      )
    ) merged
  ),
  true
)
WHERE s.source_type = 'youtube' AND s.name = 'YouTube Official & Tech Channels';
