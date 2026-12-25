import { readFile } from "node:fs/promises";
import path from "node:path";

export const PROMPT_VERSION = "v2.0-modular";

const DEFAULT_PROMPTS_DIR = path.resolve(process.cwd(), "prompts");

export function interpolateTemplate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.split(`{{${key}}}`).join(value);
  }
  return out;
}

export async function loadPromptTemplate(
  name: "system-analyst" | "report-structure" | "self-repair",
  vars: Record<string, string> = {},
  promptsDir = DEFAULT_PROMPTS_DIR,
): Promise<string> {
  const filePath = path.join(promptsDir, `${name}.md`);
  const raw = await readFile(filePath, "utf8");
  return interpolateTemplate(raw.trim(), vars);
}
