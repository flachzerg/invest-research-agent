import "dotenv/config";

export interface AppConfig {
  databaseUrl: string;
  llmProvider: string;
  llmBaseUrl: string;
  llmModel: string;
  llmApiKey: string | undefined;
  llmReasoning: boolean;
  llmContextWindow: number;
  llmMaxTokens: number;
  maxContextChars: number;
  secUserAgent: string;
  webPort: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl =
    env.DATABASE_URL?.trim() || "postgresql://postgres:postgres@localhost:55432/invest_research";
  const llmProvider = env.LLM_PROVIDER?.trim() || "dashscope";
  const llmBaseUrl =
    env.LLM_BASE_URL?.trim() || "https://dashscope.aliyuncs.com/compatible-mode/v1";
  const llmModel = env.LLM_MODEL?.trim() || "deepseek-v4-pro";
  const llmApiKey =
    env.DASHSCOPE_API_KEY?.trim() || env.LLM_API_KEY?.trim() || env.OPENAI_API_KEY?.trim() || undefined;
  const llmReasoning =
    (env.LLM_REASONING ?? "false").toLowerCase() === "true" || /deepseek-r1/i.test(llmModel);
  const llmContextWindow = Number(env.LLM_CONTEXT_WINDOW || 65536);
  const llmMaxTokens = Number(env.LLM_MAX_TOKENS || 8192);
  const maxContextChars = Number(env.MAX_CONTEXT_CHARS || 80000);
  const secUserAgent =
    env.SEC_USER_AGENT?.trim() || "InvestResearchAgent/0.2 (research@example.com)";
  const webPort = Number(env.WEB_PORT || 3080);

  return {
    databaseUrl,
    llmProvider,
    llmBaseUrl,
    llmModel,
    llmApiKey,
    llmReasoning,
    llmContextWindow: Number.isFinite(llmContextWindow) && llmContextWindow > 0 ? llmContextWindow : 65536,
    llmMaxTokens: Number.isFinite(llmMaxTokens) && llmMaxTokens > 0 ? llmMaxTokens : 8192,
    maxContextChars: Number.isFinite(maxContextChars) && maxContextChars > 0 ? maxContextChars : 80000,
    secUserAgent,
    webPort: Number.isFinite(webPort) && webPort > 0 ? webPort : 3080,
  };
}

export function redactSecrets(input: string, secrets: Array<string | undefined>): string {
  let out = input;
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  out = out.replace(/sk-[a-zA-Z0-9_-]{8,}/g, "[REDACTED]");
  out = out.replace(/(postgresql:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi, "$1[REDACTED]$3");
  return out;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseUtcTimestamp(raw: string, mode: "as_of" | "since"): Date {
  const trimmed = raw.trim();
  if (DATE_ONLY_RE.test(trimmed)) {
    const suffix = mode === "as_of" ? "T23:59:59.999Z" : "T00:00:00.000Z";
    const d = new Date(`${trimmed}${suffix}`);
    if (Number.isNaN(d.getTime()) || !d.toISOString().startsWith(trimmed)) {
      throw new Error(`Invalid calendar date for --${mode === "as_of" ? "as-of" : "since"}: "${raw}"`);
    }
    return d;
  }
  if (ISO_TZ_RE.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) {
      throw new Error(`Invalid ISO-8601 timestamp: "${raw}"`);
    }
    return d;
  }
  throw new Error(
    `Invalid timestamp "${raw}". Supply YYYY-MM-DD or ISO-8601 with explicit timezone (Z or ±HH:MM).`,
  );
}
