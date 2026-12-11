import xtermHeadless from "@xterm/headless";
import nodePty, { type IDisposable, type IPty } from "node-pty";

export const KEY_SEQUENCES = {
  enter: "\r",
  escape: "\x1b",
  tab: "\t",
  backspace: "\x7f",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  pageUp: "\x1b[5~",
  pageDown: "\x1b[6~",
  "ctrl+c": "\x03",
  "ctrl+d": "\x04",
  "ctrl+r": "\x12",
  "ctrl+u": "\x15",
} as const;

export type KeyName = keyof typeof KEY_SEQUENCES;

export function isKeyName(name: string): name is KeyName {
  return Object.hasOwn(KEY_SEQUENCES, name);
}

export interface PiTerminalOptions {
  command: string;
  args: string[];
  cwd: string;
  environment: NodeJS.ProcessEnv;
  columns?: number;
  rows?: number;
}

export interface WaitOptions {
  timeoutMs?: number;
}

export type ScreenExpectation = string | RegExp | ((screenText: string) => boolean);

const DEFAULT_COLUMNS = 100;
const DEFAULT_ROWS = 30;
const DEFAULT_WAIT_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 25;
const DEFAULT_QUIET_PERIOD_MS = 200;
const EXIT_GRACE_PERIOD_MS = 3_000;
const MAXIMUM_KEPT_OUTPUT_CHARACTERS = 1_000_000;

function describeExpectation(expectation: ScreenExpectation): string {
  if (typeof expectation === "string") return JSON.stringify(expectation);
  if (expectation instanceof RegExp) return expectation.toString();
  return expectation.name || "a screen predicate";
}

function screenMatches(screenText: string, expectation: ScreenExpectation): boolean {
  if (typeof expectation === "string") return screenText.includes(expectation);
  if (expectation instanceof RegExp) return expectation.test(screenText);
  return expectation(screenText);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class PiTerminal {
  private readonly pty: IPty;
  private readonly terminal: xtermHeadless.Terminal;
  private lastActivityAt = Date.now();
  private pendingWrites = 0;
  private exitCode: number | undefined;
  private readonly exited: Promise<number>;
  private rawOutput = "";
  private readonly subscriptions: IDisposable[] = [];

  private constructor(options: PiTerminalOptions) {
    const columns = options.columns ?? DEFAULT_COLUMNS;
    const rows = options.rows ?? DEFAULT_ROWS;
    this.terminal = new xtermHeadless.Terminal({
      cols: columns,
      rows,
      allowProposedApi: true,
      scrollback: 0,
    });
    this.pty = nodePty.spawn(options.command, options.args, {
      name: "xterm-256color",
      cols: columns,
      rows,
      cwd: options.cwd,
      env: options.environment,
    });
    this.subscriptions.push(
      this.pty.onData((data) => {
        this.lastActivityAt = Date.now();
        this.rawOutput = (this.rawOutput + data).slice(-MAXIMUM_KEPT_OUTPUT_CHARACTERS);
        this.pendingWrites++;
        this.terminal.write(data, () => {
          this.pendingWrites--;
        });
      }),
      this.terminal.onData((reply) => this.pty.write(reply)),
    );
    this.exited = new Promise((resolve) => {
      this.subscriptions.push(
        this.pty.onExit(({ exitCode }) => {
          this.exitCode = exitCode;
          resolve(exitCode);
        }),
      );
    });
  }

  static start(options: PiTerminalOptions): PiTerminal {
    return new PiTerminal(options);
  }

  get columns(): number {
    return this.terminal.cols;
  }

  get rows(): number {
    return this.terminal.rows;
  }

  hasExited(): boolean {
    return this.exitCode !== undefined;
  }

  private writeInput(data: string): void {
    this.lastActivityAt = Date.now();
    this.pty.write(data);
  }

  type(text: string): void {
    this.writeInput(text);
  }

  press(key: KeyName, repeat = 1): void {
    for (let count = 0; count < repeat; count++) this.writeInput(KEY_SEQUENCES[key]);
  }

  resize(columns: number, rows: number): void {
    this.lastActivityAt = Date.now();
    this.pty.resize(columns, rows);
    this.terminal.resize(columns, rows);
  }

  screenLines(): string[] {
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.terminal.rows; row++) {
      lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    }
    return lines;
  }

  screenText(): string {
    return this.screenLines().join("\n");
  }

  output(): string {
    return this.rawOutput;
  }

  async waitForScreen(expectation: ScreenExpectation, options: WaitOptions = {}): Promise<string> {
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
    while (true) {
      const screenText = this.screenText();
      if (this.pendingWrites === 0 && screenMatches(screenText, expectation)) return screenText;
      if (this.hasExited()) {
        throw new Error(
          `pi exited with code ${this.exitCode} while waiting for ${describeExpectation(expectation)}.\n` +
            `Last screen:\n${screenText}`,
        );
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting for ${describeExpectation(expectation)}.\nLast screen:\n${screenText}`,
        );
      }
      await delay(POLL_INTERVAL_MS);
    }
  }

  async waitForScreenWithout(text: string, options: WaitOptions = {}): Promise<string> {
    const lacksText = (screenText: string): boolean => !screenText.includes(text);
    Object.defineProperty(lacksText, "name", { value: `a screen without ${JSON.stringify(text)}` });
    return this.waitForScreen(lacksText, options);
  }

  async waitForQuiet(quietPeriodMs = DEFAULT_QUIET_PERIOD_MS, options: WaitOptions = {}): Promise<string> {
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
    while (Date.now() - this.lastActivityAt < quietPeriodMs || this.pendingWrites > 0) {
      if (Date.now() > deadline) throw new Error(`pi kept drawing for longer than the wait allows`);
      await delay(POLL_INTERVAL_MS);
    }
    return this.screenText();
  }

  async waitForExit(options: WaitOptions = {}): Promise<number> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`pi did not exit within ${timeoutMs} ms.\nLast screen:\n${this.screenText()}`)),
        timeoutMs,
      );
    });
    try {
      return await Promise.race([this.exited, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(): Promise<void> {
    const wasRunning = !this.hasExited();
    // platform: on Windows the pseudo-terminal stays open after the program exits on its own and keeps
    // Node running, so it is closed either way; closing one that already closed throws.
    try {
      this.pty.kill();
    } catch {}
    if (wasRunning) await Promise.race([this.exited, delay(EXIT_GRACE_PERIOD_MS)]);
    for (const subscription of this.subscriptions) subscription.dispose();
    this.terminal.dispose();
  }
}
