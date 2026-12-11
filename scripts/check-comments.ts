import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const COMMENT_TAGS = ["pi-api:", "security:", "platform:"] as const;
export const MAX_COMMENT_LINES = 2;
const TOOL_DIRECTIVE_PATTERN = /^\/\/\s*(biome-ignore|@ts-expect-error)\b/;
const SCANNED_FOLDERS = [".", "src", "test", "scripts", "e2e", "e2e/driver"];

export interface CommentViolation {
  file: string;
  line: number;
  message: string;
}

interface CommentBlock {
  startLine: number;
  lines: string[];
  isBlockComment: boolean;
}

function collectCommentRanges(sourceFile: ts.SourceFile): ts.CommentRange[] {
  const text = sourceFile.getFullText();
  const rangesByPosition = new Map<number, ts.CommentRange>();
  const addRanges = (ranges: ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) rangesByPosition.set(range.pos, range);
  };
  const visit = (node: ts.Node): void => {
    addRanges(ts.getLeadingCommentRanges(text, node.getFullStart()));
    addRanges(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(sourceFile)) visit(child);
  };
  visit(sourceFile);
  return [...rangesByPosition.values()].sort((first, second) => first.pos - second.pos);
}

function groupIntoBlocks(sourceFile: ts.SourceFile, ranges: ts.CommentRange[]): CommentBlock[] {
  const text = sourceFile.getFullText();
  const blocks: CommentBlock[] = [];
  let previousOwnLineCommentLine = -2;
  for (const range of ranges) {
    const commentText = text.slice(range.pos, range.end);
    const { line: startLine, character } = sourceFile.getLineAndCharacterOfPosition(range.pos);
    const isBlockComment = range.kind === ts.SyntaxKind.MultiLineCommentTrivia;
    const isOwnLineComment =
      !isBlockComment && isOnlyWhitespace(text.slice(range.pos - character, range.pos));
    const lastBlock = blocks.at(-1);
    if (isOwnLineComment && lastBlock && startLine === previousOwnLineCommentLine + 1) {
      lastBlock.lines.push(commentText);
    } else {
      blocks.push({ startLine: startLine + 1, lines: commentText.split(/\r?\n/), isBlockComment });
    }
    previousOwnLineCommentLine = isOwnLineComment ? startLine : -2;
  }
  return blocks;
}

function isOnlyWhitespace(text: string): boolean {
  return /^\s*$/.test(text);
}

function commentBody(firstLine: string): string {
  return firstLine.replace(/^\/\/\s?/, "");
}

export function findCommentViolations(file: string, sourceText: string): CommentViolation[] {
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const violations: CommentViolation[] = [];
  for (const block of groupIntoBlocks(sourceFile, collectCommentRanges(sourceFile))) {
    const firstLine = block.lines[0] ?? "";
    const report = (message: string): void => {
      violations.push({ file, line: block.startLine, message });
    };
    if (block.isBlockComment) {
      report("block comments are not allowed; use a tagged // comment");
      continue;
    }
    if (TOOL_DIRECTIVE_PATTERN.test(firstLine)) continue;
    if (!COMMENT_TAGS.some((tag) => commentBody(firstLine).startsWith(tag))) {
      report(`comment must start with one of: ${COMMENT_TAGS.join(" ")}`);
    }
    if (block.lines.length > MAX_COMMENT_LINES) {
      report(`comment is ${block.lines.length} lines; the limit is ${MAX_COMMENT_LINES}`);
    }
  }
  return violations;
}

function listTypeScriptFiles(rootFolder: string): string[] {
  const files: string[] = [];
  for (const folder of SCANNED_FOLDERS) {
    const absoluteFolder = join(rootFolder, folder);
    let entries: string[];
    try {
      entries = readdirSync(absoluteFolder, { recursive: folder !== "." }).map(String);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) files.push(join(absoluteFolder, entry));
    }
  }
  return files;
}

function main(): void {
  const rootFolder = process.cwd();
  const violations = listTypeScriptFiles(rootFolder).flatMap((file) =>
    findCommentViolations(relative(rootFolder, file), readFileSync(file, "utf8")),
  );
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line}: ${violation.message}`);
  }
  if (violations.length > 0) {
    console.error(`\n${violations.length} comment violation(s). Rules: AGENTS.md#comments`);
    process.exitCode = 1;
  } else {
    console.log("comments: ok");
  }
}

const isEntryPoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) main();
