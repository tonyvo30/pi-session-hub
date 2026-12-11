import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HubStateProbe, type HubStateSnapshot } from "../src/hub-state-probe.ts";

function snapshot(overrides: Partial<HubStateSnapshot> = {}): HubStateSnapshot {
  return {
    restored: false,
    mode: "browse",
    editorText: "",
    filter: "",
    matchPicked: false,
    selectedSessionId: "session-a",
    matchingSessionIds: ["session-a", "session-b"],
    sessionCount: 2,
    sessionRowLimit: 8,
    previewShown: true,
    ...overrides,
  };
}

test("without a state file the probe is disabled and writes nothing", () => {
  const probe = new HubStateProbe(undefined);
  assert.equal(probe.isEnabled(), false);
  probe.record(snapshot());
});

test("an empty state file name counts as no state file", () => {
  assert.equal(new HubStateProbe("").isEnabled(), false);
});

test("the probe writes the snapshot as one JSON line", () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-state-probe-"));
  try {
    const stateFile = join(folder, "state.json");
    const probe = new HubStateProbe(stateFile);
    probe.record(snapshot({ mode: "filter", filter: "abc" }));
    const written = readFileSync(stateFile, "utf8");
    assert.ok(written.endsWith("\n"));
    assert.deepEqual(JSON.parse(written), snapshot({ mode: "filter", filter: "abc" }));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the probe skips writing an unchanged snapshot", () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-state-probe-"));
  try {
    const stateFile = join(folder, "state.json");
    const probe = new HubStateProbe(stateFile);
    probe.record(snapshot());
    const longAgo = new Date(2000, 0, 1);
    utimesSync(stateFile, longAgo, longAgo);
    probe.record(snapshot());
    assert.equal(statSync(stateFile).mtime.getFullYear(), 2000);
    probe.record(snapshot({ editorText: "x" }));
    assert.notEqual(statSync(stateFile).mtime.getFullYear(), 2000);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a state file in a missing folder does not throw", () => {
  const stateFile = join(tmpdir(), "hub-state-probe-missing-folder", "nested", "state.json");
  const probe = new HubStateProbe(stateFile);
  probe.record(snapshot());
  assert.equal(existsSync(stateFile), false);
});
