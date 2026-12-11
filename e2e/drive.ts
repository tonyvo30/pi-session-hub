import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { HubStateSnapshot } from "../src/hub-state-probe.ts";
import { isKeyName, KEY_SEQUENCES } from "./driver/pi-terminal.ts";
import { createSessionFromHub, type HubRun, startHub } from "./hub-run.ts";

const USAGE = `Drive the hub headlessly in a sandboxed pi and print what it shows.

Usage:
  npm run drive -- --steps '<json array>' [options]
  npm run drive -- --steps-file <file.json> [options]

Options:
  --columns <n>   terminal width (default 100)
  --rows <n>      terminal height (default 30)
  --no-hub        start pi with --no-hub
  --keep          keep the sandbox folder and print its path
  --json          print snapshots as JSON instead of text

Steps (one action per object, run in order):
  {"type": "text"}                 type text
  {"press": "enter", "repeat": 2}  press a key: ${Object.keys(KEY_SEQUENCES).join(", ")}
  {"waitFor": "text"}              wait until the screen shows the text
  {"waitForRegex": "pattern"}      wait until the screen matches the regular expression
  {"waitForGone": "text"}          wait until the screen no longer shows the text
  {"waitForQuiet": 300}            wait until pi has drawn nothing for this many ms
  {"resize": [columns, rows]}      resize the terminal
  {"createSession": "prompt"}      from the hub: send the prompt, then /exit back to the hub
  {"snapshot": "label"}            record the screen and the hub state

The model is a fake that replies "Fake reply to: <prompt>". A final snapshot is always recorded.
Example:
  npm run drive -- --steps '[{"createSession":"first"},{"press":"down"},{"snapshot":"moved"}]'`;

type Step =
  | { type: string }
  | { press: string; repeat?: number }
  | { waitFor: string }
  | { waitForRegex: string }
  | { waitForGone: string }
  | { waitForQuiet: number }
  | { resize: [number, number] }
  | { createSession: string }
  | { snapshot: string };

interface Snapshot {
  label: string;
  screen: string;
  hubState: HubStateSnapshot | undefined;
  piExited: boolean;
}

const QUIET_PERIOD_BEFORE_SNAPSHOT_MS = 200;
const STEP_NAMES = [
  "type",
  "press",
  "waitFor",
  "waitForRegex",
  "waitForGone",
  "waitForQuiet",
  "resize",
  "createSession",
  "snapshot",
];

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function stepValueProblem(name: string, step: Record<string, unknown>): string | undefined {
  const value = step[name];
  if (name === "press") {
    if (typeof value !== "string" || !isKeyName(value)) return `"press" must be one of the key names`;
    if (step.repeat !== undefined && !isPositiveInteger(step.repeat))
      return `"repeat" must be a positive integer`;
    return undefined;
  }
  if (name === "resize") {
    const isSize = Array.isArray(value) && value.length === 2 && value.every(isPositiveInteger);
    return isSize ? undefined : `"resize" must be [columns, rows] with positive integers`;
  }
  if (name === "waitForQuiet")
    return isPositiveInteger(value) ? undefined : `"waitForQuiet" must be milliseconds`;
  return typeof value === "string" ? undefined : `"${name}" must be a string`;
}

function parseSteps(json: string): Step[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) throw new Error("Steps must be a JSON array");
  return parsed.map((step: unknown, index) => {
    const isObject = typeof step === "object" && step !== null && !Array.isArray(step);
    const names = isObject ? Object.keys(step).filter((key) => STEP_NAMES.includes(key)) : [];
    const [name] = names;
    if (names.length !== 1 || name === undefined) {
      throw new Error(
        `Step ${index + 1} needs exactly one of ${STEP_NAMES.join(", ")}: ${JSON.stringify(step)}`,
      );
    }
    const problem = stepValueProblem(name, step as Record<string, unknown>);
    if (problem) throw new Error(`Step ${index + 1} ${JSON.stringify(step)}: ${problem}`);
    return step as Step;
  });
}

function parseTerminalSize(optionName: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const size = Number(value);
  if (!isPositiveInteger(size)) throw new Error(`--${optionName} must be a positive integer, got "${value}"`);
  return size;
}

async function takeSnapshot(run: HubRun, label: string): Promise<Snapshot> {
  let note = "";
  if (!run.terminal.hasExited()) {
    try {
      await run.terminal.waitForQuiet(QUIET_PERIOD_BEFORE_SNAPSHOT_MS);
    } catch {
      note = " (pi was still drawing)";
    }
  }
  return {
    label: `${label}${note}`,
    screen: run.terminal.screenLines().join("\n").trimEnd(),
    hubState: run.readState(),
    piExited: run.terminal.hasExited(),
  };
}

async function runStep(run: HubRun, step: Step, snapshots: Snapshot[]): Promise<void> {
  const { terminal } = run;
  if ("type" in step) terminal.type(step.type);
  else if ("press" in step) {
    if (!isKeyName(step.press)) throw new Error(`Unknown key "${step.press}"`);
    terminal.press(step.press, step.repeat ?? 1);
  } else if ("waitFor" in step) await terminal.waitForScreen(step.waitFor);
  else if ("waitForRegex" in step) await terminal.waitForScreen(new RegExp(step.waitForRegex));
  else if ("waitForGone" in step) await terminal.waitForScreenWithout(step.waitForGone);
  else if ("waitForQuiet" in step) await terminal.waitForQuiet(step.waitForQuiet);
  else if ("resize" in step) terminal.resize(step.resize[0], step.resize[1]);
  else if ("createSession" in step) await createSessionFromHub(run, step.createSession);
  else snapshots.push(await takeSnapshot(run, step.snapshot));
}

function printSnapshots(snapshots: Snapshot[], asJson: boolean): void {
  if (asJson) {
    console.log(JSON.stringify(snapshots, null, 2));
    return;
  }
  for (const snapshot of snapshots) {
    console.log(`===== ${snapshot.label}${snapshot.piExited ? " (pi exited)" : ""} =====`);
    console.log(snapshot.screen);
    console.log(`----- hub state -----`);
    console.log(JSON.stringify(snapshot.hubState ?? null));
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      steps: { type: "string" },
      "steps-file": { type: "string" },
      columns: { type: "string" },
      rows: { type: "string" },
      "no-hub": { type: "boolean", default: false },
      keep: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const stepsJson = values["steps-file"] ? readFileSync(values["steps-file"], "utf8") : values.steps;
  if (values.help || !stepsJson) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }
  const steps = parseSteps(stepsJson);
  const columns = parseTerminalSize("columns", values.columns);
  const rows = parseTerminalSize("rows", values.rows);
  const run = startHub({ args: values["no-hub"] ? ["--no-hub"] : [], columns, rows });
  const snapshots: Snapshot[] = [];
  let failure: unknown;
  try {
    for (const [index, step] of steps.entries()) {
      try {
        await runStep(run, step, snapshots);
      } catch (error) {
        failure = new Error(`Step ${index + 1} ${JSON.stringify(step)} failed: ${String(error)}`);
        break;
      }
    }
    snapshots.push(await takeSnapshot(run, failure ? "at failure" : "final"));
  } finally {
    await run.stop({ keepSandbox: values.keep });
  }
  printSnapshots(snapshots, values.json);
  if (values.keep) console.log(`sandbox kept at ${run.sandbox.rootFolder}`);
  if (failure) {
    console.error(String(failure));
    return 1;
  }
  return 0;
}

function exitAfterOutputIsWritten(exitCode: number): void {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(exitCode)));
}

// platform: node-pty can keep Windows console handles open after pi exits, so the process exits itself.
main().then(exitAfterOutputIsWritten, (error) => {
  console.error(String(error));
  exitAfterOutputIsWritten(1);
});
