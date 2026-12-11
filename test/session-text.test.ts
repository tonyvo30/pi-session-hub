import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import {
  filterFromEditorText,
  relativeTimeLabel,
  sessionDescription,
  sessionLabel,
  sessionMatchesFilter,
  shortenHomePath,
  stripTerminalControlText,
} from "../src/session-text.ts";

const isControlCharacter = (character: string): boolean => {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
};
const hasControlCharacters = (text: string): boolean => [...text].some(isControlCharacter);
const HOSTILE_TEXT = "red \x1b[31mtext\x1b[0m\x1b]0;window title\x07 \u009b2J end\nnext line";

function makeSession(overrides: Partial<SessionInfo>): SessionInfo {
  return {
    id: "0123456789abcdef",
    firstMessage: "(no messages)",
    messageCount: 2,
    modified: new Date(),
    ...overrides,
  } as SessionInfo;
}

test("strips escape sequences and control characters", () => {
  const cleaned = stripTerminalControlText(HOSTILE_TEXT);
  assert.ok(!hasControlCharacters(cleaned), JSON.stringify(cleaned));
  assert.ok(cleaned.includes("text") && cleaned.includes("end"));
});

test("session labels from names and first messages are terminal-safe single lines", () => {
  for (const session of [makeSession({ name: HOSTILE_TEXT }), makeSession({ firstMessage: HOSTILE_TEXT })]) {
    assert.ok(!hasControlCharacters(sessionLabel(session)));
  }
});

test("session label falls back to the short id", () => {
  assert.equal(sessionLabel(makeSession({})), "#01234567");
});

test("session description shows the message count and a short age, as pi's picker does", () => {
  const now = Date.now();
  const description = (messageCount: number, minutesAgo: number): string =>
    sessionDescription(makeSession({ messageCount, modified: new Date(now - minutesAgo * 60_000) }), now);
  assert.equal(description(1, 0), "1 message · now");
  assert.equal(description(3, 5), "3 messages · 5m");
  assert.equal(description(3, 3 * 60), "3 messages · 3h");
  assert.equal(description(3, 2 * 1440), "3 messages · 2d");
  assert.equal(description(3, 15 * 1440), "3 messages · 2w");
  assert.equal(description(3, 95 * 1440), "3 messages · 3mo");
  assert.equal(description(3, 800 * 1440), "3 messages · 2y");
});

test("relative time labels step from minutes to days", () => {
  const now = Date.now();
  assert.equal(relativeTimeLabel(new Date(now - 5 * 60_000), now), "5m ago");
  assert.equal(relativeTimeLabel(new Date(now - 2 * 86_400_000), now), "2d ago");
});

test("shortens home paths, ignoring case on Windows only", () => {
  assert.equal(shortenHomePath("C:\\Users\\Name\\project", "C:\\Users\\Name", "win32"), "~\\project");
  assert.equal(shortenHomePath("c:/users/name/project", "C:\\Users\\Name", "win32"), "~/project");
  assert.equal(shortenHomePath("/home/name", "/home/name", "linux"), "~");
  assert.equal(shortenHomePath("/home/Name/x", "/home/name", "linux"), "/home/Name/x");
  assert.equal(shortenHomePath("/home/namesake", "/home/name", "linux"), "/home/namesake");
});

test("editor text filters only when it is a single line that is not a command", () => {
  assert.equal(filterFromEditorText("  Login Bug "), "login bug");
  assert.equal(filterFromEditorText("/model"), "");
  assert.equal(filterFromEditorText("!ls"), "");
  assert.equal(filterFromEditorText("first line\nsecond line"), "");
  assert.equal(filterFromEditorText(""), "");
});

test("sessions match a filter by name, first message or id prefix, ignoring case", () => {
  const session = makeSession({ name: "Auth Refactor", firstMessage: "Fix the LOGIN bug" });
  assert.ok(sessionMatchesFilter(session, "auth"));
  assert.ok(sessionMatchesFilter(session, "login"));
  assert.ok(sessionMatchesFilter(session, "01234567"));
  assert.ok(!sessionMatchesFilter(session, "billing"));
});
