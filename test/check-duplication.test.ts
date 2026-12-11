import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  type CodeLocation,
  findRepeatedFragments,
  findRuleOfThreeViolations,
  importLineNumbers,
} from "../scripts/check-duplication.ts";

const at = (file: string, startLine: number, endLine: number): CodeLocation => ({ file, startLine, endLine });

const repeatedFunction = (name: string): string => `export function ${name}(input: string[]): number {
  const trimmed = input.map((value) => value.trim()).filter((value) => value.length > 0);
  const total = trimmed.reduce((sum, value) => sum + value.length, 0);
  if (total > 100) throw new Error("too long");
  return total * 2 + trimmed.length;
}
`;

function withFiles(files: Record<string, string>, run: (folder: string) => void): void {
  const folder = mkdtempSync(join(tmpdir(), "duplication-test-"));
  try {
    for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
    run(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("two copies are allowed", () => {
  assert.deepEqual(
    findRepeatedFragments([{ first: at("a.ts", 1, 6), second: at("b.ts", 1, 6), lines: 6 }]),
    [],
  );
});

test("three copies reported as pairs form one fragment", () => {
  const fragments = findRepeatedFragments([
    { first: at("a.ts", 1, 6), second: at("b.ts", 1, 6), lines: 6 },
    { first: at("a.ts", 1, 6), second: at("c.ts", 10, 15), lines: 6 },
  ]);
  assert.deepEqual(fragments, [
    { lines: 6, locations: [at("a.ts", 1, 6), at("b.ts", 1, 6), at("c.ts", 10, 15)] },
  ]);
});

test("pairs that overlap in one file join the same fragment", () => {
  const fragments = findRepeatedFragments([
    { first: at("a.ts", 1, 6), second: at("b.ts", 1, 6), lines: 6 },
    { first: at("a.ts", 2, 7), second: at("c.ts", 1, 6), lines: 6 },
  ]);
  assert.equal(fragments.length, 1);
  assert.deepEqual(fragments[0]?.locations, [at("a.ts", 1, 7), at("b.ts", 1, 6), at("c.ts", 1, 6)]);
});

test("finds the lines of import declarations", () => {
  const source = 'import { a } from "a";\nimport {\n  b,\n} from "b";\nconst c = 1;\n';
  assert.deepEqual([...importLineNumbers(source)], [1, 2, 3, 4]);
});

test("jscpd reports code repeated three times, renamed or not", () => {
  const files = {
    "a.ts": repeatedFunction("first"),
    "b.ts": repeatedFunction("second"),
    "c.ts": repeatedFunction("third"),
  };
  withFiles(files, (folder) => {
    const fragments = findRuleOfThreeViolations(["."], folder);
    assert.equal(fragments.length, 1);
    assert.equal(fragments[0]?.locations.length, 3);
  });
});

test("jscpd allows code repeated twice", () => {
  withFiles({ "a.ts": repeatedFunction("first"), "b.ts": repeatedFunction("second") }, (folder) => {
    assert.deepEqual(findRuleOfThreeViolations(["."], folder), []);
  });
});

test("repeated import blocks do not count", () => {
  const imports = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
`;
  const files = {
    "a.ts": `${imports}export const a = 1;\n`,
    "b.ts": `${imports}export const b = 2;\n`,
    "c.ts": `${imports}export const c = 3;\n`,
  };
  withFiles(files, (folder) => {
    assert.deepEqual(findRuleOfThreeViolations(["."], folder), []);
  });
});
