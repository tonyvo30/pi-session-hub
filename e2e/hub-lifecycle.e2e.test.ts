import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAKE_REPLY_PREFIX, SLOW_PROMPT_PREFIX } from "./driver/fake-model-extension.ts";
import { createPiSandbox, piArguments } from "./driver/pi-sandbox.ts";
import {
  createSessionFromHub,
  EMPTY_HUB_TEXT,
  HUB_ENTRY_PATH,
  HUB_TITLE_TEXT,
  screenShowsIgnoringWrapping,
  startHub,
} from "./hub-run.ts";

const SCENARIO_TIMEOUT_MS = 120_000;
const CANCEL_NEW_SESSION_EXTENSION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "cancel-new-session-extension.ts",
);

function sessionFiles(agentFolder: string): string[] {
  const sessionsFolder = join(agentFolder, "sessions");
  return readdirSync(sessionsFolder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(sessionsFolder, name));
}

test("/exit in an empty session quits pi", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("/exit");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    assert.equal(await run.terminal.waitForExit(), 0);
  } finally {
    await run.stop();
  }
});

test("/quit while the hub is open shuts pi down and the hub records that it closed", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "before quitting");
    run.terminal.type("/quit");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    assert.equal(await run.terminal.waitForExit(), 0);
    assert.equal(run.readState()?.restored, true);
  } finally {
    await run.stop();
  }
});

test("/exit says so when an extension cancels the new session, and stays in the session", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub({ extensionPaths: [CANCEL_NEW_SESSION_EXTENSION_PATH] });
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("kept topic");
    run.terminal.press("enter");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}kept topic`);
    run.terminal.type("/exit");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.terminal.waitForScreen(screenShowsIgnoringWrapping("Session switch canceled"));
    await run.terminal.waitForQuiet(500);
    assert.equal(run.readState()?.restored, true, "the hub did not open again");
    assert.equal(sessionFiles(run.sandbox.agentFolder).length, 1);
  } finally {
    await run.stop();
  }
});

test("a prompt typed in the hub comes back when an extension cancels its new session", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub({ extensionPaths: [CANCEL_NEW_SESSION_EXTENSION_PATH] });
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("first topic");
    run.terminal.press("enter");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}first topic`);
    run.terminal.type("/hub");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.waitForState((state) => !state.restored && state.sessionCount === 1);

    run.terminal.type("second topic");
    run.terminal.press("enter");
    await run.terminal.waitForScreen(screenShowsIgnoringWrapping("New session canceled"));
    await run.terminal.waitForScreen("second topic");
    await run.terminal.waitForQuiet(500);
    assert.doesNotMatch(run.terminal.screenText(), new RegExp(`${FAKE_REPLY_PREFIX}second topic`));
    assert.equal(sessionFiles(run.sandbox.agentFolder).length, 1);
  } finally {
    await run.stop();
  }
});

test("/hub while pi is answering stops the reply and opens the hub", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type(`${SLOW_PROMPT_PREFIX}long question`);
    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreen("long question");
    run.terminal.type("/hub");
    await run.terminal.waitForScreen("/hub");
    run.terminal.press("enter");
    await run.waitForState((state) => !state.restored, { timeoutMs: 20_000 });
    await run.terminal.waitForScreen(HUB_TITLE_TEXT);
    assert.equal(run.terminal.hasExited(), false);
    assert.doesNotMatch(run.terminal.output(), /Fake reply to: \[slow\]/, "the slow reply was stopped");
  } finally {
    await run.stop();
  }
});

test("pi -c continues the last session without the hub", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const sandbox = createPiSandbox();
  try {
    const firstRun = startHub({ sandbox });
    await createSessionFromHub(firstRun, "earlier topic");
    await firstRun.stop();

    const continued = startHub({ sandbox, args: ["-c"] });
    try {
      await continued.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}earlier topic`);
      await continued.terminal.waitForQuiet(500);
      assert.equal(continued.readState(), undefined, "the hub never opened");
      assert.doesNotMatch(continued.terminal.screenText(), new RegExp(HUB_TITLE_TEXT));
    } finally {
      await continued.stop();
    }
  } finally {
    sandbox.dispose();
  }
});

test("/new from the normal editor starts a session without opening the hub", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("a topic");
    run.terminal.press("enter");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}a topic`);
    run.terminal.type("/new");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.terminal.waitForScreenWithout(`${FAKE_REPLY_PREFIX}a topic`);
    await run.terminal.waitForQuiet(500);
    assert.equal(run.readState()?.restored, true, "the hub did not open again");
  } finally {
    await run.stop();
  }
});

test("a corrupted session file does not stop the hub listing the others", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const sandbox = createPiSandbox();
  try {
    const firstRun = startHub({ sandbox });
    await createSessionFromHub(firstRun, "intact topic");
    await firstRun.stop();
    const [intactFile] = sessionFiles(sandbox.agentFolder);
    writeFileSync(join(dirname(intactFile ?? ""), "corrupted.jsonl"), "{not json\n\u0000\u0001 garbage\n");

    const secondRun = startHub({ sandbox });
    try {
      const hub = await secondRun.waitForState((state) => !state.restored);
      assert.equal(hub.sessionCount, 1);
      await secondRun.terminal.waitForScreen("intact topic");
      assert.equal(secondRun.terminal.hasExited(), false);
    } finally {
      await secondRun.stop();
    }
  } finally {
    sandbox.dispose();
  }
});

test("print mode answers without the hub, and /hub there does nothing", {
  timeout: SCENARIO_TIMEOUT_MS,
}, () => {
  const sandbox = createPiSandbox();
  try {
    const runPrintMode = (prompt: string): string =>
      execFileSync(process.execPath, piArguments([HUB_ENTRY_PATH], ["-p", prompt]), {
        cwd: sandbox.workspaceFolder,
        env: sandbox.environment,
        encoding: "utf8",
        timeout: 60_000,
      });
    const answer = runPrintMode("hello in print mode");
    assert.match(answer, new RegExp(`${FAKE_REPLY_PREFIX}hello in print mode`));
    assert.doesNotMatch(answer, new RegExp(HUB_TITLE_TEXT));
    assert.doesNotMatch(runPrintMode("/hub"), new RegExp(HUB_TITLE_TEXT));
  } finally {
    sandbox.dispose();
  }
});
