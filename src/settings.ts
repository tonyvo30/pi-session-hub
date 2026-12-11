import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export function readJsonSafe(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function readGlobalSettings(): Record<string, unknown> {
  const settings = readJsonSafe(join(getAgentDir(), "settings.json"));
  return settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
}

export function configuredPackages(): string[] {
  const packages = readGlobalSettings().packages;
  if (!Array.isArray(packages)) return [];
  return packages.filter((packageSpec): packageSpec is string => typeof packageSpec === "string");
}
