/**
 * The copy lint (technical design §14): scans the app's text for words and patterns the writing
 * rules ban (`copy-rules.ts`), and for vague button labels. It reads the source with the TypeScript
 * parser, so comments and code are left alone.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";
import { describe, expect, it } from "vitest";
import { bannedPatterns, bannedWords, vagueLabels } from "../src/client/copy-rules";

const root = fileURLToPath(new URL("..", import.meta.url));
/** The client's text, and the messages the server sends it (errors and change summaries). */
const folders = ["src/client", "src/worker", "src/domain"];

function sourceFiles(folder: string): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile() && /\.tsx?$/.test(f.name) && !/\.test\.tsx?$|\.gen\.ts$|copy-rules\.ts$/.test(f.name))
    .map((f) => join(f.parentPath, f.name));
}

type Text = { file: string; line: number; text: string; jsx: boolean };

/** Attributes whose values are code, not words. */
const codeAttributes = new Set([
  "className",
  "d",
  "viewBox",
  "id",
  "key",
  "to",
  "role",
  "type",
  "inputMode",
  "autoComplete",
  "slot",
  "placement",
  "variant",
  "size",
  "tone",
]);

/** TypeScript, in a process of its own until the text is read. */
using typescript = new API();

/** Text people read: JSX text, and strings and templates that read as a sentence (they start with a capital, a $ or a quote). */
function textIn(file: string): Text[] {
  using parsed = typescript.createSourceFile(file, readFileSync(file, "utf8"));
  const source = parsed.sourceFile;
  const found: Text[] = [];
  const add = (node: ts.Node, text: string, jsx: boolean) =>
    found.push({
      file: relative(root, file),
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      text,
      jsx,
    });

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isJsxAttribute(node) && codeAttributes.has(node.name.getText())) return;
    if (ts.isCallExpression(node) && node.expression.getText() === "cx") return;
    if (ts.isJsxText(node)) {
      const text = node.getText().replace(/\s+/g, " ").trim();
      if (text) add(node, text, true);
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      add(node, node.text, false);
    } else if (ts.isTemplateExpression(node)) {
      // Each ${…} stands for a name or an amount.
      add(node, node.head.text + node.templateSpans.map((s) => `X${s.literal.text}`).join(""), false);
    }
    node.forEachChild(visit);
  };
  visit(source);
  // SQL starts with a capital too, but names columns.
  return found.filter((t) => t.jsx || (/^["'$A-Z]/.test(t.text.trim()) && !/^SELECT\b/.test(t.text.trim())));
}

const texts = folders.flatMap(sourceFiles).flatMap(textIn);
const where = (t: Text) => `${t.file}:${t.line}  "${t.text}"`;

describe("copy lint", () => {
  it("finds the app's text", () => {
    // A check that the scan works: these strings are on the plan screen.
    expect(texts.some((t) => t.text === "Add a group")).toBe(true);
    expect(texts.length).toBeGreaterThan(200);
  });

  it("uses none of the banned words", () => {
    const words = new RegExp(`(^|[^\\p{L}-])(${bannedWords.join("|")})(?=$|[^\\p{L}-])`, "iu");
    expect(texts.filter((t) => words.test(t.text)).map(where)).toEqual([]);
  });

  for (const { pattern, rule } of bannedPatterns) {
    it(rule, () => {
      expect(texts.filter((t) => pattern.test(t.text)).map(where)).toEqual([]);
    });
  }

  it("has no vague button labels", () => {
    const vague = new Set(vagueLabels.map((l) => l.toLowerCase()));
    expect(texts.filter((t) => vague.has(t.text.trim().replace(/[.]$/, "").toLowerCase())).map(where)).toEqual([]);
  });
});
