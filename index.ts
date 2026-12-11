/**
 * pi session hub
 * ===============
 *
 * A startup / session-switching hub, shown:
 *   - on plain `pi` startup (new empty session) — pick a session to continue,
 *     esc to stay in the fresh session and type your prompt;
 *   - after `/exit` — `/exit` starts a new session from the current one
 *     (linked via parentSession) and returns you here;
 *   - manually via `/hub` at any time.
 *
 * The hub is a real pi editor (installed via ctx.ui.setEditorComponent) with
 * the session list rendered above the input line:
 *   - lists sessions for the current directory, most recent first, with
 *     session name (or first-message preview), last-modified time, and
 *     message count; ↑↓ to select, enter to open;
 *   - the input line accepts anything the normal pi editor accepts:
 *       - slash commands (/model, /compact, /quit, extension commands,
 *         prompt templates, skills, ...) run exactly as if typed in the
 *         editor — real command dispatch, real autocomplete;
 *       - `!bash` commands run as bash;
 *       - any other text starts a NEW session and is sent there as the
 *         first prompt (or, when already in a fresh session, sent directly);
 *   - esc returns to the normal editor (typed text is kept);
 *   - startup notices: pi version + new changelog items, project-trust
 *     warning, and (background, cached, offline-safe) update checks for pi
 *     itself and for npm extension packages from settings.json.
 *
 * Notes / limitations:
 *   - The built-in command names are kept in BUILTIN_COMMAND_NAMES below;
 *     if pi adds a new built-in, it will be treated as "new session prompt"
 *     text until the list is updated (type it after esc to run it). A hub
 *     notice flags the drift (see installedBuiltinCommandNames).
 *   - `/hub <sessionId>` opens a session by id or by ≥8-character id prefix.
 *   - `pi -c` / `pi -r` / `--session` / `--fork` load sessions with messages,
 *     so the hub is skipped.
 *   - `/exit` in an already-empty session quits pi for real.
 *   - The hub only lists sessions stored for the exact current directory
 *     (pi's per-directory session layout).
 *
 * Disabling: run pi with `--no-hub` to skip the automatic hub (startup and
 * after /exit). `/hub` still works manually.
 */

import {
  CustomEditor,
  SessionManager,
  VERSION,
  getAgentDir,
  getPackageDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type KeybindingsManager,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  type EditorTheme,
  type TUI,
} from "@earendil-works/pi-tui";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Constants & types
// ---------------------------------------------------------------------------

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // re-check npm versions at most every 6h
const CACHE_FILE_NAME = "hub-cache.json";
const CHECKING_TEXT = "checking for updates…";

/**
 * Built-in slash commands (pi's BUILTIN_SLASH_COMMANDS plus the
 * interactive-mode onSubmit handlers). pi does not export this list and the
 * package exports map blocks deep imports, so it is mirrored here. Used to
 * decide "run as command" vs "start a new session with this prompt".
 *
 * NB: `debug`, `arminsayshi`, `dementedelves` and `radius` are
 * interactive-mode onSubmit handlers only — they do NOT appear in
 * dist/core/slash-commands.js, so the drift notice in buildLocalNotices()
 * (which parses that file) cannot see them; those four entries are
 * maintained by hand. Last checked against the pi version in
 * BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION.
 */
const BUILTIN_COMMAND_NAMES = new Set([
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

type NoticeColor = "dim" | "muted" | "warning" | "accent" | "success";

interface Notice {
  color: NoticeColor;
  text: string;
}

/** Structural subset of pi's interactive Theme used by the hub. */
interface HubTheme {
  fg(color: NoticeColor | "text", text: string): string;
  bold(text: string): string;
}

const NOOP_THEME: HubTheme = {
  fg: (_color, text) => text,
  bold: (text) => text,
};

// Fragile by design: pi shares its interactive theme only through
// globalThis[symbol], and this lookup has already broken once when the
// package was renamed (@mariozechner → @earendil-works) — the stale key
// below is kept on purpose. If the namespace is renamed again the hub
// renders unstyled; buildLocalNotices then shows a hub notice when the theme
// is missing on a pi newer than the last-verified version. (Hub notices, not
// console.warn: pi does not capture extension console output, so it would
// be written straight over the TUI.)
const THEME_SYMBOL_KEYS = [
  Symbol.for("@earendil-works/pi-coding-agent:theme"),
  Symbol.for("@mariozechner/pi-coding-agent:theme"),
];
const THEME_KEY_LAST_VERIFIED_PI_VERSION = "0.84.2";
/** The pi version whose built-in commands BUILTIN_COMMAND_NAMES mirrors. */
const BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION = "0.84.2";

/**
 * The live interactive theme is shared through globalThis (pi exports it as
 * a proxy reading globalThis[THEME_KEY]); extensions loaded via jiti see the
 * same instance. Returns undefined if unavailable.
 */
function findLiveTheme(): HubTheme | undefined {
  const globalScope = globalThis as Record<symbol, unknown>;
  for (const key of THEME_SYMBOL_KEYS) {
    const theme = globalScope[key] as HubTheme | undefined;
    if (theme && typeof theme.fg === "function" && typeof theme.bold === "function") return theme;
  }
  return undefined;
}

/** The live interactive theme, or unstyled text if it is unavailable. */
function getLiveTheme(): HubTheme {
  return findLiveTheme() ?? NOOP_THEME;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function readJsonSafe(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function readGlobalSettings(): Record<string, unknown> {
  const settings = readJsonSafe(join(getAgentDir(), "settings.json"));
  return settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
}

function configuredPackages(): string[] {
  const packages = readGlobalSettings().packages;
  if (!Array.isArray(packages)) return [];
  return packages.filter((packageSpec): packageSpec is string => typeof packageSpec === "string");
}

/**
 * Strict allowlist for npm specs interpolated into the update-check command
 * line. The specs come from user-editable settings.json (routinely
 * dotfile-synced / template-seeded) and on Windows reach cmd.exe, which
 * re-parses the whole line — a package "name" containing &, |, or > would
 * execute arbitrary commands. Accept only what npm itself accepts as a
 * package name (lowercase, optional @scope/) plus an optional dist-tag.
 */
const NPM_PACKAGE_SPEC_PATTERN = /^(?:@[a-z0-9][a-z0-9-._]*\/)?[a-z0-9][a-z0-9-._~]*(?:@[a-z0-9-]+)?$/;

function isSafeNpmSpec(spec: string): boolean {
  return NPM_PACKAGE_SPEC_PATTERN.test(spec);
}

/**
 * Split a (validated) npm spec into its package name and optional dist-tag:
 * `pkg@beta` → { packageName: "pkg", distTag: "beta" }. A scoped name's
 * leading `@scope/` is not a tag: only an `@` after the first character
 * starts one.
 */
function splitNpmSpec(spec: string): { packageName: string; distTag?: string } {
  const tagSeparatorIndex = spec.indexOf("@", 1);
  if (tagSeparatorIndex === -1) return { packageName: spec };
  return {
    packageName: spec.slice(0, tagSeparatorIndex),
    distTag: spec.slice(tagSeparatorIndex + 1),
  };
}

function installedPackageVersion(name: string): string | undefined {
  const packageJson = readJsonSafe(
    join(getAgentDir(), "npm", "node_modules", name, "package.json"),
  );
  const version =
    packageJson && typeof packageJson === "object"
      ? (packageJson as { version?: unknown }).version
      : undefined;
  // Type-guarded: a non-string `version` field must not throw inside
  // refreshUpdateNotices' shared try and silently drop every other notice.
  return typeof version === "string" ? version : undefined;
}

/** Split "v1.2.3-rc.1+build" into its numeric core and prerelease parts. */
function parseVersion(version: string): { core: number[]; prerelease?: string } {
  const withoutBuild = version.trim().replace(/^v/, "").split("+", 1)[0];
  // Only the first "-" starts the prerelease: "1.0.0-beta-2" → "beta-2".
  const prereleaseSeparatorIndex = withoutBuild.indexOf("-");
  const coreText =
    prereleaseSeparatorIndex === -1 ? withoutBuild : withoutBuild.slice(0, prereleaseSeparatorIndex);
  const prerelease =
    prereleaseSeparatorIndex === -1 ? undefined : withoutBuild.slice(prereleaseSeparatorIndex + 1);
  const core = coreText.split(".").map((part) => parseInt(part, 10) || 0);
  return { core, prerelease: prerelease || undefined };
}

/** Semver §11 precedence of two prerelease strings ("rc.2" < "rc.10"). */
function comparePrereleases(a: string, b: string): number {
  const identifiersA = a.split(".");
  const identifiersB = b.split(".");
  const sharedLength = Math.min(identifiersA.length, identifiersB.length);
  for (let index = 0; index < sharedLength; index++) {
    const identifierA = identifiersA[index];
    const identifierB = identifiersB[index];
    if (identifierA === identifierB) continue;
    const aIsNumeric = /^\d+$/.test(identifierA);
    const bIsNumeric = /^\d+$/.test(identifierB);
    if (aIsNumeric && bIsNumeric) return Number(identifierA) - Number(identifierB);
    if (aIsNumeric) return -1; // numeric identifiers sort before alphanumeric ones
    if (bIsNumeric) return 1;
    return identifierA < identifierB ? -1 : 1;
  }
  // Equal so far: the one with more identifiers is newer ("rc" < "rc.1").
  return identifiersA.length - identifiersB.length;
}

/** Loose semver compare: returns >0 if a > b, <0 if a < b, 0 if equal. */
function compareVersions(a: string, b: string): number {
  const versionA = parseVersion(a);
  const versionB = parseVersion(b);
  for (let index = 0; index < 3; index++) {
    const coreDifference = (versionA.core[index] ?? 0) - (versionB.core[index] ?? 0);
    if (coreDifference !== 0) return coreDifference;
  }
  if (versionA.prerelease === versionB.prerelease) return 0;
  if (!versionA.prerelease) return 1; // release > prerelease
  if (!versionB.prerelease) return -1;
  return comparePrereleases(versionA.prerelease, versionB.prerelease);
}

function relativeTimeLabel(date: Date): string {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const day = Math.floor(hours / 24);
  if (day < 7) return `${day}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function shortPath(path: string): string {
  const home = homedir();
  // Windows home paths are frequently cased differently (C:\Users\name vs
  // c:/users/name) — compare case-insensitively there or ~-shortening fails.
  const homeCompare = process.platform === "win32" ? home.toLowerCase() : home;
  const pathCompare = process.platform === "win32" ? path.toLowerCase() : path;
  if (pathCompare === homeCompare) return "~";
  if (pathCompare.startsWith(homeCompare + "\\") || pathCompare.startsWith(homeCompare + "/"))
    return "~" + path.slice(home.length);
  return path;
}

function oneLine(text: string, maxWidth: number): string {
  return truncateToWidth(text.replace(/\s+/g, " ").trim(), maxWidth);
}

/**
 * Strip terminal escape sequences (ANSI, OSC, APC) and replace C0/C1 control
 * characters with spaces. Session names (settable via /name and
 * agent-influenceable) and first-message previews (often pasted terminal
 * output) are rendered into the terminal; truncateToWidth is ANSI-aware but
 * PRESERVES escapes, so without this they could inject control sequences.
 */
function stripTerminalControlText(text: string): string {
  return replaceControlCharacters(stripTerminalSequences(text));
}

/** Terminal-safe single-line preview of session-derived text. */
function sessionTextPreview(text: string, maxWidth: number): string {
  return oneLine(stripTerminalControlText(text), maxWidth);
}

function sessionLabel(session: SessionInfo): string {
  // Both sources are sanitized: a raw value with newlines corrupts the TUI
  // layout, and one with escapes injects terminal control sequences.
  const name = session.name?.trim();
  if (name) return sessionTextPreview(name, 42);
  const firstMessage = session.firstMessage.trim();
  if (firstMessage && firstMessage !== "(no messages)") return sessionTextPreview(firstMessage, 42);
  return `#${session.id.slice(0, 8)}`;
}

function sessionDescription(session: SessionInfo): string {
  return `${relativeTimeLabel(session.modified)} · ${session.messageCount} message${session.messageCount === 1 ? "" : "s"}`;
}

/** Does the current session contain any model/user messages? */
function hasMessages(sessionManager: { getEntries(): unknown[] }): boolean {
  try {
    return sessionManager.getEntries().some((entry) => (entry as { type?: string }).type === "message");
  } catch {
    // Assume the session HAS content. The safe failure direction is "show the
    // hub" (esc dismisses it) and "hub instead of quitting"; false here would
    // skip the startup hub over a session that is actually loaded, or let
    // /exit quit pi on a session with messages.
    return true;
  }
}

/** Count CHANGELOG.md version headers newer than the recorded last-seen version. */
function changelogSummary(): { lastSeen?: string; newCount: number } {
  try {
    const lastSeen = (readGlobalSettings() as { lastChangelogVersion?: string })
      .lastChangelogVersion;
    if (!lastSeen) return { lastSeen, newCount: 0 };
    const file = join(getPackageDir(), "CHANGELOG.md");
    if (!existsSync(file)) return { lastSeen, newCount: 0 };
    let count = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = line.match(/^##\s+\[?(\d+\.\d+\.\d+)\]?/);
      if (match && compareVersions(match[1], lastSeen) > 0 && compareVersions(match[1], VERSION) <= 0) count++;
    }
    return { lastSeen, newCount: count };
  } catch {
    return { newCount: 0 };
  }
}

/**
 * Built-in slash-command names as shipped in the installed pi package. pi
 * does not export this list (the package exports map blocks deep imports),
 * so the file is read and parsed. Returns undefined if unavailable.
 */
function installedBuiltinCommandNames(): Set<string> | undefined {
  try {
    const candidates = [
      join(getPackageDir(), "dist", "core", "slash-commands.js"),
      join(getPackageDir(), "core", "slash-commands.js"),
    ];
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      const names = new Set<string>();
      // Anchored to the command-object shape (`{ name: "x", description:`) so
      // unrelated `name:` literals in the file don't pollute the set. (If the
      // dist format ever changes enough that this parses nothing, the
      // function returns undefined and buildLocalNotices warns on newer pi.)
      for (const match of readFileSync(file, "utf8").matchAll(/\{\s*name:\s*["']([a-z0-9-]+)["']\s*,\s*description:/g)) {
        names.add(match[1]);
      }
      if (names.size > 0) return names;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function buildLocalNotices(ctx: ExtensionContext): Notice[] {
  const notices: Notice[] = [];
  const { lastSeen, newCount } = changelogSummary();
  if (lastSeen && newCount > 0) {
    notices.push({
      color: "accent",
      text: `v${VERSION} — ${newCount} new item${newCount === 1 ? "" : "s"} since v${lastSeen} (/changelog)`,
    });
  } else {
    notices.push({ color: "dim", text: `pi v${VERSION}` });
  }
  if (!ctx.isProjectTrusted()) {
    notices.push({
      color: "warning",
      text: "project not trusted — project-local resources are disabled",
    });
  }
  if (configuredPackages().some((packageSpec) => packageSpec.startsWith("git:"))) {
    notices.push({ color: "dim", text: 'git packages: run "pi update" to check for updates' });
  }
  // Drift guard for BUILTIN_COMMAND_NAMES: pi.getCommands() excludes
  // built-ins, so the installed package file is the only runtime source.
  // A built-in missing from the mirror is silently routed to "new session
  // prompt" — flag it instead of failing silently.
  const installedBuiltins = installedBuiltinCommandNames();
  if (installedBuiltins) {
    const missing = [...installedBuiltins].filter((name) => !BUILTIN_COMMAND_NAMES.has(name));
    if (missing.length > 0) {
      notices.push({
        color: "warning",
        text: `new pi built-in command(s) /${missing.join(", /")} missing from BUILTIN_COMMAND_NAMES — update hub/index.ts (until then they start new sessions)`,
      });
    }
  } else if (compareVersions(VERSION, BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION) > 0) {
    // On a pi NEWER than the one the mirror reflects, a failure to parse the
    // installed list must not vanish silently — the drift guard exists
    // precisely to fail visibly.
    notices.push({
      color: "warning",
      text: "could not parse the installed pi's built-in slash-command list — the built-in mirror in hub/index.ts may be stale",
    });
  }
  if (!findLiveTheme() && compareVersions(VERSION, THEME_KEY_LAST_VERIFIED_PI_VERSION) > 0) {
    notices.push({
      color: "warning",
      text: `live theme not found under the globalThis symbol keys (last verified on pi v${THEME_KEY_LAST_VERIFIED_PI_VERSION}, running v${VERSION}); rendering unstyled — check THEME_SYMBOL_KEYS in hub/index.ts`,
    });
  }
  return notices;
}

// ---------------------------------------------------------------------------
// Background update check (npm, cached, offline-safe)
// ---------------------------------------------------------------------------

interface UpdateCache {
  checkedAt: number;
  latest: Record<string, string>;
}

/**
 * `latest` maps each spec to the newest version on its channel: the
 * `latest` dist-tag for a plain name, the named dist-tag for `pkg@tag`.
 */
function applyLatest(notices: Notice[], latest: Record<string, string>): void {
  const piLatest = latest[PI_PACKAGE];
  if (piLatest && compareVersions(piLatest, VERSION) > 0) {
    notices.push({
      color: "warning",
      text: `pi update available: v${piLatest} — run "pi update self"`,
    });
  }
  for (const packageSpec of configuredPackages()) {
    if (!packageSpec.startsWith("npm:")) continue;
    const name = packageSpec.slice("npm:".length);
    if (!isSafeNpmSpec(name)) continue; // also guards the path join in installedPackageVersion
    const remote = latest[name];
    // The spec may carry a dist-tag (`pkg@beta`) — look up the bare package
    // name, or the node_modules path is bogus and the notice is silently
    // skipped forever.
    const local = installedPackageVersion(splitNpmSpec(name).packageName);
    if (remote && local && compareVersions(remote, local) > 0) {
      notices.push({ color: "dim", text: `${name}: ${local} → ${remote} — run "pi update"` });
    }
  }
}

async function refreshUpdateNotices(
  pi: ExtensionAPI,
  notices: Notice[],
  invalidate: () => void,
  isFinished: () => boolean,
): Promise<void> {
  notices.push({ color: "dim", text: CHECKING_TEXT });
  invalidate();
  try {
    if (process.env.PI_OFFLINE) {
      const cached = readJsonSafe(join(getAgentDir(), CACHE_FILE_NAME)) as UpdateCache | undefined;
      if (cached?.latest) {
        applyLatest(notices, cached.latest);
        // Qualify the age: without this a week-old "update available"
        // looks current. Number.isFinite: a hand-edited/corrupted cache file
        // must not render "Invalid Date".
        if (Number.isFinite(cached.checkedAt)) {
          notices.push({
            color: "dim",
            text: `offline — update info cached ${relativeTimeLabel(new Date(cached.checkedAt))}`,
          });
        }
      }
    } else {
      const cacheFile = join(getAgentDir(), CACHE_FILE_NAME);
      const cache = readJsonSafe(cacheFile) as Partial<UpdateCache> | undefined;
      const cacheCheckedAt = cache?.checkedAt;
      const cacheIsFresh =
        typeof cacheCheckedAt === "number" &&
        Number.isFinite(cacheCheckedAt) &&
        Date.now() - cacheCheckedAt < CACHE_TTL_MS &&
        !!cache?.latest &&
        typeof cache.latest === "object";
      // Versions still valid from a fresh cache. Only specs missing from it
      // are fetched: packages added to settings.json since the last check,
      // and ones whose lookup failed last time — otherwise those would get
      // no update notice until the whole cache expired.
      const cachedLatest: Record<string, string> = cacheIsFresh ? { ...cache!.latest } : {};
      const specs = [
        PI_PACKAGE,
        ...configuredPackages()
          .filter((packageSpec) => packageSpec.startsWith("npm:"))
          .map((packageSpec) => packageSpec.slice("npm:".length))
          .filter(isSafeNpmSpec), // reject specs that could break out of the command line
      ];
      const specsToFetch = specs.filter((spec) => !Object.hasOwn(cachedLatest, spec));
      // One npm view per package: npm's multi-spec positional form is
      // unreliable (returns only the first package's value).
      // pi's exec() spawns with shell:false, so on Windows npm must go
      // through cmd.exe (npm is a .cmd shim; spawning it directly throws EINVAL).
      // cmd.exe re-parses the whole command line, which is why every spec is
      // validated with isSafeNpmSpec above before it is ever interpolated.
      const fetchedVersions: Record<string, string> = {};
      for (const spec of specsToFetch) {
        if (isFinished()) break; // hub was dismissed — stop the update checks
        try {
          // A `pkg@tag` spec follows its own dist-tag, not `latest`.
          const { packageName, distTag } = splitNpmSpec(spec);
          const viewArgs = ["view", packageName, `dist-tags.${distTag ?? "latest"}`, "--json"];
          // (tag names are limited to [a-z0-9-] by isSafeNpmSpec)
          const result =
            process.platform === "win32"
              ? await pi.exec("cmd.exe", ["/d", "/s", "/c", "npm", ...viewArgs], { timeout: 8000 })
              : await pi.exec("npm", viewArgs, { timeout: 8000 });
          if (result.code !== 0) continue;
          const versionValue: unknown = JSON.parse(result.stdout.trim());
          const tagName = distTag ?? "latest";
          if (typeof versionValue === "string") fetchedVersions[spec] = versionValue;
          else if (versionValue && typeof versionValue === "object") {
            // Some npm versions return the whole dist-tags object.
            const taggedVersion = (versionValue as Record<string, unknown>)[tagName];
            if (typeof taggedVersion === "string") fetchedVersions[spec] = taggedVersion;
          }
        } catch {
          // skip this package (offline, unknown name, bad response)
        }
      }
      const latestVersions = { ...cachedLatest, ...fetchedVersions };
      if (Object.keys(fetchedVersions).length > 0) {
        try {
          // Merging into a fresh cache keeps its checkedAt, so the TTL still
          // governs when every package is re-checked.
          const checkedAt = cacheIsFresh ? cacheCheckedAt : Date.now();
          writeFileSync(cacheFile, JSON.stringify({ checkedAt, latest: latestVersions }, null, 2));
        } catch {
          // cache write is best-effort
        }
      }
      applyLatest(notices, latestVersions);
    }
  } catch {
    // offline / npm missing / cache issues: silently skip update notices
  } finally {
    const checkingIndex = notices.findIndex((notice) => notice.text === CHECKING_TEXT);
    if (checkingIndex !== -1) notices.splice(checkingIndex, 1);
    if (!isFinished()) invalidate();
  }
}

// ---------------------------------------------------------------------------
// Session actions (command-context helpers)
// ---------------------------------------------------------------------------

function safeNotify(
  ctx: { hasUI: boolean; ui: { notify: (message: string, type?: "info" | "warning" | "error") => void } },
  message: string,
  type: "info" | "warning" | "error" = "error",
): void {
  try {
    if (ctx.hasUI) ctx.ui.notify(message, type);
  } catch {
    // extension instance may already be torn down (e.g. after a session switch)
  }
}

/**
 * Find a session by exact id or by unique id prefix. Session ids are 36-char
 * UUIDs; a prefix of 8+ characters (the length the error messages preview)
 * is plenty unique.
 */
function findSessionByIdOrPrefix(
  sessions: SessionInfo[],
  id: string,
): { target?: SessionInfo; ambiguous?: SessionInfo[] } {
  const exact = sessions.find((session) => session.id === id);
  if (exact) return { target: exact };
  if (id.length >= 8) {
    const matches = sessions.filter((session) => session.id.startsWith(id));
    if (matches.length === 1) return { target: matches[0] };
    if (matches.length > 1) return { ambiguous: matches };
  }
  return {};
}

async function switchToSessionById(ctx: ExtensionCommandContext, id: string): Promise<void> {
  const sessionManager = ctx.sessionManager;
  const sessions = await SessionManager.list(sessionManager.getCwd(), sessionManager.getSessionDir());
  const found = findSessionByIdOrPrefix(sessions, id);
  if (found.ambiguous) {
    const previews = found.ambiguous.slice(0, 5).map((session) => session.id.slice(0, 8)).join(", ");
    if (ctx.hasUI)
      ctx.ui.notify(
        `Ambiguous session id ${id.slice(0, 8)}… (matches: ${previews}…) — use a longer prefix`,
        "error",
      );
    return;
  }
  if (!found.target) {
    const preview = id.length > 12 ? `${id.slice(0, 12)}…` : id;
    if (ctx.hasUI)
      ctx.ui.notify(
        `No session found matching id ${preview} — try a longer prefix, or run /hub to browse sessions`,
        "error",
      );
    return;
  }
  const target = found.target;
  if (!ctx.isIdle()) {
    ctx.abort();
    await ctx.waitForIdle();
  }
  if (ctx.hasUI) {
    ctx.ui.notify(
      // Session names are agent-influenceable (see stripTerminalControlText) —
      // this notify is the second terminal sink for the raw name.
      `Switching to ${target.name
        ? `"${sessionTextPreview(target.name, 42)}"`
        : `session ${target.id.slice(0, 8)}…`}`,
      "info",
    );
  }
  await ctx.switchSession(target.path);
  // Do not use ctx after switchSession — the old extension instance is torn down.
}

// ---------------------------------------------------------------------------
// Hub editor
//
// A CustomEditor installed into the normal editor slot via
// ctx.ui.setEditorComponent. Interactive mode wires the REAL submit handler
// onto it (newEditor.onSubmit = defaultEditor.onSubmit), plus the real
// autocomplete provider and app action handlers — so slash commands typed
// here (built-in, extension, template, skill, bash) behave exactly as if
// typed in the normal editor. The session list is rendered above the input
// box and browsed with ↑↓ while the input is empty.
// ---------------------------------------------------------------------------

interface HubEditorOptions {
  ctx: ExtensionCommandContext;
  pi: ExtensionAPI;
  cwd: string;
  /**
   * Sessions to list (most recent first, non-empty only). The property is
   * REASSIGNED (not mutated) by refreshSessionList() while the hub is open,
   * so sessions created concurrently appear on the next browse; render
   * re-reads this.options.sessions each frame.
   */
  sessions: SessionInfo[];
  /** Mutated in place by refreshUpdateNotices while the hub is open. */
  notices: Notice[];
  /** Command names that should run as commands (built-ins ∪ pi.getCommands()). */
  commandNames: Set<string>;
  /** Names from pi.getCommands() only (extension/prompt/skill commands). */
  registeredCommandNames: Set<string>;
}

class HubEditor extends CustomEditor {
  // NB: must not shadow the base CustomEditor's PRIVATE `keybindings` field
  // (TS2415: a subclass may not redeclare a base private, even with the same
  // type, and cannot read it either) — hence the differently-named field.
  private keybindingManager: KeybindingsManager;
  // NB: no `tui` field here — the base Editor already keeps it as
  // `protected tui` (redeclaring it as private would be TS2415).
  private options: HubEditorOptions;
  // NB: must not shadow the base Editor's `theme` field (EditorTheme incl.
  // the selectList subtheme the autocomplete popup renders with).
  private hubTheme: HubTheme;
  private selectedIndex = 0;
  private restored = false;
  /** Throttle for refreshSessionList: one disk scan per interval, max. */
  private lastSessionListRefreshAt = 0;
  private refreshSessionListInFlight = false;

  constructor(
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings: KeybindingsManager,
    options: HubEditorOptions,
  ) {
    super(tui, editorTheme, keybindings);
    this.keybindingManager = keybindings;
    this.options = options;
    this.hubTheme = getLiveTheme();
    // esc → back to the normal editor (interactive mode copies the editor
    // text back into the default editor on restore, so typing is not lost).
    this.onEscape = () => this.restoreEditor();
  }

  isRestored(): boolean {
    return this.restored;
  }

  private appendDebugEvent(event: Record<string, unknown>): void {
    if (!process.env.PI_HUB_DEBUG) return;
    try {
      appendFileSync(process.env.PI_HUB_DEBUG, JSON.stringify({ time: Date.now(), ...event }) + "\n");
    } catch {
      /* ignore */
    }
  }

  /** Detach the hub editor and restore the default editor. */
  private restoreEditor(): void {
    if (this.restored) return;
    try {
      this.options.ctx.ui.setEditorComponent(undefined);
      // Latch only on success: if the restore throws, the hub editor is still
      // mounted and a later esc should be able to retry (with the latch set up
      // front, esc would be a permanent no-op and isRestored() would also stop
      // the update-notice re-renders while the hub is still visible).
      this.restored = true;
    } catch {
      // restore failed (e.g. interactive mode already gone) — leave
      // restored=false so a later esc retries
    }
  }

  /** True if the trimmed text should run as a command rather than a prompt. */
  private isCommand(text: string): boolean {
    if (text.startsWith("!")) return true; // bash — handled by the real submit path
    if (!text.startsWith("/")) return false;
    return this.options.commandNames.has(text.slice(1).split(/\s/, 1)[0]);
  }

  override handleInput(data: string): void {
    this.appendDebugEvent({ event: "input", data });
    if (this.keybindingManager.matches(data, "tui.input.submit")) {
      // Autocomplete open: let the editor accept the suggestion (slash
      // completions fall through to submit via the real onSubmit).
      if (this.isShowingAutocomplete()) {
        super.handleInput(data);
        return;
      }
      const text = this.getText().trim();
      if (text === "") {
        // Enter on the list: open the selected session.
        const session = this.options.sessions[this.selectedIndex];
        if (session) this.openSession(session);
        return;
      }
      if (this.isCommand(text)) this.submitAsCommand(text);
      else this.submitAsNewSessionPrompt(text);
      return;
    }
    // Empty input + arrows = browse the session list (otherwise the base
    // editor would use them for cursor movement / prompt history).
    if (this.getText() === "" && !this.isShowingAutocomplete()) {
      // Refresh the list as the user browses so sessions created while the
      // hub is open (e.g. by a concurrent pi process) appear on the next
      // keypress instead of only on the next /hub.
      if (this.keybindingManager.matches(data, "tui.select.up")) {
        this.moveSelection(-1);
        this.refreshSessionList();
        return;
      }
      if (this.keybindingManager.matches(data, "tui.select.down")) {
        this.moveSelection(1);
        this.refreshSessionList();
        return;
      }
    }
    super.handleInput(data);
  }

  private moveSelection(delta: number): void {
    const count = this.options.sessions.length;
    if (count === 0) return;
    this.selectedIndex = Math.min(count - 1, Math.max(0, this.selectedIndex + delta));
    this.appendDebugEvent({
      event: "selection",
      selectedIndex: this.selectedIndex,
      id: this.options.sessions[this.selectedIndex]?.id,
    });
    this.tui.requestRender();
  }

  /**
   * Re-list sessions in place so the list is not a one-shot snapshot from
   * showHub. The previous selection is preserved by id; overlapping calls
   * are dropped.
   */
  private refreshSessionList(): void {
    if (this.refreshSessionListInFlight) return;
    // Throttled: SessionManager.list() reads every session file, so every
    // arrow keypress must not trigger a full re-scan. The in-flight guard
    // prevents overlapping reads; this limits scans to 1 per 250 ms.
    const now = Date.now();
    if (now - this.lastSessionListRefreshAt < 250) return;
    this.lastSessionListRefreshAt = now;
    this.refreshSessionListInFlight = true;
    const sessionManager = this.options.ctx.sessionManager;
    void (async () => {
      try {
        const all = await SessionManager.list(
          sessionManager.getCwd(),
          sessionManager.getSessionDir(),
        );
        const next = all
          .filter((session) => session.messageCount > 0)
          .sort((a, b) => b.modified.getTime() - a.modified.getTime());
        const previousId = this.options.sessions[this.selectedIndex]?.id;
        const index = previousId ? next.findIndex((session) => session.id === previousId) : -1;
        this.options.sessions = next;
        this.selectedIndex = Math.max(0, index);
      } catch {
        // keep the stale list — browsing still works on it
      } finally {
        this.refreshSessionListInFlight = false;
        this.tui.requestRender();
      }
    })();
  }

  private openSession(session: SessionInfo): void {
    this.restoreEditor();
    void switchToSessionById(this.options.ctx, session.id).catch((err) =>
      safeNotify(
        this.options.ctx,
        `Switch failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /** Run text through the REAL editor submit (built-in + extension commands). */
  private submitAsCommand(text: string): void {
    // Wired by interactive mode: newEditor.onSubmit = defaultEditor.onSubmit.
    const submit = this.onSubmit;
    if (!submit) {
      // Defensive fallback wiring (interactive mode always wires onSubmit, so
      // this is effectively dead code unless that changes). The message path
      // only dispatches REGISTERED (extension/prompt/skill) commands —
      // built-ins and bash text would be delivered to the model as a prompt,
      // so refuse those instead of guessing.
      if (!text.startsWith("/")) {
        safeNotify(
          this.options.ctx,
          `bash text (!…) needs the normal editor to run — press esc and type it there`,
          "warning",
        );
        return;
      }
      const commandName = text.slice(1).split(/\s/, 1)[0];
      if (!this.options.registeredCommandNames.has(commandName)) {
        safeNotify(
          this.options.ctx,
          `/${commandName} needs the normal editor to run — press esc and type it there`,
          "warning",
        );
        return;
      }
    }
    this.restoreEditor();
    try {
      this.options.ctx.ui.setEditorText("");
    } catch {
      /* ignore */
    }
    if (submit) {
      submit(text);
    } else {
      // Registered command through the message path (expandPromptTemplates
      // dispatches it).
      this.options.pi.sendUserMessage(text, { expandPromptTemplates: true });
    }
  }

  /** Plain text: start a new session and send it as the first prompt. */
  private submitAsNewSessionPrompt(text: string): void {
    this.restoreEditor();
    try {
      this.options.ctx.ui.setEditorText("");
    } catch {
      /* ignore */
    }
    const ctx = this.options.ctx;
    const sessionManager = ctx.sessionManager;
    if (hasMessages(sessionManager)) {
      const parentSession = sessionManager.getSessionFile();
      void ctx
        .newSession({
          parentSession,
          withSession: async (newCtx) => {
            // The session was created but the prompt would be lost on failure
            // — say so instead of stranding the user in an empty session.
            void newCtx
              .sendUserMessage(text, { expandPromptTemplates: true })
              .catch((err) =>
                safeNotify(
                  newCtx,
                  `Sending the prompt to the new session failed: ${err instanceof Error ? err.message : String(err)}`,
                ),
              );
          },
        })
        .catch((err) =>
          safeNotify(ctx, `New session failed: ${err instanceof Error ? err.message : String(err)}`),
        );
    } else {
      // Already in a fresh session (e.g. the startup hub): send it directly.
      this.options.pi.sendUserMessage(text, { expandPromptTemplates: true });
    }
  }

  override render(width: number): string[] {
    // pi-tui stops the whole TUI when a rendered line is wider than the
    // terminal, so every hub-drawn line is clamped to `width` here; the
    // per-part budgets below only decide which part gets shortened first.
    const clampToWidth = (line: string): string => truncateToWidth(line, width);
    const editorLines = super.render(width);
    const footerLine = clampToWidth(
      this.hubTheme.fg("dim", "↑↓ select · enter open · /cmd run command · !bash · text new session · esc back"),
    );
    return [...this.renderHubLines(width).map(clampToWidth), ...editorLines, footerLine];
  }

  /** The title, notices and session list drawn above the editor (not yet width-clamped). */
  private renderHubLines(width: number): string[] {
    const theme = this.hubTheme;
    const lines: string[] = [];
    const titleExtra = truncateToWidth(
      `v${VERSION} · ${shortPath(this.options.cwd)}`,
      Math.max(1, width - "pi hub ".length),
    );
    lines.push(`${theme.fg("accent", theme.bold("pi hub"))} ${theme.fg("dim", titleExtra)}`);
    for (const notice of this.options.notices) {
      lines.push(theme.fg(notice.color, `  ${truncateToWidth(notice.text, Math.max(1, width - 2))}`));
    }
    lines.push("");
    const sessions = this.options.sessions;
    if (sessions.length > 0) {
      lines.push(
        theme.fg(
          "muted",
          `${sessions.length} session${sessions.length === 1 ? "" : "s"} for this directory — most recent first`,
        ),
      );
      const maxVisible = Math.max(3, Math.min(8, (process.stdout.rows || 24) - 14));
      const start = Math.max(
        0,
        Math.min(this.selectedIndex - maxVisible + 1, sessions.length - maxVisible),
      );
      const end = Math.min(sessions.length, start + maxVisible);
      for (let i = start; i < end; i++) {
        const session = sessions[i];
        // Truncate the description FIRST and size the label from the
        // truncated length — sizing from the raw length mis-allocates on
        // narrow terminals when the description itself exceeds its budget.
        // NB: the raw description is pure ASCII; if it ever embeds
        // session-derived text, compute its visible width instead of
        // using .length for the allocation below.
        const description = truncateToWidth(` ${sessionDescription(session)}`, Math.max(0, width - 16));
        const marker = i === this.selectedIndex ? "→" : " ";
        const label = truncateToWidth(sessionLabel(session), Math.max(1, width - description.length - 2));
        lines.push(
          `${theme.fg(i === this.selectedIndex ? "accent" : "text", `${marker} ${label}`)}${theme.fg("dim", description)}`,
        );
      }
      if (sessions.length > maxVisible) {
        lines.push(theme.fg("dim", `  ${sessions.length - maxVisible} more — ↑↓ to scroll`));
      }
    } else {
      lines.push(theme.fg("muted", "no saved sessions for this directory yet"));
    }
    return lines;
  }
}

// ---------------------------------------------------------------------------
// Hub dialog
// ---------------------------------------------------------------------------

async function showHub(ctx: ExtensionCommandContext, pi: ExtensionAPI): Promise<void> {
  if (!ctx.hasUI) return;
  const sessionManager = ctx.sessionManager;
  const cwd = sessionManager.getCwd();

  // Sessions for this directory, most recent first; skip empty sessions.
  const all = await SessionManager.list(cwd, sessionManager.getSessionDir());
  const sessions = all
    .filter((session) => session.messageCount > 0)
    .sort((a, b) => b.modified.getTime() - a.modified.getTime());

  const notices: Notice[] = buildLocalNotices(ctx);

  // Command names: built-ins plus everything pi registers (extension
  // commands, prompt templates, skills). getCommands() excludes built-ins,
  // so the registered set is tracked separately for the submit fallback.
  const commandNames = new Set(BUILTIN_COMMAND_NAMES);
  const registeredCommandNames = new Set<string>();
  try {
    for (const command of pi.getCommands()) {
      commandNames.add(command.name);
      registeredCommandNames.add(command.name);
    }
  } catch {
    // pi without getCommands — built-ins only
  }

  ctx.ui.setEditorComponent((tui, editorTheme, keybindings) => {
    const editor = new HubEditor(tui, editorTheme, keybindings, {
      ctx,
      pi,
      cwd,
      sessions,
      notices,
      commandNames,
      registeredCommandNames,
    });
    void refreshUpdateNotices(pi, notices, () => tui.requestRender(), () => editor.isRestored());
    return editor;
  });
}

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  pi.registerFlag("no-hub", {
    description: "Skip the session hub at startup and after /exit",
    type: "boolean",
    default: false,
  });

  const hubEnabled = (): boolean => pi.getFlag("no-hub") !== true;

  // -- /hub: show the hub (or open a specific session by id: /hub <sessionId>) --
  pi.registerCommand("hub", {
    description:
      "Show the session hub (switch sessions, run commands, start new sessions); /hub <sessionId> opens a session by id or id prefix",
    handler: async (args, ctx) => {
      const id = args.trim();
      if (ctx.mode !== "tui") {
        if (id) await switchToSessionById(ctx, id);
        else if (ctx.hasUI) ctx.ui.notify("The hub needs an interactive TUI session", "warning");
        return;
      }
      if (id) {
        await switchToSessionById(ctx, id);
        return;
      }
      if (!ctx.isIdle()) {
        ctx.abort();
        await ctx.waitForIdle();
      }
      await showHub(ctx, pi).catch((err) =>
        safeNotify(ctx, `Hub failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    },
  });

  // -- /exit: leave the session, return to the hub --
  pi.registerCommand("exit", {
    description:
      "Leave the current session and return to the hub (quits pi if the session is empty)",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.shutdown();
        return;
      }
      const sessionManager = ctx.sessionManager;
      if (!hasMessages(sessionManager)) {
        // Already on a fresh session — there is nothing to leave; quit for real.
        ctx.shutdown();
        return;
      }
      if (!ctx.isIdle()) {
        ctx.abort();
        await ctx.waitForIdle();
      }
      const enabled = hubEnabled();
      if (ctx.hasUI)
        ctx.ui.notify(enabled ? "Back to the hub — new session started" : "New session started", "info");
      const parentSession = sessionManager.getSessionFile();
      const result = await ctx.newSession({
        parentSession,
        withSession: enabled
          ? async (newCtx) => {
              // Bridge into /hub so the hub runs in a command context (which
              // can switch sessions). Fire-and-forget: the hub is interactive.
              // On failure the user is stranded in an empty session without
              // the hub — say so and tell them how to get it back.
              void newCtx
                .sendUserMessage("/hub", { expandPromptTemplates: true })
                .catch((err) =>
                  safeNotify(
                    newCtx,
                    `Hub failed to open: ${err instanceof Error ? err.message : String(err)} — run /hub to retry`,
                  ),
                );
            }
          : undefined,
      });
      if (result.cancelled) {
        // The switch was canceled, so the "new session started" notify above
        // was premature — correct it. Best-effort: the old ctx may already be
        // stale (safeNotify swallows that case).
        safeNotify(ctx, "Session switch canceled — still in the current session", "info");
      }
      // Do not use ctx after newSession — the old extension instance is torn down.
    },
  });

  // -- Automatic hub on plain startup --
  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup") return;
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    if (!hubEnabled()) return;
    if (hasMessages(ctx.sessionManager)) return; // -c / -r / --session loaded work
    // Bridge into /hub (command context) so the hub can switch sessions.
    // Note: the pi.* API sendUserMessage is fire-and-forget (returns void);
    // the runtime reports dispatch failures as extension errors itself.
    // Assumes plain `pi` startup carries no initial prompt — if a future pi
    // adds a positional one (e.g. `pi "do X"`), it would race this /hub
    // bridge; gate on it here when that lands.
    pi.sendUserMessage("/hub", { expandPromptTemplates: true });
  });
}