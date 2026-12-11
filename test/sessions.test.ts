import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { findSessionByIdOrPrefix, hasMessagesOrUnreadable } from "../src/sessions.ts";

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
