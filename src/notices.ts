import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionContext, getPackageDir, VERSION } from "@earendil-works/pi-coding-agent";
import {
  BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION,
  builtinCommandsMissingFromMirror,
  installedBuiltinCommandNames,
} from "./builtin-commands.ts";
import { configuredPackages, readGlobalSettings } from "./settings.ts";
import { findLiveTheme, THEME_KEY_LAST_VERIFIED_PI_VERSION } from "./theme.ts";
import { compareVersions } from "./versions.ts";

export type NoticeColor = "dim" | "muted" | "warning" | "accent" | "success";

export interface Notice {
  color: NoticeColor;
  text: string;
}

export function countNewChangelogVersions(changelogText: string, lastSeen: string, current: string): number {
  let count = 0;
  for (const line of changelogText.split("\n")) {
    const version = line.match(/^##\s+\[?(\d+\.\d+\.\d+)\]?/)?.[1];
    if (version && compareVersions(version, lastSeen) > 0 && compareVersions(version, current) <= 0) count++;
  }
  return count;
}

function changelogSummary(): { lastSeen?: string; newCount: number } {
  try {
    const lastSeen = readGlobalSettings().lastChangelogVersion;
    if (typeof lastSeen !== "string" || !lastSeen) return { newCount: 0 };
    const changelogFile = join(getPackageDir(), "CHANGELOG.md");
    if (!existsSync(changelogFile)) return { lastSeen, newCount: 0 };
    return {
      lastSeen,
      newCount: countNewChangelogVersions(readFileSync(changelogFile, "utf8"), lastSeen, VERSION),
    };
  } catch {
    return { newCount: 0 };
  }
}

function versionNotice(): Notice {
  const { lastSeen, newCount } = changelogSummary();
  if (!lastSeen || newCount === 0) return { color: "dim", text: `pi v${VERSION}` };
  const plural = newCount === 1 ? "" : "s";
  return {
    color: "accent",
    text: `v${VERSION} — ${newCount} new item${plural} since v${lastSeen} (/changelog)`,
  };
}

function builtinCommandDriftNotice(): Notice | undefined {
  const installedNames = installedBuiltinCommandNames();
  if (!installedNames) {
    if (compareVersions(VERSION, BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION) <= 0) return undefined;
    return {
      color: "warning",
      text: "could not parse the installed pi's built-in command list — src/builtin-commands.ts may be stale",
    };
  }
  const missing = builtinCommandsMissingFromMirror(installedNames);
  if (missing.length === 0) return undefined;
  return {
    color: "warning",
    text: `new pi built-in command(s) /${missing.join(", /")} missing from src/builtin-commands.ts (until then they start new sessions)`,
  };
}

function themeNotice(): Notice | undefined {
  if (findLiveTheme() || compareVersions(VERSION, THEME_KEY_LAST_VERIFIED_PI_VERSION) <= 0) return undefined;
  return {
    color: "warning",
    text: `live theme not found (last verified on pi v${THEME_KEY_LAST_VERIFIED_PI_VERSION}, running v${VERSION}); rendering unstyled — check src/theme.ts`,
  };
}

export function buildLocalNotices(context: ExtensionContext): Notice[] {
  const notices: Notice[] = [versionNotice()];
  if (!context.isProjectTrusted()) {
    notices.push({ color: "warning", text: "project not trusted — project-local resources are disabled" });
  }
  if (configuredPackages().some((packageSpec) => packageSpec.startsWith("git:"))) {
    notices.push({ color: "dim", text: 'git packages: run "pi update" to check for updates' });
  }
  for (const notice of [builtinCommandDriftNotice(), themeNotice()]) {
    if (notice) notices.push(notice);
  }
  return notices;
}
