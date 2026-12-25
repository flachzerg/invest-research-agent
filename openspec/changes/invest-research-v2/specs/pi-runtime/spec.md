## Purpose

Defines the thin, headless `@earendil-works/pi-coding-agent` SDK runtime layer and official Pi Extensions (`noTools: "builtin"`) that bridge the five framework-independent domain modules into Pi's session tree, extension lifecycle, and OpenAI-compatible LLM execution.

## ADDED Requirements

### Requirement: Headless Pi Coding Agent SDK with official ExtensionAPI bindings
The Pi Runtime SHALL initialize sessions via `createAgentSession({ noTools: "builtin", ... })` using `@earendil-works/pi-coding-agent` (eliminating all built-in coding tools `bash`, `read`, `edit`, `write`) and SHALL wire domain capabilities strictly through official `ExtensionAPI` extensions:
1. `research-tools` extension: registers the 6 domain tools via `pi.registerTool()`.
2. `temporal-guardrail` extension: enforces `as_of_date` via `pi.on("tool_call")`, truncates oversized results via `pi.on("tool_result")`, and persists `tool_traces` via `pi.on("tool_execution_end")`.
3. `context-memory` extension: loads isolated memory and externalized prompt sections in `pi.on("before_agent_start")`, synchronizes Working Memory via `toolResult.details` and `pi.appendEntry()` across `session_start`/`session_tree`, applies turn-safe tool-pair context windowing in `pi.on("context")`, and saves `context_snapshots`.
4. `verifier-lifecycle` extension: runs bounded self-repair (at most 1 continuation per run via `agent_before_settle` when critical structure is missing) and triggers the Verification Engine + Episodic Memory persistence on completion.

#### Scenario: Built-in coding tools are completely absent in research sessions
- **WHEN** a research session starts via the Pi Runtime
- **THEN** only the 6 registered domain research tools exist in the active tool set and `bash`/`read`/`write`/`edit` are unavailable

#### Scenario: Context pruning preserves assistant toolCall and toolResult pairing
- **WHEN** conversation history exceeds the configured character budget during `pi.on("context")`
- **THEN** the turn-safe pruner drops whole assistant+toolResult turn groups together without separating any `toolResult` from its originating `toolCall`

### Requirement: DashScope OpenAI-compatible provider registration and streaming events
The Pi Runtime SHALL register the configured OpenAI-compatible provider (default Alibaba Cloud DashScope `https://dashscope.aliyuncs.com/compatible-mode/v1`, model `deepseek-v4-pro`) on `ModelRuntime`, validate API key presence before session creation, redact secrets from all errors/logs, and expose an event subscription stream for both CLI and HTTP SSE consumers.

#### Scenario: Missing API key fails fast with secret-safe diagnostics
- **WHEN** a live session starts without `DASHSCOPE_API_KEY`, `LLM_API_KEY`, or `OPENAI_API_KEY`
- **THEN** initialization fails immediately with an actionable message naming the required variable and zero secret leakage
