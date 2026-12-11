import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { buildSessionTreeRows } from "../src/session-tree.ts";

function makeSession(name: string, minutesAgo: number, parentName?: string): SessionInfo {
  return {
    id: name,
    path: `/sessions/${name}.jsonl`,
    name,
    parentSessionPath: parentName ? `/sessions/${parentName}.jsonl` : undefined,
    modified: new Date(Date.UTC(2026, 0, 1) - minutesAgo * 60_000),
  } as SessionInfo;
}

const rowsAsText = (sessions: SessionInfo[], platform: NodeJS.Platform = "linux"): string[] =>
  buildSessionTreeRows(sessions, platform).map((row) => `${row.treePrefix}${row.session.name}`);

test("forks nest under their source, drawn as pi's picker draws them", () => {
  const sessions = [
    makeSession("root", 50),
    makeSession("fork a", 40, "root"),
    makeSession("fork of a", 30, "fork a"),
    makeSession("fork b", 60, "root"),
    makeSession("other", 100),
  ];
  assert.deepEqual(rowsAsText(sessions), ["root", "├─ fork a", "│  └─ fork of a", "└─ fork b", "other"]);
});

test("a recently active fork brings its whole tree to the top", () => {
  const sessions = [makeSession("newer", 10), makeSession("older", 100), makeSession("fork", 1, "older")];
  assert.deepEqual(rowsAsText(sessions), ["older", "└─ fork", "newer"]);
});

test("a session whose source is not listed is a top-level row", () => {
  assert.deepEqual(rowsAsText([makeSession("orphan", 5, "deleted")]), ["orphan"]);
});

test("on Windows, parent paths match regardless of case and separators", () => {
  const parent = { ...makeSession("parent", 50), path: "C:\\Sessions\\Parent.jsonl" } as SessionInfo;
  const child = { ...makeSession("child", 10), parentSessionPath: "c:/sessions/parent.jsonl" } as SessionInfo;
  assert.deepEqual(rowsAsText([parent, child], "win32"), ["parent", "└─ child"]);
});

test("sessions in a parent loop are still listed once each", () => {
  const sessions = [makeSession("a", 10, "b"), makeSession("b", 20, "a"), makeSession("c", 5)];
  const rows = rowsAsText(sessions);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.replace(/^[├└│─ ]+/, "")).sort(), ["a", "b", "c"]);
});
