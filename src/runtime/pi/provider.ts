import type { Api, Model } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { redactSecrets, type AppConfig } from "../../config.js";

export function assertLlmApiKey(cfg: AppConfig): string {
  if (!cfg.llmApiKey || cfg.llmApiKey.trim().length < 6) {
    throw new Error(
      `Missing LLM API key for provider "${cfg.llmProvider}". Set DASHSCOPE_API_KEY (or LLM_API_KEY) in .env before running report or chat commands.`,
    );
  }
  return cfg.llmApiKey.trim();
}

export function formatLlmError(err: unknown, cfg: AppConfig): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactSecrets(raw, [cfg.llmApiKey, cfg.databaseUrl]);
}

export interface ConfiguredModelRuntime {
  modelRuntime: ModelRuntime;
  model: Model<Api>;
}

/**
 * Creates a headless Pi ModelRuntime with the configured OpenAI-compatible provider
 * (DashScope / DeepSeek by default) and no ambient disk or network catalog overhead.
 */
export async function createConfiguredModelRuntime(
  cfg: AppConfig,
  options: { requireApiKey?: boolean } = {},
): Promise<ConfiguredModelRuntime> {
  const apiKey = options.requireApiKey === false ? cfg.llmApiKey ?? "dummy-test-key" : assertLlmApiKey(cfg);

  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });

  modelRuntime.registerProvider(cfg.llmProvider, {
    name: `OpenAI-Compatible (${cfg.llmProvider})`,
    baseUrl: cfg.llmBaseUrl,
    apiKey,
    api: "openai-completions",
    authHeader: true,
    models: [
      {
        id: cfg.llmModel,
        name: cfg.llmModel,
        api: "openai-completions",
        reasoning: cfg.llmReasoning,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: cfg.llmContextWindow,
        maxTokens: cfg.llmMaxTokens,
        compat: {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsReasoningEffort: false,
          maxTokensField: "max_tokens",
        },
      },
    ],
  });

  const matched = modelRuntime.getModel(cfg.llmProvider, cfg.llmModel);

  if (!matched) {
    throw new Error(
      `Failed to resolve registered model "${cfg.llmProvider}/${cfg.llmModel}" in Pi ModelRuntime.`,
    );
  }

  return { modelRuntime, model: matched };
}
