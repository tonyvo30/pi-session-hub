import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type SessionInfo, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  deleteSessionFile,
  findSessionByIdOrPrefix,
  hasMessagesOrUnreadable,
  renameSession,
} from "../src/sessions.ts";

const sessions = [
  { id: "aaaaaaaa-1111-0000-0000-000000000000" },
  { id: "aaaaaaaa-2222-0000-0000-000000000000" },
  { id: "bbbbbbbb-1111-0000-0000-000000000000" },
] as SessionInfo[];

test("finds a session by exact id", () => {
  assert.equal(findSessionByIdOrPrefix(sessions, "bbbbbbbb-1111-0000-0000-000000000000").target, sessions[2]);
});

test("finds a session by a unique prefix of at least 8 characters", () => {
  assert.equal(findSessionByIdOrPrefix(sessions, "bbbbbbbb").target, sessions[2]);
  assert.deepEqual(findSessionByIdOrPrefix(sessions, "bbbb"), {});
});

test("reports an ambiguous prefix", () => {
  assert.equal(findSessionByIdOrPrefix(sessions, "aaaaaaaa").ambiguous?.length, 2);
});

test("detects message entries", () => {
  assert.equal(hasMessagesOrUnreadable({ getEntries: () => [{ type: "model_change" }] }), false);
  assert.equal(hasMessagesOrUnreadable({ getEntries: () => [{ type: "message" }] }), true);
});

test("treats an unreadable session as having messages so /exit never quits over real work", () => {
  const unreadable = {
    getEntries: (): unknown[] => {
      throw new Error("corrupt session file");
    },
  };
  assert.equal(hasMessagesOrUnreadable(unreadable), true);
});

function writeSessionFile(folder: string): string {
  const path = join(folder, "session.jsonl");
  const timestamp = new Date().toISOString();
  const entries = [
    { type: "session", version: 3, id: "abc", timestamp, cwd: folder },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp,
      message: { role: "user", content: "hi", timestamp: Date.now() },
    },
  ];
  writeFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  return path;
}

function fakeContext(currentSessionFile: string | undefined, notices: string[] = []) {
  return {
    hasUI: true,
    ui: { notify: (message: string) => notices.push(message) },
    sessionManager: { getSessionFile: () => currentSessionFile },
  };
}

test("renaming another session appends its new name to that session's file", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-rename-"));
  const path = writeSessionFile(folder);
  const pi = { setSessionName: () => assert.fail("only the open session goes through pi") };
  const renamed = renameSession(fakeContext(undefined), pi, { path } as SessionInfo, "New name");
  assert.equal(renamed, true);
  const [listed] = await SessionManager.list(folder, folder);
  assert.equal(listed?.name, "New name");
});

test("renaming the open session goes through pi", () => {
  const names: string[] = [];
  const pi = { setSessionName: (name: string) => names.push(name) };
  const session = { path: "/sessions/open.jsonl" } as SessionInfo;
  assert.equal(renameSession(fakeContext(session.path), pi, session, "Open"), true);
  assert.deepEqual(names, ["Open"]);
});

test("a failed rename is reported, not thrown", () => {
  const notices: string[] = [];
  const pi = {
    setSessionName: () => {
      throw new Error("disk full");
    },
  };
  const session = { path: "/sessions/open.jsonl" } as SessionInfo;
  assert.equal(renameSession(fakeContext(session.path, notices), pi, session, "x"), false);
  assert.match(notices[0] ?? "", /Rename failed: disk full/);
});

test("deleting uses the trash command when it succeeds", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-delete-"));
  const path = writeSessionFile(folder);
  const trashCalls: string[][] = [];
  const result = await deleteSessionFile(path, (args) => {
    trashCalls.push(args);
    return { status: 0 };
  });
  assert.deepEqual(result, { deleted: true, method: "trash" });
  assert.deepEqual(trashCalls, [[path]]);
});

test("without a working trash command, the file is removed for good", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-delete-"));
  const path = writeSessionFile(folder);
  const result = await deleteSessionFile(path, () => ({ status: null }));
  assert.deepEqual(result, { deleted: true, method: "unlink" });
  assert.equal(existsSync(path), false);
});

test("a path starting with a dash reaches trash as a path, not an option", async () => {
  const trashCalls: string[][] = [];
  await deleteSessionFile("-rf.jsonl", (args) => {
    trashCalls.push(args);
    return { status: 0 };
  });
  assert.deepEqual(trashCalls, [["--", "-rf.jsonl"]]);
});

test("a failed delete is reported, not thrown", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-delete-"));
  const notAFile = join(folder, "folder.jsonl");
  mkdirSync(notAFile);
  const result = await deleteSessionFile(notAFile, () => ({ status: 1 }));
  assert.equal(result.deleted, false);
});
