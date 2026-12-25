import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

async function listTsxFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTsxFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
  return files;
}

describe("Bauhaus Web Workbench Component Reuse & UI Conventions", () => {
  it("feature views and App.tsx reuse registered shadcn/ui primitives instead of raw native controls", async () => {
    const webSrc = path.resolve(process.cwd(), "apps", "web", "src");
    const appFile = path.join(webSrc, "App.tsx");
    const viewFiles = await listTsxFiles(path.join(webSrc, "components", "views"));
    const targets = [appFile, ...viewFiles];

    const violations: string[] = [];
    for (const file of targets) {
      const content = await readFile(file, "utf-8");
      if (/<(?:button|select|input|table)\b/.test(content)) {
        violations.push(`${path.relative(process.cwd(), file)}: contains raw native HTML control`);
      }
      if (/>\s*[|·—]\s*</.test(content)) {
        violations.push(`${path.relative(process.cwd(), file)}: contains inline text separator`);
      }
    }
    expect(violations).toEqual([]);
  });
});
