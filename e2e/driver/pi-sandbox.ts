import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getPackageDir, VERSION } from "@earendil-works/pi-coding-agent";
import { FAKE_MODEL_REFERENCE } from "./fake-model-extension.ts";
import { PiTerminal } from "./pi-terminal.ts";

export const FAKE_MODEL_EXTENSION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "fake-model-extension.ts",
);

export interface PiSandbox {
  rootFolder: string;
  agentFolder: string;
  workspaceFolder: string;
  environment: NodeJS.ProcessEnv;
  dispose(): void;
}

export interface PiSandboxOptions {
  settings?: Record<string, unknown>;
  environment?: NodeJS.ProcessEnv;
}

export interface PiLaunchOptions {
  extensionPaths: string[];
  environment?: NodeJS.ProcessEnv;
  args?: string[];
  columns?: number;
  rows?: number;
}

export function piCliPath(): string {
  return join(getPackageDir(), "dist", "bundle", "cli.js");
}

const INHERITED_VARIABLE_NAMES = new Set(
  [
    "PATH",
    "PATHEXT",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TZ",
    "TMPDIR",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "OS",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "PROGRAMDATA",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
  ].map((name) => name.toUpperCase()),
);

// security: pi runs with network access, so it gets no API keys or other secrets from this process.
export function inheritedEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => INHERITED_VARIABLE_NAMES.has(name.toUpperCase())),
  );
}

function removeFolderAndWarnOnFailure(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.warn(`Could not remove the sandbox ${folder}: ${String(error)}`);
  }
}

export function createPiSandbox(options: PiSandboxOptions = {}): PiSandbox {
  const rootFolder = realpathSync(mkdtempSync(join(tmpdir(), "pi-e2e-")));
  const agentFolder = join(rootFolder, "agent");
  const workspaceFolder = join(rootFolder, "workspace");
  mkdirSync(agentFolder, { recursive: true });
  mkdirSync(workspaceFolder, { recursive: true });
  const settings = {
    theme: "dark",
    lastChangelogVersion: VERSION,
    radiusIntroShown: true,
    packages: [],
    ...options.settings,
  };
  writeFileSync(join(agentFolder, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  return {
    rootFolder,
    agentFolder,
    workspaceFolder,
    environment: {
      ...inheritedEnvironment(),
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      PI_CODING_AGENT_DIR: agentFolder,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      ...options.environment,
    },
    dispose: () => removeFolderAndWarnOnFailure(rootFolder),
  };
}

export function piArguments(extensionPaths: string[], extraArguments: string[] = []): string[] {
  const extensionArguments = [...extensionPaths, FAKE_MODEL_EXTENSION_PATH].flatMap((path) => [
    "--extension",
    path,
  ]);
  return [
    piCliPath(),
    "--offline",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    ...extensionArguments,
    "--model",
    FAKE_MODEL_REFERENCE,
    ...extraArguments,
  ];
}

export function launchPi(sandbox: PiSandbox, options: PiLaunchOptions): PiTerminal {
  return PiTerminal.start({
    command: process.execPath,
    args: piArguments(options.extensionPaths, options.args),
    cwd: sandbox.workspaceFolder,
    environment: { ...sandbox.environment, ...options.environment },
    columns: options.columns,
    rows: options.rows,
  });
}
