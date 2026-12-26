import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { queryFinancialTrends, verifyQuoteInChunk } from "../data-engine/storage/queries.js";
import type { ValuationModelResult } from "../tools/valuation.js";
import { parseReportMarkdown } from "./parser.js";

export interface BlockedSample {
  category:
    | "empty_report"
    | "uncited_claim"
    | "invalid_citation"
    | "unverified_quote"
    | "numeric_mismatch"
    | "tier_violation";
  lineNumber: number;
  excerpt: string;
  reason: string;
}

export interface VerificationSummary {
  reportId: number;
  verificationLogId: number;
  verificationStatus: "passed" | "passed_with_warnings" | "failed";
  totalClaims: number;
  citedClaims: number;
  citationCoverage: number;
  totalQuotes: number;
  verifiedQuotes: number;
  quotePassRate: number;
  totalNumbers: number;
  verifiedNumbers: number;
  numericPassRate: number;
  tierViolations: number;
  blockedSamples: BlockedSample[];
  finalMarkdown: string;
  reportPath: string | null;
}

interface ResolvedChunkMeta {
  chunkId: number;
  sourceName: string;
  sourceType: string;
  credibilityTier: number;
  publishedAt: string;
  locationRef: string;
  url: string;
}

interface ResolvedFinMeta {
  metricId: number;
  metricName: string;
  fiscalPeriod: string;
  periodType: string;
  disclosedAt: string;
  value: number;
  unit: string;
  xbrlTag: string | null;
  sourceUrl: string | null;
}

function describeFinancialProvenance(xbrlTag: string | null): { tier: 1 | 3; label: string } {
  const tag = (xbrlTag ?? "").toLowerCase();
  const isYahoo = tag.includes("yahoo-finance");
  const isDerived = tag.startsWith("derived");
  if (isYahoo) {
    return {
      tier: 3,
      label: isDerived ? "Yahoo Finance Fallback (Derived)" : "Yahoo Finance Fallback",
    };
  }
  return {
    tier: 1,
    label: isDerived ? "SEC EDGAR XBRL (Derived)" : "SEC EDGAR XBRL",
  };
}

function numbersMatchWithinTolerance(reported: number, reference: number, isPercent: boolean): boolean {
  if (!Number.isFinite(reported) || !Number.isFinite(reference)) return false;
  if (isPercent) {
    const diffDirect = Math.abs(reported - reference);
    if (diffDirect <= 0.05 || (reference !== 0 && diffDirect / Math.abs(reference) <= 0.005)) return true;
    const scaled = reference * 100;
    const diffScaled = Math.abs(reported - scaled);
    return diffScaled <= 0.05 || (scaled !== 0 && diffScaled / Math.abs(scaled) <= 0.005);
  }
  if (reference === 0) return Math.abs(reported) < 1e-6;
  return Math.abs(reported - reference) / Math.abs(reference) <= 0.005;
}

function collectValuationRefNumbers(valuations: ValuationModelResult[]) {
  const absolute: number[] = [];
  const percent: number[] = [];
  const availableCases = new Set<"bull" | "base" | "bear">();

  for (const v of valuations) {
    absolute.push(v.baseRevenue, v.netCash);
    if (v.shareCount) absolute.push(v.shareCount);
    for (const c of ["bull", "base", "bear"] as const) {
      const s = v.scenarios?.[c];
      if (!s) continue;
      availableCases.add(c);
      absolute.push(
        s.projectedRevenue,
        s.projectedFcf,
        s.impliedEvByRevenue,
        s.impliedEvByFcf,
        s.blendedEnterpriseValue,
        s.impliedEquityValue,
        s.assumptions.evToRevenueMultiple,
        s.assumptions.evToFcfMultiple,
      );
      if (s.impliedPricePerShare !== null) absolute.push(s.impliedPricePerShare);
      percent.push(
        s.assumptions.revenueGrowthRate,
        s.assumptions.revenueGrowthRate * 100,
        s.assumptions.fcfMargin,
        s.assumptions.fcfMargin * 100,
      );
    }
  }
  return { absolute, percent, availableCases };
}

export function toPortableReportPath(filePath: string, cwd = process.cwd()): string | null {
  const root = path.resolve(cwd);
  const abs = path.resolve(root, filePath);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}

export async function verifyAndFinalizeReport(
  pool: Pool,
  options: { reportId: number; outputPath?: string; persistedReportPath?: string | null },
): Promise<VerificationSummary> {
  const reportRes = await pool.query<{
    id: string;
    company_id: string;
    ticker: string;
    as_of_date: string;
    markdown_content: string;
    report_path: string | null;
  }>(
    `SELECT r.id, r.company_id, c.ticker, r.as_of_date::text AS as_of_date, r.markdown_content, r.report_path
     FROM reports r JOIN companies c ON c.id = r.company_id WHERE r.id = $1`,
    [options.reportId],
  );
  const reportRow = reportRes.rows[0];
  if (!reportRow) throw new Error(`Report id=${options.reportId} not found.`);

  const companyId = Number(reportRow.company_id);
  const asOfDate = new Date(reportRow.as_of_date);
  const parsed = parseReportMarkdown(reportRow.markdown_content);

  const allEvIds = new Set<number>();
  const allFinIds = new Set<number>();
  for (const claim of parsed.claims) {
    for (const c of claim.citations) {
      if (c.kind === "ev" && c.id !== null) allEvIds.add(c.id);
      if (c.kind === "fin" && c.id !== null) allFinIds.add(c.id);
    }
  }

  const validChunks = new Map<number, ResolvedChunkMeta>();
  if (allEvIds.size > 0) {
    const chunkRes = await pool.query<{
      chunk_id: string;
      source_name: string;
      source_type: string;
      credibility_tier: number;
      published_at: string;
      location_ref: string;
      url: string;
    }>(
      `SELECT ec.id AS chunk_id, s.name AS source_name, s.source_type,
              s.credibility_tier, r.published_at::text AS published_at, ec.location_ref, r.url
       FROM evidence_chunks ec
       JOIN raw_items r ON r.id = ec.raw_item_id
       JOIN sources s ON s.id = r.source_id
       WHERE ec.id = ANY($1::bigint[]) AND r.published_at <= $2::timestamptz`,
      [Array.from(allEvIds), asOfDate.toISOString()],
    );
    for (const r of chunkRes.rows) {
      validChunks.set(Number(r.chunk_id), {
        chunkId: Number(r.chunk_id),
        sourceName: r.source_name,
        sourceType: r.source_type,
        credibilityTier: r.credibility_tier,
        publishedAt: new Date(r.published_at).toISOString(),
        locationRef: r.location_ref,
        url: r.url,
      });
    }
  }

  const validFins = new Map<number, ResolvedFinMeta>();
  const finTrends = await queryFinancialTrends(pool, { ticker: reportRow.ticker, asOfDate, limit: 200 });
  for (const fm of finTrends.metrics) {
    validFins.set(fm.metricId, {
      metricId: fm.metricId,
      metricName: fm.metricName,
      fiscalPeriod: fm.fiscalPeriod,
      periodType: fm.periodType,
      disclosedAt: fm.disclosedAt,
      value: fm.value,
      unit: fm.unit,
      xbrlTag: fm.xbrlTag,
      sourceUrl: fm.sourceUrl,
    });
  }
  if (allFinIds.size > 0) {
    const extra = await pool.query<{
      id: string;
      metric_name: string;
      fiscal_period: string;
      period_type: string;
      disclosed_at: string;
      value: string;
      unit: string;
      xbrl_tag: string | null;
      source_url: string | null;
    }>(
      `SELECT id, metric_name, fiscal_period, period_type, disclosed_at::text AS disclosed_at,
              value::text AS value, unit, xbrl_tag, source_url
       FROM financial_metrics
       WHERE id = ANY($1::bigint[]) AND company_id = $2 AND disclosed_at <= $3::timestamptz`,
      [Array.from(allFinIds), companyId, asOfDate.toISOString()],
    );
    for (const r of extra.rows) {
      const id = Number(r.id);
      if (!validFins.has(id)) {
        validFins.set(id, {
          metricId: id,
          metricName: r.metric_name,
          fiscalPeriod: r.fiscal_period,
          periodType: r.period_type,
          disclosedAt: new Date(r.disclosed_at).toISOString(),
          value: Number(r.value),
          unit: r.unit,
          xbrlTag: r.xbrl_tag,
          sourceUrl: r.source_url,
        });
      }
    }
  }

  const valTraceRes = await pool.query<{ structured_output: ValuationModelResult }>(
    `SELECT structured_output FROM tool_traces
     WHERE report_id = $1 AND tool_name = 'run_valuation_model' AND is_error = false AND structured_output IS NOT NULL`,
    [options.reportId],
  );
  const valRefs = collectValuationRefNumbers(valTraceRes.rows.map((r) => r.structured_output));

  const refAbsoluteNumbers = [...valRefs.absolute];
  const refPercentNumbers = [...valRefs.percent];
  for (const fm of finTrends.metrics) {
    if (fm.unit === "percent") refPercentNumbers.push(fm.value);
    else refAbsoluteNumbers.push(fm.value);
    if (fm.yoyPct !== null) refPercentNumbers.push(fm.yoyPct);
    if (fm.qoqPct !== null) refPercentNumbers.push(fm.qoqPct);
  }
  for (const fm of validFins.values()) {
    if (fm.unit === "percent") refPercentNumbers.push(fm.value);
    else refAbsoluteNumbers.push(fm.value);
  }

  const blockedSamples: BlockedSample[] = [];
  const mutableLines = parsed.bodyMarkdown.split(/\r?\n/);

  let totalClaims = 0;
  let citedClaims = 0;
  let tierViolations = 0;

  for (const claim of parsed.claims) {
    if (claim.isAbstain) continue;
    totalClaims += 1;

    let validCitCount = 0;
    const validEvForClaim: ResolvedChunkMeta[] = [];
    let hasValidFinOrVal = false;

    for (const cit of claim.citations) {
      if (cit.kind === "ev" && cit.id !== null) {
        const resolved = validChunks.get(cit.id);
        if (resolved) {
          validCitCount += 1;
          validEvForClaim.push(resolved);
        } else {
          blockedSamples.push({
            category: "invalid_citation",
            lineNumber: claim.lineNumber,
            excerpt: claim.text.slice(0, 140),
            reason: `引用 ${cit.raw} 不存在或发布时间晚于 as_of_date`,
          });
        }
      } else if (cit.kind === "fin" && cit.id !== null) {
        if (validFins.has(cit.id)) {
          validCitCount += 1;
          hasValidFinOrVal = true;
        } else {
          blockedSamples.push({
            category: "invalid_citation",
            lineNumber: claim.lineNumber,
            excerpt: claim.text.slice(0, 140),
            reason: `财务引用 ${cit.raw} 不存在或披露时间晚于 as_of_date`,
          });
        }
      } else if (cit.kind === "val" && cit.valCase !== null) {
        if (valRefs.availableCases.has(cit.valCase)) {
          validCitCount += 1;
          hasValidFinOrVal = true;
        } else {
          blockedSamples.push({
            category: "invalid_citation",
            lineNumber: claim.lineNumber,
            excerpt: claim.text.slice(0, 140),
            reason: `估值引用 ${cit.raw} 缺少本轮 run_valuation_model trace`,
          });
        }
      }
    }

    if (validCitCount > 0) citedClaims += 1;
    else {
      blockedSamples.push({
        category: "uncited_claim",
        lineNumber: claim.lineNumber,
        excerpt: claim.text.slice(0, 140),
        reason: "事实陈述缺少有效证据引用标记 ([ev:<id>] / [fin:<id>] / [val:<case>])",
      });
    }

    if (
      claim.tierTags.includes("事实-官方披露") &&
      !hasValidFinOrVal &&
      validEvForClaim.length > 0 &&
      validEvForClaim.every((c) => c.credibilityTier === 4)
    ) {
      tierViolations += 1;
      blockedSamples.push({
        category: "tier_violation",
        lineNumber: claim.lineNumber,
        excerpt: claim.text.slice(0, 140),
        reason: "仅由 Tier 4 社区来源支撑的论断已降级为 [未证实线索-仅社区来源]",
      });
      const idx = claim.lineNumber - 1;
      if (mutableLines[idx] !== undefined) {
        mutableLines[idx] = mutableLines[idx]!.replace(/\[事实-官方披露\]/g, "[未证实线索-仅社区来源]");
      }
    }
  }

  const quoteDetails: unknown[] = [];
  let totalQuotes = 0;
  let verifiedQuotes = 0;

  for (const q of parsed.quotes) {
    totalQuotes += 1;
    let matched = false;
    let matchedChunkId: number | null = null;
    let matchStart: number | null = null;
    let matchEnd: number | null = null;
    let lastReason = "No matching chunk";

    for (const chunkId of q.evChunkIds) {
      const res = await verifyQuoteInChunk(pool, { chunkId, quoteText: q.quoteText, asOfDate });
      if (res.verified) {
        matched = true;
        matchedChunkId = chunkId;
        matchStart = res.matchStartInChunk;
        matchEnd = res.matchEndInChunk;
        lastReason = res.reason;
        break;
      }
      lastReason = res.reason;
    }

    quoteDetails.push({ lineNumber: q.lineNumber, quoteText: q.quoteText, evChunkIds: q.evChunkIds, verified: matched, matchedChunkId, matchStart, matchEnd, reason: lastReason });
    if (matched) verifiedQuotes += 1;
    else {
      blockedSamples.push({
        category: "unverified_quote",
        lineNumber: q.lineNumber,
        excerpt: q.rawMatch.slice(0, 140),
        reason: `引语未在引用片段 [ev:${q.evChunkIds.join(",")}] 切片内逐字匹配：${lastReason}`,
      });
      const idx = q.lineNumber - 1;
      if (mutableLines[idx] !== undefined) {
        mutableLines[idx] = mutableLines[idx]!.split(q.rawMatch).join("[已拦截未核实引语 — 见自查表]");
      }
    }
  }

  const numericDetails: unknown[] = [];
  let totalNumbers = 0;
  let verifiedNumbers = 0;

  for (const nm of parsed.numericMentions) {
    totalNumbers += 1;
    const poolNums = nm.isPercent ? refPercentNumbers : refAbsoluteNumbers;
    const matched = poolNums.some((ref) => numbersMatchWithinTolerance(nm.value, ref, nm.isPercent));
    numericDetails.push({ lineNumber: nm.lineNumber, rawText: nm.rawText, value: nm.value, isPercent: nm.isPercent, verified: matched });
    if (matched) verifiedNumbers += 1;
    else {
      blockedSamples.push({
        category: "numeric_mismatch",
        lineNumber: nm.lineNumber,
        excerpt: `${nm.rawText} (${nm.lineText.slice(0, 90)})`,
        reason: "财务/估值数字未在 DB 指标或估值结构化输出中复算匹配（容差 <=0.5% / 0.05pp）",
      });
    }
  }

  // Require at least 1 verifiable non-abstain claim so empty or abstain-only stubs cannot game 100% passed.
  const isEmptyReport = parsed.bodyMarkdown.trim().length === 0 || totalClaims === 0;
  if (isEmptyReport) {
    blockedSamples.push({
      category: "empty_report",
      lineNumber: 1,
      excerpt: parsed.bodyMarkdown.trim().slice(0, 80) || "(empty body)",
      reason: "报告正文为空或缺少任何非拒答的可核查陈述，无法通过校验",
    });
  }

  const citationCoverage = isEmptyReport
    ? 0
    : totalClaims > 0
      ? Number((citedClaims / totalClaims).toFixed(4))
      : 1;
  const quotePassRate = totalQuotes > 0 ? Number((verifiedQuotes / totalQuotes).toFixed(4)) : 1;
  const numericPassRate = totalNumbers > 0 ? Number((verifiedNumbers / totalNumbers).toFixed(4)) : 1;

  const verificationStatus: "passed" | "passed_with_warnings" | "failed" =
    isEmptyReport
      ? "failed"
      : citationCoverage >= 0.85 && quotePassRate === 1 && numericPassRate >= 0.9 && tierViolations === 0
        ? "passed"
        : citationCoverage >= 0.5 && quotePassRate >= 0.5
          ? "passed_with_warnings"
          : "failed";

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const auditLines = [
    "",
    "---",
    "",
    "## 幻觉自查统计（Verifier Audit）",
    "",
    "| 核验维度 | 统计结果 | 说明 |",
    "| :--- | :--- | :--- |",
    `| 校验状态 | **${verificationStatus}** | 截止时间 \`${asOfDate.toISOString()}\` |`,
    `| 事实论断出处覆盖率 | ${citedClaims}/${totalClaims} (${pct(citationCoverage)}) | 校验 \`[ev:*]\` / \`[fin:*]\` / \`[val:*]\` 有效性与 \`as_of_date\` |`,
    `| 直接引语逐字核验通过率 | ${verifiedQuotes}/${totalQuotes} (${pct(quotePassRate)}) | 限定引用片段 \`[char_start, char_end)\` 内 Unicode 空白归一化匹配 |`,
    `| 财务/估值数字复算通过率 | ${verifiedNumbers}/${totalNumbers} (${pct(numericPassRate)}) | 对齐 \`financial_metrics\`、SQL 同比环比与估值 trace |`,
    `| 证据分级违规拦截数 | ${tierViolations} | Tier 4 社区来源降级保护 |`,
    "",
  ];
  if (blockedSamples.length > 0) {
    auditLines.push("### 被拦截与告警样例", "");
    for (const s of blockedSamples.slice(0, 20)) {
      auditLines.push(`- **[${s.category} L${s.lineNumber}]** ${s.reason} — \`${s.excerpt}\``);
    }
    auditLines.push("");
  }

  const appendixLines = ["## 证据附录（Evidence Appendix）", ""];
  if (validChunks.size === 0 && validFins.size === 0) {
    appendixLines.push("- 暂无已解析的数据库引用条目。");
  } else {
    for (const ev of Array.from(validChunks.values()).sort((a, b) => a.chunkId - b.chunkId)) {
      appendixLines.push(
        `- \`[ev:${ev.chunkId}]\` (Tier ${ev.credibilityTier}) [${ev.sourceName}, ${ev.publishedAt.slice(0, 10)}, ${ev.locationRef}](${ev.url})`,
      );
    }
    for (const finId of Array.from(allFinIds).sort((a, b) => a - b)) {
      const fm = validFins.get(finId);
      if (!fm) continue;
      const prov = describeFinancialProvenance(fm.xbrlTag);
      const tagNote = fm.xbrlTag ? `, \`${fm.xbrlTag}\`` : "";
      const link = fm.sourceUrl
        ? `[${prov.label} (${fm.metricName} ${fm.fiscalPeriod}), ${fm.disclosedAt.slice(0, 10)}, ${fm.periodType}](${fm.sourceUrl})`
        : `${prov.label} (${fm.metricName} ${fm.fiscalPeriod}, ${fm.disclosedAt.slice(0, 10)}, ${fm.periodType})`;
      appendixLines.push(`- \`[fin:${fm.metricId}]\` (Tier ${prov.tier}) ${link} — \`${fm.value} ${fm.unit}\`${tagNote}`);
    }
  }

  const finalMarkdown = `${mutableLines.join("\n").trim()}\n${auditLines.join("\n")}\n${appendixLines.join("\n")}\n`;
  const fsWritePath = options.outputPath
    ? path.resolve(process.cwd(), options.outputPath)
    : reportRow.report_path
      ? path.isAbsolute(reportRow.report_path)
        ? reportRow.report_path
        : path.resolve(process.cwd(), reportRow.report_path)
      : null;

  if (fsWritePath) {
    await mkdir(path.dirname(fsWritePath), { recursive: true });
    await writeFile(fsWritePath, finalMarkdown, "utf8");
  }

  // Keep reports.report_path portable (workspace-relative POSIX path) and never overwrite it with
  // a machine-specific absolute path (e.g., os.tmpdir() outputs or resolved cwd paths).
  const dbReportPath =
    options.persistedReportPath !== undefined
      ? options.persistedReportPath === null
        ? null
        : toPortableReportPath(options.persistedReportPath)
      : options.outputPath
        ? toPortableReportPath(options.outputPath)
        : reportRow.report_path
          ? (toPortableReportPath(reportRow.report_path) ?? reportRow.report_path)
          : null;

  await pool.query(
    "UPDATE reports SET markdown_content = $2, report_path = COALESCE($3, report_path), verification_status = $4 WHERE id = $1",
    [options.reportId, finalMarkdown, dbReportPath, verificationStatus],
  );

  const logRes = await pool.query<{ id: string }>(
    `INSERT INTO verification_logs (
       report_id, total_claims, cited_claims, citation_coverage,
       total_quotes, verified_quotes, quote_pass_rate,
       total_numbers, verified_numbers, numeric_pass_rate,
       tier_violations, blocked_samples, details
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb)
     RETURNING id`,
    [
      options.reportId,
      totalClaims,
      citedClaims,
      citationCoverage,
      totalQuotes,
      verifiedQuotes,
      quotePassRate,
      totalNumbers,
      verifiedNumbers,
      numericPassRate,
      tierViolations,
      JSON.stringify(blockedSamples),
      JSON.stringify({ quotes: quoteDetails, numbers: numericDetails }),
    ],
  );

  return {
    reportId: options.reportId,
    verificationLogId: Number(logRes.rows[0]!.id),
    verificationStatus,
    totalClaims,
    citedClaims,
    citationCoverage,
    totalQuotes,
    verifiedQuotes,
    quotePassRate,
    totalNumbers,
    verifiedNumbers,
    numericPassRate,
    tierViolations,
    blockedSamples,
    finalMarkdown,
    reportPath: dbReportPath ?? reportRow.report_path ?? null,
  };
}
