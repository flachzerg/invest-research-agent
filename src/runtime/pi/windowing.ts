import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { truncateToolOutputText } from "../../modules/context-builder/ranker.js";

export function estimateAgentMessageChars(msg: AgentMessage): number {
  const m = msg as unknown as { content?: unknown };
  if (typeof m.content === "string") return m.content.length;
  if (Array.isArray(m.content)) {
    let total = 0;
    for (const part of m.content) {
      if (part && typeof part === "object") {
        const rec = part as Record<string, unknown>;
        if (typeof rec.text === "string") total += rec.text.length;
        else if (typeof rec.thinking === "string") total += rec.thinking.length;
        else total += JSON.stringify(rec).length;
      }
    }
    return total;
  }
  return JSON.stringify(msg).length;
}

/**
 * Groups conversation messages into atomic turn units so an assistant message
 * containing toolCall blocks is NEVER separated from its following toolResult messages
 * (honoring Pi compaction.md cut-point rule: "Never cut at tool results").
 */
export function groupAtomicMessageUnits(messages: AgentMessage[]): AgentMessage[][] {
  const units: AgentMessage[][] = [];
  let i = 0;
  while (i < messages.length) {
    const cur = messages[i]!;
    if (cur.role === "assistant") {
      const group: AgentMessage[] = [cur];
      i += 1;
      while (i < messages.length && messages[i]?.role === "toolResult") {
        group.push(messages[i]!);
        i += 1;
      }
      units.push(group);
    } else if (cur.role === "toolResult") {
      // Defensive: attach stray toolResult to previous unit if any
      if (units.length > 0) {
        units[units.length - 1]!.push(cur);
      } else {
        units.push([cur]);
      }
      i += 1;
    } else {
      units.push([cur]);
      i += 1;
    }
  }
  return units;
}

/**
 * Turn-safe context window pruner for Pi's `context` event (non-system messages).
 * Preserves index 0 (initial user instruction) and drops oldest atomic turn groups
 * while capping individual toolResult payloads structurally.
 */
export function pruneMessagesPreservingToolPairs(
  messages: AgentMessage[],
  options: { maxContextChars?: number; perToolResultCap?: number } = {},
): AgentMessage[] {
  const maxContextChars = options.maxContextChars ?? 80_000;
  const perToolResultCap = options.perToolResultCap ?? 6_000;

  if (messages.length === 0) return messages;

  const normalized = messages.map((msg) => {
    if (msg.role === "toolResult" && Array.isArray(msg.content)) {
      const nextContent = msg.content.map((part) => {
        if (part.type === "text" && part.text.length > perToolResultCap) {
          return { ...part, text: truncateToolOutputText(part.text, perToolResultCap) };
        }
        return part;
      });
      return { ...msg, content: nextContent };
    }
    return msg;
  });

  const totalChars = (list: AgentMessage[]) =>
    list.reduce((sum, m) => sum + estimateAgentMessageChars(m), 0);

  if (totalChars(normalized) <= maxContextChars) return normalized;

  const units = groupAtomicMessageUnits(normalized);
  if (units.length <= 1) return normalized;

  // Always retain the first unit (initial task prompt) + as many newest complete units as fit
  const head = units[0]!;
  const rest = units.slice(1);
  let used = totalChars(head);
  const keptTail: AgentMessage[][] = [];

  for (let idx = rest.length - 1; idx >= 0; idx--) {
    const unit = rest[idx]!;
    const unitLen = totalChars(unit);
    if (used + unitLen <= maxContextChars || keptTail.length === 0) {
      keptTail.unshift(unit);
      used += unitLen;
    } else {
      break;
    }
  }

  return [...head, ...keptTail.flat()];
}
