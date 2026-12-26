import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { ContextCompiler } from "../src/modules/context-builder/compiler.js";
import { runMigrations } from "../src/modules/data-engine/storage/migrate.js";
import { createPool } from "../src/modules/data-engine/storage/pool.js";
import {
  getCompanyByTicker,
  getPeopleChanges,
  getSignals,
  queryFinancialTrends,
  searchEvidence,
} from "../src/modules/data-engine/storage/queries.js";
import { MemoryService, saveEpisodicSnapshot, saveSemanticRule } from "../src/modules/memory/index.js";
import { verifyAndFinalizeReport } from "../src/modules/verifier/verifier.js";

const cfg = loadConfig();
const pool = createPool(cfg.databaseUrl);

describe("Point-in-Time Anti-Leakage Isolation (T1 < T2)", () => {
  const T1 = new Date("2025-06-30T23:59:59.999Z");
  const T2 = new Date("2025-09-15T12:00:00.000Z");
  let msftId = 0;
  let t2ChunkId = 0;

  beforeAll(async () => {
    await runMigrations(pool);
    const msft = await getCompanyByTicker(pool, "MSFT");
    if (!msft) throw new Error("MSFT seed missing");
    msftId = msft.id;

    const src = await pool.query<{ id: string }>("SELECT id FROM sources WHERE source_type = 'rss' LIMIT 1");
    const sourceId = Number(src.rows[0]!.id);

    // Insert T2 future raw_item + evidence_chunk
    const rawRes = await pool.query<{ id: string }>(
      `INSERT INTO raw_items (source_id, external_id, content_hash, url, title, published_at, body_text)
       VALUES ($1, 'leak-test-t2', 'leak-hash-t2', 'https://example.com/leak-t2', 'Future T2 Release', $2::timestamptz,
               'Microsoft Azure Q1 2026 future secret milestone exceeded expectations.')
       ON CONFLICT (content_hash) DO UPDATE SET title = EXCLUDED.title
       RETURNING id`,
      [sourceId, T2.toISOString()],
    );
    const rawId = Number(rawRes.rows[0]!.id);

    await pool.query("DELETE FROM evidence_chunks WHERE raw_item_id = $1", [rawId]);
    const chRes = await pool.query<{ id: string }>(
      `INSERT INTO evidence_chunks (raw_item_id, company_id, location_ref, char_start, char_end, quote_text)
       VALUES ($1, $2, 'para:1', 0, 68, 'Microsoft Azure Q1 2026 future secret milestone exceeded expectations.')
       RETURNING id`,
      [rawId, msftId],
    );
    t2ChunkId = Number(chRes.rows[0]!.id);

    // Insert T2 future financial metric
    await pool.query(
      `INSERT INTO financial_metrics (company_id, metric_name, period_type, fiscal_period, period_start, period_end,
                                      filed_date, disclosed_at, value, unit, accession_no)
       VALUES ($1, 'revenue', 'QTD', '2025-Q4-LEAK', '2025-07-01', '2025-09-30', '2025-09-15', $2::timestamptz, 77700000000, 'USD', 'LEAK-ACC-T2')
       ON CONFLICT DO NOTHING`,
      [msftId, T2.toISOString()],
    );

    // Insert T2 future people change
    await pool.query("DELETE FROM people_timeline WHERE person_name = 'Future Executive T2'");
    await pool.query(
      `INSERT INTO people_timeline (company_id, person_name, role, change_type, disclosed_at, evidence_tier, summary)
       VALUES ($1, 'Future Executive T2', 'EVP Cloud', 'joined', $2::timestamptz, 1, 'Joined at T2')
       ON CONFLICT DO NOTHING`,
      [msftId, T2.toISOString()],
    );

    // Insert T2 future signal
    await pool.query(
      `INSERT INTO signals (signal_key, company_id, signal_type, as_of_date, event_window_start, event_window_end,
                            independent_source_count, source_types, best_credibility_tier, confidence,
                            what_happened, why_follow_up, counter_evidence, evidence_refs)
       VALUES ('leak-sig-t2', $1, 'attention_spike', $2::timestamptz, $2::timestamptz, $2::timestamptz,
               1, '["rss"]'::jsonb, 1, 0.85, 'Future T2 spike', 'Future followup', 'None', '[]'::jsonb)
       ON CONFLICT (signal_key) DO NOTHING`,
      [msftId, T2.toISOString()],
    );

    // Insert T2 future episodic & semantic memory
    await saveEpisodicSnapshot(pool, {
      companyId: msftId,
      reportId: null,
      asOfDate: T2,
      thesisSummary: "Future T2 thesis must stay invisible at T1",
      keyHypotheses: ["T2 secret hypothesis"],
      watchedSignals: ["attention_spike"],
    });
    await saveSemanticRule(pool, {
      companyId: msftId,
      scope: "filter_rules",
      memoryKey: "future_rule_t2",
      memoryValue: { note: "T2 only rule" },
      validFrom: T2,
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("blocks all T2 facts, memories, signals, and citations when querying at T1", async () => {
    const [fins, evs, people, sigs, mem] = await Promise.all([
      queryFinancialTrends(pool, { ticker: "MSFT", asOfDate: T1 }),
      searchEvidence(pool, { ticker: "MSFT", asOfDate: T1 }),
      getPeopleChanges(pool, { ticker: "MSFT", asOfDate: T1 }),
      getSignals(pool, { ticker: "MSFT", asOfDate: T1 }),
      new MemoryService(pool).loadIsolated(msftId, T1),
    ]);

    expect(fins.metrics.some((m) => m.fiscalPeriod === "2025-Q4-LEAK")).toBe(false);
    expect(evs.some((e) => e.chunkId === t2ChunkId)).toBe(false);
    expect(people.some((p) => p.personName === "Future Executive T2")).toBe(false);
    expect(sigs.some((s) => s.signalKey === "leak-sig-t2")).toBe(false);
    expect(mem.episodic.some((e) => e.thesisSummary.includes("Future T2 thesis"))).toBe(false);
    expect(mem.semantic.some((s) => s.memoryKey === "future_rule_t2")).toBe(false);

    // ContextCompiler also strictly isolates T1
    const msft = (await getCompanyByTicker(pool, "MSFT"))!;
    const pkg = await new ContextCompiler(pool).compile({
      runId: "11111111-1111-4111-8111-111111111111",
      company: msft,
      asOfDate: T1,
    });
    expect(pkg.retainedEvidence.some((e) => e.chunkId === t2ChunkId)).toBe(false);
    expect(pkg.memorySection).not.toContain("Future T2 thesis");

    // Verifier rejects a T1 report attempting to cite T2 chunk
    const rpt = await pool.query<{ id: string }>(
      `INSERT INTO reports (company_id, as_of_date, model_id, prompt_version, markdown_content, verification_status)
       VALUES ($1, $2::timestamptz, 'test/probe', 'v2.0', $3, 'pending') RETURNING id`,
      [
        msftId,
        T1.toISOString(),
        `## 1. 摘要\n- [事实-官方披露] 引用未来信息 [ev:${t2ChunkId}]。`,
      ],
    );
    const verified = await verifyAndFinalizeReport(pool, { reportId: Number(rpt.rows[0]!.id) });
    expect(verified.blockedSamples.some((b) => b.category === "invalid_citation")).toBe(true);
    expect(verified.citationCoverage).toBe(0);
  });
});
