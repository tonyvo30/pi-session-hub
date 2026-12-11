import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const MINIMUM_COPIES = 3;
const MINIMUM_CLONE_LINES = 3;
const SCANNED_PATHS = ["index.ts", "src", "scripts", "e2e/driver", "e2e/drive.ts", "e2e/hub-run.ts"];
const JSCPD_OPTIONS = [
  "--format",
  "typescript",
  "--min-tokens",
  "20",
  "--min-lines",
  String(MINIMUM_CLONE_LINES),
  "--ignore-identifiers",
  "--reporters",
  "json",
  "--silent",
  "--no-tips",
];

export interface CodeLocation {
  file: string;
  startLine: number;
  endLine: number;
}

export interface ClonePair {
  first: CodeLocation;
  second: CodeLocation;
  lines: number;
}

export interface RepeatedFragment {
  lines: number;
  locations: CodeLocation[];
}

interface JscpdFile {
  name: string;
  start: number;
  end: number;
}

interface JscpdReport {
  duplicates: { firstFile: JscpdFile; secondFile: JscpdFile; lines: number }[];
}

function overlaps(a: CodeLocation, b: CodeLocation): boolean {
  return a.file === b.file && a.startLine <= b.endLine && b.startLine <= a.endLine;
}

export function findRepeatedFragments(
  clones: ClonePair[],
  minimumCopies = MINIMUM_COPIES,
): RepeatedFragment[] {
  const locations: CodeLocation[] = [];
  const linesByLocation: number[] = [];
  const parentOf: number[] = [];
  const findRoot = (index: number): number => {
    let root = index;
    while (parentOf[root] !== root) root = parentOf[root] ?? root;
    parentOf[index] = root;
    return root;
  };
  const connect = (first: number, second: number): void => {
    parentOf[findRoot(first)] = findRoot(second);
  };
  const addLocation = (location: CodeLocation, lines: number): number => {
    const index = locations.length;
    locations.push(location);
    linesByLocation.push(lines);
    parentOf.push(index);
    return index;
  };
  for (const clone of clones) {
    connect(addLocation(clone.first, clone.lines), addLocation(clone.second, clone.lines));
  }
  for (let first = 0; first < locations.length; first++) {
    for (let second = first + 1; second < locations.length; second++) {
      const firstLocation = locations[first];
      const secondLocation = locations[second];
      if (firstLocation && secondLocation && overlaps(firstLocation, secondLocation)) connect(first, second);
    }
  }
  const groups = new Map<number, number[]>();
  locations.forEach((_, index) => {
    const root = findRoot(index);
    groups.set(root, [...(groups.get(root) ?? []), index]);
  });
  return [...groups.values()]
    .map((members) => ({
      lines: Math.max(...members.map((member) => linesByLocation[member] ?? 0)),
      locations: mergeOverlappingLocations(members.flatMap((member) => locations[member] ?? [])),
    }))
    .filter((fragment) => fragment.locations.length >= minimumCopies);
}

function mergeOverlappingLocations(locations: CodeLocation[]): CodeLocation[] {
  const sorted = [...locations].sort(
    (first, second) => first.file.localeCompare(second.file) || first.startLine - second.startLine,
  );
  const merged: CodeLocation[] = [];
  for (const location of sorted) {
    const last = merged.at(-1);
    if (last && overlaps(last, location)) last.endLine = Math.max(last.endLine, location.endLine);
    else merged.push({ ...location });
  }
  return merged;
}

export function importLineNumbers(sourceText: string): Set<number> {
  const sourceFile = ts.createSourceFile("file.ts", sourceText, ts.ScriptTarget.Latest, true);
  const lineNumbers = new Set<number>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const startLine = sourceFile.getLineAndCharacterOfPosition(statement.getStart()).line + 1;
    const endLine = sourceFile.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
    for (let line = startLine; line <= endLine; line++) lineNumbers.add(line);
  }
  return lineNumbers;
}

function codeLinesOutsideImports(location: CodeLocation, rootFolder: string): number {
  const sourceText = readFileSync(resolve(rootFolder, location.file), "utf8");
  const importLines = importLineNumbers(sourceText);
  const lines = sourceText.split(/\r?\n/);
  let count = 0;
  for (let line = location.startLine; line <= location.endLine; line++) {
    if (!importLines.has(line) && (lines[line - 1] ?? "").trim() !== "") count++;
  }
  return count;
}

function isMostlyImports(location: CodeLocation, rootFolder: string): boolean {
  return codeLinesOutsideImports(location, rootFolder) < MINIMUM_CLONE_LINES;
}

export function runJscpd(paths: string[], rootFolder: string): ClonePair[] {
  const jscpdEntry = createRequire(import.meta.url).resolve("jscpd/run-jscpd.js");
  const outputFolder = mkdtempSync(join(tmpdir(), "jscpd-"));
  try {
    execFileSync(process.execPath, [jscpdEntry, ...paths, ...JSCPD_OPTIONS, "--output", outputFolder], {
      cwd: rootFolder,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const report = JSON.parse(readFileSync(join(outputFolder, "jscpd-report.json"), "utf8")) as JscpdReport;
    return report.duplicates.map((duplicate) => ({
      first: {
        file: duplicate.firstFile.name,
        startLine: duplicate.firstFile.start,
        endLine: duplicate.firstFile.end,
      },
      second: {
        file: duplicate.secondFile.name,
        startLine: duplicate.secondFile.start,
        endLine: duplicate.secondFile.end,
      },
      lines: duplicate.lines,
    }));
  } finally {
    rmSync(outputFolder, { recursive: true, force: true });
  }
}

export function findRuleOfThreeViolations(paths: string[], rootFolder: string): RepeatedFragment[] {
  const clones = runJscpd(paths, rootFolder).filter(
    (clone) => !isMostlyImports(clone.first, rootFolder) && !isMostlyImports(clone.second, rootFolder),
  );
  return findRepeatedFragments(clones);
}

function main(): void {
  const rootFolder = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const fragments = findRuleOfThreeViolations(SCANNED_PATHS, rootFolder);
  for (const fragment of fragments) {
    console.error(`${fragment.locations.length} copies of a ${fragment.lines}-line fragment:`);
    for (const location of fragment.locations) {
      console.error(`  ${location.file}:${location.startLine}-${location.endLine}`);
    }
  }
  if (fragments.length > 0) {
    console.error(
      `\nExtract code repeated ${MINIMUM_COPIES}+ times (rule of three). Rules: AGENTS.md#conventions`,
    );
    process.exitCode = 1;
  } else {
    console.log("duplication: ok");
  }
}

const isEntryPoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) main();
