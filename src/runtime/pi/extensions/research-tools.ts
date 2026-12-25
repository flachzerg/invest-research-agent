import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { unsafe } from "@earendil-works/pi-schema";
import type { DomainToolDescriptor } from "../../../modules/tools/definitions.js";

/**
 * Official Pi extension registering the 6 framework-independent domain tools.
 * Domain tools contain zero pi-* imports; this adapter wraps their plain JSON Schema
 * and execution functions into Pi's ExtensionAPI.registerTool contract.
 */
export function createResearchToolsExtension(domainTools: DomainToolDescriptor[]): InlineExtension {
  return {
    name: "research-tools",
    factory(pi: ExtensionAPI): void {
      for (const tool of domainTools) {
        pi.registerTool({
          name: tool.name,
          label: tool.label,
          description: tool.description,
          promptSnippet: tool.promptSnippet,
          parameters: unsafe(tool.jsonSchema as Record<string, unknown>) as any,
          annotations: {
            readOnlyHint: true,
            idempotentHint: true,
            openWorldHint: false,
          },
          async execute(toolCallId, params) {
            const rawArgs =
              params && typeof params === "object" && !Array.isArray(params)
                ? (params as Record<string, unknown>)
                : {};
            const result = await tool.run(toolCallId, rawArgs);
            return {
              content: [{ type: "text", text: result.text }],
              details: {
                effectiveArgs: result.effectiveArgs,
                structuredOutput: result.structuredOutput,
              },
            };
          },
        });
      }
    },
  };
}
