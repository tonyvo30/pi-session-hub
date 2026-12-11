import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { inheritedEnvironment } from "./driver/pi-sandbox.ts";
import { PiTerminal } from "./driver/pi-terminal.ts";

const DRIVER_TEST_TIMEOUT_MS = 30_000;

function startScript(script: string, size: { columns?: number; rows?: number } = {}): PiTerminal {
  return PiTerminal.start({
    command: process.execPath,
    args: ["-e", script],
    cwd: tmpdir(),
    environment: inheritedEnvironment(),
    ...size,
  });
}

test("waitForScreen resolves once the text is drawn", { timeout: DRIVER_TEST_TIMEOUT_MS }, async () => {
  const terminal = startScript(
    `setTimeout(() => console.log("ready now"), 300); setTimeout(() => {}, 10000);`,
  );
  try {
    const screen = await terminal.waitForScreen("ready now", { timeoutMs: 5_000 });
    assert.match(screen, /ready now/);
  } finally {
    await terminal.stop();
  }
});

test("waitForScreen times out with the last screen in the error", {
  timeout: DRIVER_TEST_TIMEOUT_MS,
}, async () => {
  const terminal = startScript(`console.log("something else"); setTimeout(() => {}, 10000);`);
  try {
    await terminal.waitForScreen("something else", { timeoutMs: 5_000 });
    await assert.rejects(terminal.waitForScreen("never drawn", { timeoutMs: 300 }), (error: Error) => {
      assert.match(error.message, /Timed out waiting for "never drawn"/);
      assert.match(error.message, /Last screen:\n[\s\S]*something else/);
      return true;
    });
  } finally {
    await terminal.stop();
  }
});

test("waitForScreen fails at once when the program exits, without waiting for the timeout", {
  timeout: DRIVER_TEST_TIMEOUT_MS,
}, async () => {
  const terminal = startScript(`console.log("bye"); process.exit(3);`);
  try {
    const startedAt = Date.now();
    await assert.rejects(terminal.waitForScreen("never drawn", { timeoutMs: 20_000 }), /exited with code 3/);
    assert.ok(Date.now() - startedAt < 10_000, "the wait stopped when the program exited");
  } finally {
    await terminal.stop();
  }
});

test("waitForQuiet times out while output never stops, and returns once it does", {
  timeout: DRIVER_TEST_TIMEOUT_MS,
}, async () => {
  const terminal = startScript(
    `const timer = setInterval(() => process.stdout.write("."), 20); setTimeout(() => clearInterval(timer), 1500); setTimeout(() => {}, 10000);`,
  );
  try {
    await assert.rejects(terminal.waitForQuiet(200, { timeoutMs: 600 }), /kept drawing/);
    const screen = await terminal.waitForQuiet(200, { timeoutMs: 5_000 });
    assert.match(screen, /\.{5,}/);
  } finally {
    await terminal.stop();
  }
});

test("waitForQuiet counts input as activity", { timeout: DRIVER_TEST_TIMEOUT_MS }, async () => {
  const terminal = startScript(`setTimeout(() => {}, 10000);`);
  try {
    await terminal.waitForQuiet(100, { timeoutMs: 5_000 });
    terminal.type("x");
    const startedAt = Date.now();
    await terminal.waitForQuiet(400, { timeoutMs: 5_000 });
    assert.ok(Date.now() - startedAt >= 350, "the quiet period started again after the keystroke");
  } finally {
    await terminal.stop();
  }
});

test("waitForExit returns the exit code, and times out while the program runs", {
  timeout: DRIVER_TEST_TIMEOUT_MS,
}, async () => {
  const exiting = startScript(`setTimeout(() => process.exit(7), 200);`);
  try {
    assert.equal(await exiting.waitForExit({ timeoutMs: 5_000 }), 7);
    assert.equal(exiting.hasExited(), true);
  } finally {
    await exiting.stop();
  }
  const running = startScript(`setTimeout(() => {}, 10000);`);
  try {
    await assert.rejects(running.waitForExit({ timeoutMs: 300 }), /did not exit within 300 ms/);
    assert.equal(running.hasExited(), false);
  } finally {
    await running.stop();
  }
});

test("resize reaches the program and the emulated screen", { timeout: DRIVER_TEST_TIMEOUT_MS }, async () => {
  const terminal = startScript(
    `process.stdin.setRawMode(true);
     process.stdin.resume();
     console.log("size " + process.stdout.columns + "x" + process.stdout.rows);
     process.stdout.on("resize", () => console.log("size " + process.stdout.columns + "x" + process.stdout.rows));
     setTimeout(() => {}, 10000);`,
    { columns: 80, rows: 24 },
  );
  try {
    await terminal.waitForScreen("size 80x24", { timeoutMs: 5_000 });
    terminal.resize(60, 20);
    assert.equal(terminal.columns, 60);
    assert.equal(terminal.rows, 20);
    await terminal.waitForScreen("size 60x20", { timeoutMs: 5_000 });
  } finally {
    await terminal.stop();
  }
});

test("typed text and named keys reach the program's input", { timeout: DRIVER_TEST_TIMEOUT_MS }, async () => {
  const terminal = startScript(
    `process.stdin.setRawMode(true); process.stdin.on("data", (data) => console.log("got " + JSON.stringify(data.toString())));`,
  );
  try {
    terminal.type("hi");
    await terminal.waitForScreen('got "hi"', { timeoutMs: 5_000 });
    terminal.press("ctrl+r");
    await terminal.waitForScreen('got "\\u0012"', { timeoutMs: 5_000 });
  } finally {
    await terminal.stop();
  }
});

test("stop ends a running program, and is safe after the program exited on its own or twice", {
  timeout: DRIVER_TEST_TIMEOUT_MS,
}, async () => {
  const running = startScript(`setInterval(() => {}, 1000);`);
  await running.stop();
  assert.equal(running.hasExited(), true);
  await running.stop();

  const crashing = startScript(`throw new Error("boom");`);
  await crashing.waitForExit({ timeoutMs: 5_000 });
  assert.notEqual(await crashing.waitForExit(), 0);
  await crashing.stop();
});
