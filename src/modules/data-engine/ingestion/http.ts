export class HostRateLimiter {
  private readonly lastRequestByHost = new Map<string, number>();

  constructor(private readonly minIntervalMs: number) {}

  async waitForSlot(url: string): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    let host = "default";
    try {
      host = new URL(url).host;
    } catch {
      host = "default";
    }
    const now = Date.now();
    const last = this.lastRequestByHost.get(host) ?? 0;
    const waitMs = Math.max(0, last + this.minIntervalMs - now);
    this.lastRequestByHost.set(host, now + waitMs);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

export interface RetryFetchOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  rateLimiter?: HostRateLimiter;
  fetchImpl?: typeof fetch;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryFetchOptions = {},
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 300;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (options.rateLimiter) {
        await options.rateLimiter.waitForSlot(url);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = await fetchFn(url, {
          ...init,
          signal: init.signal ?? controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        if (attempt < maxRetries) {
          const retryAfter = res.headers.get("retry-after");
          const retrySec = retryAfter ? Number(retryAfter) : Number.NaN;
          const delayMs =
            Number.isFinite(retrySec) && retrySec > 0
              ? Math.min(retrySec * 1000, 10_000)
              : baseDelayMs * 2 ** attempt;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }
      }

      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** attempt));
        continue;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`HTTP request failed for ${url}: ${String(lastError)}`);
}
