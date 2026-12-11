import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FAKE_REPLY_PREFIX } from "./driver/fake-model-extension.ts";
import { createPiSandbox, piCliPath } from "./driver/pi-sandbox.ts";
import { createSessionFromHub, EMPTY_HUB_TEXT, HUB_ENTRY_PATH, HUB_TITLE_TEXT, startHub } from "./hub-run.ts";

const SCENARIO_TIMEOUT_MS = 120_000;

function sessionFiles(agentFolder: string): string[] {
  const sessionsFolder = join(agentFolder, "sessions");
  return readdirSync(sessionsFolder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(sessionsFolder, name));
}

function sessionNamesInFiles(agentFolder: string): string[] {
  return sessionFiles(agentFolder).flatMap((sessionFile) =>
    readFileSync(sessionFile, "utf8")
      .split("\n")
      .filter((line) => line.includes('"session_info"'))
      .map((line) => (JSON.parse(line) as { name?: string }).name ?? ""),
  );
}

function sessionHeader(sessionFile: string): { type: string; parentSession?: string } {
  const firstLine = readFileSync(sessionFile, "utf8").split("\n")[0] ?? "";
  return JSON.parse(firstLine);
}

test("pi --help lists --no-hub, so the extension loads", { timeout: SCENARIO_TIMEOUT_MS }, () => {
  const sandbox = createPiSandbox();
  try {
    const helpText = execFileSync(
      process.execPath,
      [piCliPath(), "--offline", "--no-extensions", "--extension", HUB_ENTRY_PATH, "--help"],
      { cwd: sandbox.workspaceFolder, env: sandbox.environment, encoding: "utf8" },
    );
    assert.match(helpText, /--no-hub/);
  } finally {
    sandbox.dispose();
  }
});

test("a fresh start shows the empty hub, and a prompt goes to the current session", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    const emptyHub = await run.waitForState((state) => !state.restored);
    assert.equal(emptyHub.sessionCount, 0);
    run.terminal.type("hello there");
    run.terminal.press("enter");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}hello there`);
    assert.equal(run.readState()?.restored, true);
    const files = sessionFiles(run.sandbox.agentFolder);
    assert.equal(files.length, 1);
    const header = sessionHeader(files[0] ?? "");
    assert.equal(header.type, "session");
    assert.equal(header.parentSession, undefined, "a new session would name the startup session as parent");
  } finally {
    await run.stop();
  }
});

test("/exit returns to the hub; arrows move the selection and the preview, enter opens", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "first topic");
    await createSessionFromHub(run, "second topic");
    const hub = await run.waitForState((state) => state.sessionCount === 2 && state.previewShown);
    const [secondId, firstId] = hub.matchingSessionIds;
    assert.equal(hub.selectedSessionId, secondId);
    await run.terminal.waitForScreen(`‹ ${FAKE_REPLY_PREFIX}second topic`);
    await run.terminal.waitForScreen("› second topic");
    await run.terminal.waitForScreen(/second topic\s+\d+ messages · (now|\dm)/);
    for (const sessionFile of sessionFiles(run.sandbox.agentFolder)) {
      assert.equal(sessionHeader(sessionFile).parentSession, undefined, "/exit records no parent session");
    }

    run.terminal.press("down");
    await run.waitForState((state) => state.selectedSessionId === firstId);
    await run.terminal.waitForScreen(`‹ ${FAKE_REPLY_PREFIX}first topic`);

    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreenWithout(HUB_TITLE_TEXT);
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}first topic`);
  } finally {
    await run.stop();
  }
});

test("typing filters the list; down picks a match and enter opens it", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "alpha notes");
    await createSessionFromHub(run, "beta notes");
    const hub = await run.waitForState((state) => state.sessionCount === 2);
    const alphaId = hub.matchingSessionIds[1];

    run.terminal.type("alph");
    const filtering = await run.waitForState((state) => state.filter === "alph");
    assert.equal(filtering.mode, "filter");
    assert.deepEqual(filtering.matchingSessionIds, [alphaId]);
    assert.equal(filtering.selectedSessionId, null);

    run.terminal.press("down");
    await run.waitForState((state) => state.matchPicked && state.selectedSessionId === alphaId);
    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}alpha notes`);
    await run.terminal.waitForScreenWithout(HUB_TITLE_TEXT);
  } finally {
    await run.stop();
  }
});

test("typing after a pick clears it, and enter then starts a new session", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "gamma notes");
    run.terminal.type("gam");
    run.terminal.press("down");
    await run.waitForState((state) => state.matchPicked);
    run.terminal.type("m");
    await run.waitForState((state) => state.filter === "gamm" && !state.matchPicked);
    run.terminal.press("enter");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}gamm`);
  } finally {
    await run.stop();
  }
});

test("page up/down move a page of rows and home/end jump to the ends, with pi in full-screen mode", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub({ rows: 16 });
  try {
    for (const topic of ["one", "two", "three", "four", "five"]) {
      await createSessionFromHub(run, `${topic} notes`);
    }
    const hub = await run.waitForState((state) => state.sessionCount === 5);
    const ids = hub.matchingSessionIds;
    const pageSize = hub.sessionRowLimit;
    assert.ok(pageSize < ids.length - 1, `a page (${pageSize}) must be shorter than the list`);

    run.terminal.press("pageDown");
    await run.waitForState((state) => state.selectedSessionId === ids[pageSize]);
    run.terminal.press("end");
    await run.waitForState((state) => state.selectedSessionId === ids[4]);
    run.terminal.press("pageUp");
    await run.waitForState((state) => state.selectedSessionId === ids[4 - pageSize]);
    run.terminal.press("home");
    await run.waitForState((state) => state.selectedSessionId === ids[0]);
  } finally {
    await run.stop();
  }
});

test("ctrl+r on a picked match renames it and keeps the filter", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "alpha notes");
    await createSessionFromHub(run, "beta notes");
    run.terminal.type("beta");
    run.terminal.press("down");
    const picked = await run.waitForState((state) => state.matchPicked);
    const betaId = picked.selectedSessionId;

    run.terminal.press("ctrl+r");
    await run.waitForState((state) => state.mode === "rename" && state.editorText === "");
    run.terminal.type("Beta renamed");
    run.terminal.press("enter");
    const afterRename = await run.waitForState((state) => state.mode === "filter");
    assert.equal(afterRename.editorText, "beta");
    assert.deepEqual(afterRename.matchingSessionIds, [betaId]);
    await run.terminal.waitForScreen("Beta renamed");
    assert.deepEqual(sessionNamesInFiles(run.sandbox.agentFolder), ["Beta renamed"]);
  } finally {
    await run.stop();
  }
});

test("a session cloned with /clone is nested under its source", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "source notes");
    await createSessionFromHub(run, "unrelated notes");
    const hub = await run.waitForState((state) => state.sessionCount === 2);
    const sourceId = hub.matchingSessionIds[1];
    run.terminal.press("down");
    await run.waitForState((state) => state.selectedSessionId === sourceId);
    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}source notes`);

    run.terminal.type("/clone");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.terminal.waitForQuiet(500);
    run.terminal.type("/exit");
    run.terminal.press("enter");
    const withFork = await run.waitForState((state) => !state.restored && state.sessionCount === 3);

    const cloneId = withFork.matchingSessionIds.find((id) => !hub.matchingSessionIds.includes(id));
    const sourceIndex = withFork.matchingSessionIds.indexOf(sourceId ?? "");
    assert.equal(
      withFork.matchingSessionIds[sourceIndex + 1],
      cloneId,
      "the clone is listed under its source",
    );
    await run.terminal.waitForScreen(/└─ source notes/);
    const forkHeaders = sessionFiles(run.sandbox.agentFolder)
      .map(sessionHeader)
      .filter((header) => header.parentSession !== undefined);
    assert.equal(forkHeaders.length, 1);
  } finally {
    await run.stop();
  }
});

test("text matching nothing points at /resume", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "delta notes");
    run.terminal.type("zzz");
    const state = await run.waitForState((hubState) => hubState.filter === "zzz");
    assert.deepEqual(state.matchingSessionIds, []);
    await run.terminal.waitForScreen("/resume");
  } finally {
    await run.stop();
  }
});

test("tab opens pi's picker on all folders and esc returns to the hub", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "epsilon notes");
    run.terminal.press("tab");
    await run.terminal.waitForScreen("Resume Session (All)");
    run.terminal.press("escape");
    await run.terminal.waitForScreenWithout("Resume Session");
    await run.terminal.waitForScreen(HUB_TITLE_TEXT);
  } finally {
    await run.stop();
  }
});

test("picking a session in pi's picker opened with tab switches to it and closes the hub", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "theta notes");
    run.terminal.press("tab");
    await run.terminal.waitForScreen("Resume Session (All)");
    await run.terminal.waitForScreen("theta notes");
    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreenWithout("Resume Session");
    await run.terminal.waitForScreen(`${FAKE_REPLY_PREFIX}theta notes`);
  } finally {
    await run.stop();
  }
});

test("a second start in the same sandbox does not see the first run's hub state", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const sandbox = createPiSandbox();
  try {
    const firstRun = startHub({ sandbox });
    await firstRun.waitForState((state) => !state.restored);
    await firstRun.stop();
    const secondRun = startHub({ sandbox, args: ["--no-hub"] });
    try {
      await secondRun.terminal.waitForScreen("fake-model");
      await secondRun.terminal.waitForQuiet(500);
      assert.equal(secondRun.readState(), undefined);
    } finally {
      await secondRun.stop();
    }
  } finally {
    sandbox.dispose();
  }
});

test("ctrl+r renames the selected session; esc cancels a rename", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "zeta notes");
    run.terminal.press("ctrl+r");
    await run.waitForState((state) => state.mode === "rename");
    run.terminal.press("ctrl+u");
    run.terminal.type("Renamed zeta");
    run.terminal.press("enter");
    await run.waitForState((state) => state.mode === "browse" && state.editorText === "");
    await run.terminal.waitForScreen("Renamed zeta");
    assert.deepEqual(sessionNamesInFiles(run.sandbox.agentFolder), ["Renamed zeta"]);

    run.terminal.press("ctrl+r");
    await run.waitForState((state) => state.mode === "rename");
    run.terminal.type(" discarded");
    run.terminal.press("escape");
    await run.waitForState((state) => state.mode === "browse" && !state.restored);
    await run.terminal.waitForScreenWithout("discarded");
    assert.deepEqual(sessionNamesInFiles(run.sandbox.agentFolder), ["Renamed zeta"]);
  } finally {
    await run.stop();
  }
});

test("ctrl+d asks before deleting a session; esc keeps it and enter deletes it", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "keep notes");
    await createSessionFromHub(run, "doomed notes");
    assert.equal(sessionFiles(run.sandbox.agentFolder).length, 2);

    run.terminal.press("ctrl+d");
    await run.waitForState((state) => state.mode === "delete");
    await run.terminal.waitForScreen('delete "doomed notes"?');
    run.terminal.press("escape");
    await run.waitForState((state) => state.mode === "browse" && !state.restored);
    assert.equal(sessionFiles(run.sandbox.agentFolder).length, 2);

    run.terminal.press("ctrl+d");
    await run.waitForState((state) => state.mode === "delete");
    run.terminal.press("enter");
    await run.waitForState((state) => state.mode === "browse" && state.sessionCount === 1);
    await run.terminal.waitForScreen(/"doomed notes" (deleted permanently|moved to the trash)/);
    assert.equal(sessionFiles(run.sandbox.agentFolder).length, 1);
    assert.equal(run.terminal.hasExited(), false);
  } finally {
    await run.stop();
  }
});

test("ctrl+d on an empty hub does not quit pi", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.press("ctrl+d");
    await run.terminal.waitForQuiet(500);
    assert.equal(run.terminal.hasExited(), false);
    assert.equal(run.readState()?.restored, false);
  } finally {
    await run.stop();
  }
});

test("slash commands and !bash run from the hub", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("!echo hub-bash-$((40+2))");
    run.terminal.press("enter");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreen("hub-bash-42");
  } finally {
    await run.stop();
  }
});

test("/model opens pi's model picker from the hub", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("/model");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.terminal.waitForScreen("Fake model for end-to-end tests");
  } finally {
    await run.stop();
  }
});

test("esc leaves the hub and keeps the typed text", { timeout: SCENARIO_TIMEOUT_MS }, async () => {
  const run = startHub();
  try {
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
    run.terminal.type("keep this text");
    await run.waitForState((state) => state.editorText === "keep this text");
    run.terminal.press("escape");
    await run.waitForState((state) => state.restored);
    await run.terminal.waitForScreenWithout(HUB_TITLE_TEXT);
    await run.terminal.waitForScreen("keep this text");
  } finally {
    await run.stop();
  }
});

test("a small terminal drops the preview first and keeps the input box", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub();
  try {
    await createSessionFromHub(run, "eta notes");
    await run.waitForState((state) => state.previewShown);

    run.terminal.resize(30, run.terminal.rows);
    await run.terminal.waitForQuiet();
    assert.equal(run.terminal.hasExited(), false);
    await run.terminal.waitForScreen(HUB_TITLE_TEXT);

    run.terminal.resize(30, 14);
    const shortHub = await run.waitForState((state) => !state.previewShown);
    assert.ok(shortHub.sessionRowLimit >= 3);
    const screen = await run.terminal.waitForQuiet();
    assert.equal(run.terminal.hasExited(), false);
    assert.match(screen, /─{10,}/);
  } finally {
    await run.stop();
  }
});

test("--no-hub starts without the hub, and /hub still opens it", {
  timeout: SCENARIO_TIMEOUT_MS,
}, async () => {
  const run = startHub({ args: ["--no-hub"] });
  try {
    await run.terminal.waitForScreen("fake-model");
    await run.terminal.waitForQuiet(500);
    assert.equal(run.readState(), undefined);
    assert.doesNotMatch(run.terminal.screenText(), new RegExp(HUB_TITLE_TEXT));
    run.terminal.type("/hub");
    await run.terminal.waitForQuiet();
    run.terminal.press("enter");
    await run.terminal.waitForScreen(EMPTY_HUB_TEXT);
  } finally {
    await run.stop();
  }
});
