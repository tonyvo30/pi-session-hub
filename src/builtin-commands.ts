import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPackageDir } from "@earendil-works/pi-coding-agent";

// pi-api: pi does not export its built-in command list, so it is mirrored here. debug, arminsayshi,
// dementedelves and radius live only in interactive mode, so the drift notice cannot see them.
export const BUILTIN_COMMAND_NAMES: ReadonlySet<string> = new Set([
  "arminsayshi",
  "bug",
  "changelog",
  "clone",
  "compact",
  "copy",
  "debug",
  "dementedelves",
  "export",
  "fork",
  "hotkeys",
  "import",
  "login",
  "logout",
  "model",
  "name",
  "new",
  "quit",
  "radius",
  "reload",
  "resume",
  "scoped-models",
  "session",
  "settings",
  "share",
  "thinking",
  "tree",
  "trust",
]);
export const BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION = "1.9.1";

const COMMAND_OBJECT_PATTERN = /\{\s*name:\s*["']([a-z0-9-]+)["']\s*,\s*description:/g;

export function parseBuiltinCommandNames(sourceText: string): Set<string> {
  return new Set([...sourceText.matchAll(COMMAND_OBJECT_PATTERN)].flatMap((match) => match[1] ?? []));
}

export function installedBuiltinCommandNames(packageDirectory = getPackageDir()): Set<string> | undefined {
  const candidateFiles = [
    join(packageDirectory, "dist", "core", "slash-commands.js"),
    join(packageDirectory, "core", "slash-commands.js"),
  ];
  for (const file of candidateFiles) {
    try {
      if (!existsSync(file)) continue;
      const names = parseBuiltinCommandNames(readFileSync(file, "utf8"));
      if (names.size > 0) return names;
    } catch {}
  }
  return undefined;
}

export function builtinCommandsMissingFromMirror(installedNames: Iterable<string>): string[] {
  return [...installedNames].filter((name) => !BUILTIN_COMMAND_NAMES.has(name));
}
