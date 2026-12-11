import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir, VERSION } from "@earendil-works/pi-coding-agent";
import type { Notice } from "./notices.ts";
import { isSafeNpmSpec, splitNpmSpec } from "./npm-specs.ts";
import { relativeTimeLabel } from "./session-text.ts";
import { configuredPackages, readJsonSafe } from "./settings.ts";
import { compareVersions } from "./versions.ts";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
export const CHECKING_FOR_UPDATES_TEXT = "checking for updates…";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_FILE_NAME = "hub-cache.json";
const NPM_VIEW_TIMEOUT_MS = 8000;

interface UpdateCache {
  checkedAt?: number;
  latest: Record<string, string>;
}

function cacheFilePath(): string {
  return join(getAgentDir(), CACHE_FILE_NAME);
}

function readUpdateCache(): UpdateCache | undefined {
  const cache = readJsonSafe(cacheFilePath()) as Partial<UpdateCache> | undefined;
  if (!cache || typeof cache.latest !== "object" || cache.latest === null) return undefined;
  const checkedAt =
    typeof cache.checkedAt === "number" && Number.isFinite(cache.checkedAt) ? cache.checkedAt : undefined;
  return { checkedAt, latest: cache.latest };
}

function writeUpdateCache(cache: UpdateCache): void {
  try {
    writeFileSync(cacheFilePath(), JSON.stringify(cache, null, 2));
  } catch {}
}

function npmPackageSpecs(): string[] {
  return configuredPackages()
    .filter((packageSpec) => packageSpec.startsWith("npm:"))
    .map((packageSpec) => packageSpec.slice("npm:".length))
    .filter(isSafeNpmSpec);
}

function installedPackageVersion(packageName: string): string | undefined {
  const packageJson = readJsonSafe(join(getAgentDir(), "npm", "node_modules", packageName, "package.json"));
  const version =
    packageJson && typeof packageJson === "object"
      ? (packageJson as { version?: unknown }).version
      : undefined;
  return typeof version === "string" ? version : undefined;
}

export function updateNotices(
  latestBySpec: Record<string, string>,
  specs: string[],
  lookUpInstalledVersion: (packageName: string) => string | undefined,
  runningPiVersion = VERSION,
): Notice[] {
  const notices: Notice[] = [];
  const piLatest = latestBySpec[PI_PACKAGE];
  if (piLatest && compareVersions(piLatest, runningPiVersion) > 0) {
    notices.push({ color: "warning", text: `pi update available: v${piLatest} — run "pi update self"` });
  }
  for (const spec of specs) {
    const remote = latestBySpec[spec];
    const local = lookUpInstalledVersion(splitNpmSpec(spec).packageName);
    if (remote && local && compareVersions(remote, local) > 0) {
      notices.push({ color: "dim", text: `${spec}: ${local} → ${remote} — run "pi update"` });
    }
  }
  return notices;
}

function addUpdateNotices(notices: Notice[], latestBySpec: Record<string, string>): void {
  notices.push(...updateNotices(latestBySpec, npmPackageSpecs(), installedPackageVersion));
}

async function fetchDistTagVersion(pi: ExtensionAPI, spec: string): Promise<string | undefined> {
  const { packageName, distTag = "latest" } = splitNpmSpec(spec);
  const viewArguments = ["view", packageName, `dist-tags.${distTag}`, "--json"];
  // platform: npm is a .cmd shim on Windows and pi.exec spawns without a shell, so it must go
  // through cmd.exe; every spec has passed isSafeNpmSpec.
  const result =
    process.platform === "win32"
      ? await pi.exec("cmd.exe", ["/d", "/s", "/c", "npm", ...viewArguments], {
          timeout: NPM_VIEW_TIMEOUT_MS,
        })
      : await pi.exec("npm", viewArguments, { timeout: NPM_VIEW_TIMEOUT_MS });
  if (result.code !== 0) return undefined;
  return parseDistTagVersion(result.stdout, distTag);
}

export function parseDistTagVersion(npmOutput: string, distTag: string): string | undefined {
  const parsed: unknown = JSON.parse(npmOutput.trim());
  if (typeof parsed === "string") return parsed;
  if (parsed && typeof parsed === "object") {
    const taggedVersion = (parsed as Record<string, unknown>)[distTag];
    if (typeof taggedVersion === "string") return taggedVersion;
  }
  return undefined;
}

function addOfflineNotices(notices: Notice[]): void {
  const cache = readUpdateCache();
  if (!cache) return;
  addUpdateNotices(notices, cache.latest);
  if (cache.checkedAt !== undefined) {
    const age = relativeTimeLabel(new Date(cache.checkedAt));
    notices.push({ color: "dim", text: `offline — update info cached ${age}` });
  }
}

async function addOnlineNotices(
  pi: ExtensionAPI,
  notices: Notice[],
  isHubClosed: () => boolean,
): Promise<void> {
  const cache = readUpdateCache();
  const freshCache =
    cache?.checkedAt !== undefined && Date.now() - cache.checkedAt < CACHE_TTL_MS ? cache : undefined;
  const cachedLatest: Record<string, string> = { ...freshCache?.latest };
  const specsToFetch = [PI_PACKAGE, ...npmPackageSpecs()].filter(
    (spec) => !Object.hasOwn(cachedLatest, spec),
  );
  const fetchedVersions: Record<string, string> = {};
  for (const spec of specsToFetch) {
    if (isHubClosed()) break;
    try {
      const version = await fetchDistTagVersion(pi, spec);
      if (version) fetchedVersions[spec] = version;
    } catch {}
  }
  const latestBySpec = { ...cachedLatest, ...fetchedVersions };
  if (Object.keys(fetchedVersions).length > 0) {
    writeUpdateCache({ checkedAt: freshCache?.checkedAt ?? Date.now(), latest: latestBySpec });
  }
  addUpdateNotices(notices, latestBySpec);
}

export async function refreshUpdateNotices(
  pi: ExtensionAPI,
  notices: Notice[],
  requestRender: () => void,
  isHubClosed: () => boolean,
): Promise<void> {
  notices.push({ color: "dim", text: CHECKING_FOR_UPDATES_TEXT });
  requestRender();
  try {
    if (process.env.PI_OFFLINE) addOfflineNotices(notices);
    else await addOnlineNotices(pi, notices, isHubClosed);
  } catch {
  } finally {
    const checkingIndex = notices.findIndex((notice) => notice.text === CHECKING_FOR_UPDATES_TEXT);
    if (checkingIndex !== -1) notices.splice(checkingIndex, 1);
    if (!isHubClosed()) requestRender();
  }
}
