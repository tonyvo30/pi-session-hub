import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUB_STATE_FILE_VARIABLE, type HubStateSnapshot } from "../src/hub-state-probe.ts";
import { FAKE_REPLY_PREFIX } from "./driver/fake-model-extension.ts";
import { createPiSandbox, launchPi, type PiSandbox } from "./driver/pi-sandbox.ts";
import type { PiTerminal, WaitOptions } from "./driver/pi-terminal.ts";

export const HUB_ENTRY_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "index.ts");
export const HUB_TITLE_TEXT = "pi hub";
export const EMPTY_HUB_TEXT = "no saved sessions for this directory yet";

const STATE_POLL_INTERVAL_MS = 25;
const DEFAULT_STATE_TIMEOUT_MS = 15_000;

export interface HubRunOptions {
  sandbox?: PiSandbox;
  extensionPaths?: string[];
  args?: string[];
  columns?: number;
  rows?: number;
}

export interface HubRun {
  sandbox: PiSandbox;
  terminal: PiTerminal;
  stateFile: string;
  readState(): HubStateSnapshot | undefined;
  waitForState(
    predicate: (state: HubStateSnapshot) => boolean,
    options?: WaitOptions,
  ): Promise<HubStateSnapshot>;
  stop(options?: { keepSandbox?: boolean }): Promise<void>;
}

export function startHub(options: HubRunOptions = {}): HubRun {
  const ownsSandbox = options.sandbox === undefined;
  const sandbox = options.sandbox ?? createPiSandbox();
  const stateFile = join(sandbox.rootFolder, "hub-state.json");
  rmSync(stateFile, { force: true });
  const terminal = launchPi(sandbox, {
    extensionPaths: [HUB_ENTRY_PATH, ...(options.extensionPaths ?? [])],
    environment: { [HUB_STATE_FILE_VARIABLE]: stateFile },
    args: options.args,
    columns: options.columns,
    rows: options.rows,
  });
  const readState = (): HubStateSnapshot | undefined => {
    try {
      return JSON.parse(readFileSync(stateFile, "utf8")) as HubStateSnapshot;
    } catch {
      return undefined;
    }
  };
  return {
    sandbox,
    terminal,
    stateFile,
    readState,
    async waitForState(predicate, waitOptions = {}) {
      const deadline = Date.now() + (waitOptions.timeoutMs ?? DEFAULT_STATE_TIMEOUT_MS);
      while (true) {
        const state = readState();
        if (state && predicate(state)) return state;
        if (Date.now() > deadline) {
          throw new Error(
            `Timed out waiting for the hub state.\nLast state: ${JSON.stringify(state)}\n` +
              `Last screen:\n${terminal.screenText()}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, STATE_POLL_INTERVAL_MS));
      }
    },
    async stop(stopOptions = {}) {
      await terminal.stop();
      if (ownsSandbox && !stopOptions.keepSandbox) sandbox.dispose();
    },
  };
}

export function screenShowsIgnoringWrapping(text: string): (screenText: string) => boolean {
  const withoutWhitespace = (value: string): string => value.replace(/\s+/g, "");
  const expected = withoutWhitespace(text);
  const showsText = (screenText: string): boolean => withoutWhitespace(screenText).includes(expected);
  Object.defineProperty(showsText, "name", { value: `${JSON.stringify(text)}, ignoring wrapping` });
  return showsText;
}

export async function createSessionFromHub(run: HubRun, prompt: string): Promise<void> {
  const hubBefore = await run.waitForState((state) => !state.restored && state.editorText === "");
  run.terminal.type(prompt);
  run.terminal.press("enter");
  await run.terminal.waitForScreen(screenShowsIgnoringWrapping(`${FAKE_REPLY_PREFIX}${prompt}`));
  run.terminal.type("/exit");
  run.terminal.press("enter");
  await run.waitForState(
    (state) =>
      !state.restored &&
      state.mode === "browse" &&
      state.editorText === "" &&
      state.sessionCount === hubBefore.sessionCount + 1,
  );
}
