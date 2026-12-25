import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const FORBIDDEN_NATIVE_TAGS = new Set(["button", "select", "input", "table", "textarea"]);
const SEPARATOR_STANDALONE_RE = /^\s*[|·—/]\s*$/;
const SEPARATOR_INLINE_RE = /\s[|·—/]\s/;
const AI_KICKER_RE = /(?:AI[\s-]?Powered|Powered\s+by\s+AI|由\s*AI\s*驱动|AI\s*智能助手|AI\s*赋能)/i;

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

function getAttrStringValue(attrs: ts.JsxAttributes, name: string): string | null {
  for (const prop of attrs.properties) {
    if (!ts.isJsxAttribute(prop)) continue;
    if (prop.name.getText() !== name) continue;
    if (!prop.initializer) return "";
    if (ts.isStringLiteral(prop.initializer)) return prop.initializer.text;
    if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
      if (ts.isStringLiteral(prop.initializer.expression) || ts.isNoSubstitutionTemplateLiteral(prop.initializer.expression)) {
        return prop.initializer.expression.text;
      }
      return "__dynamic__";
    }
  }
  return null;
}

function hasVisibleTextChild(node: ts.JsxElement): boolean {
  for (const child of node.children) {
    if (ts.isJsxText(child) && child.getText().trim().length > 0) return true;
    if (ts.isJsxExpression(child) && child.expression) return true;
    if (ts.isJsxElement(child) && hasVisibleTextChild(child)) return true;
  }
  return false;
}

function checkVisibleText(text: string, label: string, violations: string[]) {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (SEPARATOR_STANDALONE_RE.test(trimmed) || SEPARATOR_INLINE_RE.test(text)) {
    violations.push(`${label}: contains inline text separator (${JSON.stringify(trimmed)})`);
  }
  if (AI_KICKER_RE.test(trimmed)) {
    violations.push(`${label}: contains AI kicker copy (${JSON.stringify(trimmed)})`);
  }
}

export function lintWebTsx(label: string, source: string): string[] {
  const sf = ts.createSourceFile(label, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: string[] = [];

  const visit = (node: ts.Node) => {
    // 1. Disallow raw native controls outside components/ui/
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tagName = node.tagName.getText(sf);
      if (FORBIDDEN_NATIVE_TAGS.has(tagName)) {
        violations.push(`${label}: raw native <${tagName}> control`);
      }

      // 2. Icon-only <Button size="icon" | "icon-sm"> must have aria-label or visible text child
      if (tagName === "Button") {
        const sizeVal = getAttrStringValue(node.attributes, "size");
        if (sizeVal === "icon" || sizeVal === "icon-sm") {
          const ariaLabel = getAttrStringValue(node.attributes, "aria-label");
          const hasText = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent)
            ? hasVisibleTextChild(node.parent)
            : false;
          if (!ariaLabel && !hasText) {
            violations.push(`${label}: icon Button missing aria-label`);
          }
        }
      }
    }

    // 3. Check JSX visible text nodes for inline separators & AI kickers
    if (ts.isJsxText(node)) {
      checkVisibleText(node.getText(sf), label, violations);
    }

    // 4. Check string literals directly rendered inside JSX expressions ({ "..." })
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression)) &&
      !ts.isJsxAttribute(node.parent)
    ) {
      checkVisibleText(node.expression.text, label, violations);
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

describe("Bauhaus Web Workbench Component Reuse & UI Conventions (JSX AST)", () => {
  it("App.tsx, views, and bauhaus composites satisfy component reuse, icon label, and clean copy rules", async () => {
    const webSrc = path.resolve(process.cwd(), "apps", "web", "src");
    const appFile = path.join(webSrc, "App.tsx");
    const viewFiles = await listTsxFiles(path.join(webSrc, "components", "views"));
    const bauhausFiles = await listTsxFiles(path.join(webSrc, "components", "bauhaus"));
    const targets = [appFile, ...viewFiles, ...bauhausFiles];

    const violations: string[] = [];
    for (const file of targets) {
      const content = await readFile(file, "utf-8");
      violations.push(...lintWebTsx(path.relative(process.cwd(), file), content));
    }
    expect(violations).toEqual([]);
  });

  it("catches raw native controls, text separators (including /), AI kickers, and unlabeled icon buttons", () => {
    const badRaw = lintWebTsx("bad-raw.tsx", `export const A = () => <div><button>Go</button><input /></div>;`);
    expect(badRaw.some((v) => v.includes("<button>"))).toBe(true);
    expect(badRaw.some((v) => v.includes("<input>"))).toBe(true);

    const badSep = lintWebTsx("bad-sep.tsx", `export const B = () => <div><span>A / B</span><span>|</span></div>;`);
    expect(badSep.length).toBe(2);

    const badKicker = lintWebTsx("bad-kicker.tsx", `export const C = () => <div>AI-Powered Workbench</div>;`);
    expect(badKicker.some((v) => v.includes("AI kicker"))).toBe(true);

    const badIconBtn = lintWebTsx(
      "bad-icon.tsx",
      `export const D = () => <Button size="icon"><SearchIcon /></Button>;`,
    );
    expect(badIconBtn.some((v) => v.includes("missing aria-label"))).toBe(true);

    const goodIconBtn = lintWebTsx(
      "good-icon.tsx",
      `export const E = () => <Button size="icon" aria-label="搜索"><SearchIcon /></Button>;`,
    );
    expect(goodIconBtn).toEqual([]);
  });
});
