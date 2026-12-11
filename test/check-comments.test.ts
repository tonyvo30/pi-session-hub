import assert from "node:assert/strict";
import { test } from "node:test";
import { findCommentViolations } from "../scripts/check-comments.ts";

const violationMessages = (source: string): string[] =>
  findCommentViolations("sample.ts", source).map((violation) => `${violation.line}: ${violation.message}`);

test("allows tagged comments of up to two lines", () => {
  const source = [
    "// pi-api: one line",
    "const a = 1;",
    "// security: first line",
    "// second line",
    "const b = 2; // platform: trailing",
  ].join("\n");
  assert.deepEqual(violationMessages(source), []);
});

test("allows tool directives", () => {
  const source =
    "// biome-ignore lint/style/noNonNullAssertion: checked above\nconst a = 1;\n// @ts-expect-error wrong on purpose\nconst b: string = 1;";
  assert.deepEqual(violationMessages(source), []);
});

test("rejects untagged comments", () => {
  assert.deepEqual(violationMessages("const a = 1;\n// explains the obvious\nconst b = 2;"), [
    "2: comment must start with one of: pi-api: security: platform:",
  ]);
});

test("rejects tagged comments longer than two lines", () => {
  assert.deepEqual(violationMessages("// pi-api: one\n// two\n// three\nconst a = 1;"), [
    "1: comment is 3 lines; the limit is 2",
  ]);
});

test("treats separated comment lines as separate comments", () => {
  assert.deepEqual(
    violationMessages("// pi-api: one\n// two\n\n// pi-api: three\n// four\nconst a = 1;"),
    [],
  );
});

test("rejects block and documentation comments", () => {
  assert.equal(violationMessages("/** documented */\nfunction a() {}").length, 1);
  assert.equal(violationMessages("const a = 1; /* inline */").length, 1);
});

test("ignores comment-like text inside strings, templates and regular expressions", () => {
  const source = 'const a = "// not a comment";\nconst b = `/* nor this */`;\nconst c = /\\/\\/ nor this/;';
  assert.deepEqual(violationMessages(source), []);
});
