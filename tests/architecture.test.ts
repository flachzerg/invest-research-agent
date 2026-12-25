import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

async function listTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTsFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

describe("Architecture Boundary (Option 2 Decoupling)", () => {
  it("domain modules under src/modules/ have ZERO @earendil-works/pi-* imports", async () => {
    const modulesDir = path.resolve(process.cwd(), "src", "modules");
    const files = await listTsFiles(modulesDir);
    expect(files.length).toBeGreaterThanOrEqual(15);

    const violations: string[] = [];
    for (const file of files) {
      const content = await readFile(file, "utf-8");
      if (/@earendil-works\/pi-|@mariozechner\/pi-/.test(content)) {
        violations.push(path.relative(process.cwd(), file));
      }
    }
    expect(violations).toEqual([]);
  });

  it("Pi runtime extensions use official ExtensionAPI hooks and noTools builtin isolation", async () => {
    const runtimeDir = path.resolve(process.cwd(), "src", "runtime", "pi");
    const runner = await readFile(path.join(runtimeDir, "session-runner.ts"), "utf-8");
    const toolsExt = await readFile(path.join(runtimeDir, "extensions", "research-tools.ts"), "utf-8");
    const guardExt = await readFile(path.join(runtimeDir, "extensions", "temporal-guardrail.ts"), "utf-8");
    const ctxExt = await readFile(path.join(runtimeDir, "extensions", "context-memory.ts"), "utf-8");
    const verExt = await readFile(path.join(runtimeDir, "extensions", "verifier-lifecycle.ts"), "utf-8");

    expect(runner).toContain('noTools: "builtin"');
    expect(toolsExt).toContain("pi.registerTool(");
    expect(guardExt).toContain('pi.on("tool_call"');
    expect(guardExt).toContain('pi.on("tool_result"');
    expect(guardExt).toContain('pi.on("tool_execution_end"');
    expect(ctxExt).toContain('pi.on("before_agent_start"');
    expect(ctxExt).toContain('pi.on("context"');
    expect(verExt).toContain('pi.on("agent_before_settle"');
  });
});
