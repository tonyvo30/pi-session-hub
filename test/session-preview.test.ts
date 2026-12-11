import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findLastExchange, readSessionPreview, SessionPreviewCache } from "../src/session-preview.ts";

const messageLine = (role: string, content: unknown): string =>
  JSON.stringify({ type: "message", message: { role, content } });

test("finds the last user message and the last reply after it", () => {
  const lines = [
    JSON.stringify({ type: "session", id: "x" }),
    messageLine("user", "first question"),
    messageLine("assistant", [{ type: "text", text: "first answer" }]),
    messageLine("user", [{ type: "text", text: "second question" }]),
    messageLine("assistant", [{ type: "text", text: "thinking out loud" }]),
    messageLine("toolResult", "file contents"),
    messageLine("assistant", [
      { type: "toolCall", name: "read" },
      { type: "text", text: "final answer" },
    ]),
    "",
  ];
  assert.deepEqual(findLastExchange(lines), {
    lastUserText: "second question",
    lastAssistantText: "final answer",
  });
});

test("a user message without a reply yet has no assistant text", () => {
  const lines = [messageLine("assistant", "old answer"), messageLine("user", "waiting")];
  assert.deepEqual(findLastExchange(lines), { lastUserText: "waiting" });
});

test("skips malformed lines, other entry types and messages without text", () => {
  const lines = [
    messageLine("user", "question"),
    "{not json",
    JSON.stringify({ type: "custom_message", content: "hidden" }),
    messageLine("assistant", [{ type: "toolCall", name: "bash" }]),
  ];
  assert.deepEqual(findLastExchange(lines), { lastUserText: "question" });
});

test("reads only the tail of a large session file and drops its partial first line", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-preview-"));
  const path = join(folder, "session.jsonl");
  const padding = messageLine("user", "x".repeat(300 * 1024));
  writeFileSync(path, `${padding}\n${messageLine("user", "recent")}\n${messageLine("assistant", "reply")}\n`);
  assert.deepEqual(await readSessionPreview(path), {
    lastUserText: "recent",
    lastAssistantText: "reply",
  });
});

test("the cache loads each session once and treats read errors as an empty preview", async () => {
  let reads = 0;
  let loadedCount = 0;
  const cache = new SessionPreviewCache(
    async (path) => {
      reads++;
      if (path === "broken") throw new Error("unreadable");
      return { lastUserText: path };
    },
    () => loadedCount++,
    0,
  );
  const session = { path: "a", modified: new Date(1) };
  assert.equal(cache.previewFor(session), undefined);
  assert.equal(cache.previewFor(session), undefined);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(cache.previewFor(session), { lastUserText: "a" });
  assert.equal(reads, 1);
  assert.equal(loadedCount, 1);

  cache.previewFor({ path: "broken", modified: new Date(1) });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(cache.previewFor({ path: "broken", modified: new Date(1) }), {});
});

test("a disposed cache starts no more reads", async () => {
  let reads = 0;
  const cache = new SessionPreviewCache(
    async () => {
      reads++;
      return {};
    },
    () => {},
    0,
  );
  cache.dispose();
  cache.previewFor({ path: "a", modified: new Date(1) });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(reads, 0);
});
