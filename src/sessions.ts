import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import {
  type ExtensionCommandContext,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { describeError } from "./errors.ts";
import { sessionTextPreview } from "./session-text.ts";

const MINIMUM_SESSION_ID_PREFIX_LENGTH = 8;

interface NotifyCapableContext {
  hasUI: boolean;
  ui: { notify: (message: string, type?: "info" | "warning" | "error") => void };
}

interface SessionListSource {
  getCwd(): string;
  getSessionDir(): string;
}

export function hasMessagesOrUnreadable(sessionManager: { getEntries(): unknown[] }): boolean {
  try {
    return sessionManager.getEntries().some((entry) => (entry as { type?: string }).type === "message");
  } catch {
    return true;
  }
}

export function safeNotify(
  context: NotifyCapableContext,
  message: string,
  type: "info" | "warning" | "error" = "error",
): void {
  try {
    if (context.hasUI) context.ui.notify(message, type);
  } catch {}
}

export async function listNonEmptySessionsNewestFirst(
  sessionManager: SessionListSource,
): Promise<SessionInfo[]> {
  const sessions = await SessionManager.list(sessionManager.getCwd(), sessionManager.getSessionDir());
  return sessions
    .filter((session) => session.messageCount > 0)
    .sort((first, second) => second.modified.getTime() - first.modified.getTime());
}

export function findSessionByIdOrPrefix(
  sessions: SessionInfo[],
  id: string,
): { target?: SessionInfo; ambiguous?: SessionInfo[] } {
  const exact = sessions.find((session) => session.id === id);
  if (exact) return { target: exact };
  if (id.length < MINIMUM_SESSION_ID_PREFIX_LENGTH) return {};
  const matches = sessions.filter((session) => session.id.startsWith(id));
  if (matches.length === 1) return { target: matches[0] };
  if (matches.length > 1) return { ambiguous: matches };
  return {};
}

export function renameSession(
  context: NotifyCapableContext & { sessionManager: { getSessionFile(): string | undefined } },
  pi: { setSessionName(name: string): void },
  session: SessionInfo,
  name: string,
): boolean {
  try {
    // pi-api: the open session's name lives in pi's memory too, so it goes through setSessionName;
    // other sessions get a session_info entry appended to their file, as pi's /resume picker does.
    if (session.path === context.sessionManager.getSessionFile()) pi.setSessionName(name);
    else SessionManager.open(session.path).appendSessionInfo(name);
    return true;
  } catch (error) {
    safeNotify(context, `Rename failed: ${describeError(error)}`);
    return false;
  }
}

export type SessionDeletion =
  | { deleted: true; method: "trash" | "unlink" }
  | { deleted: false; error: string };

// pi-api: pi's /resume picker deletes the same way: the `trash` command when it is installed,
// otherwise the file is removed for good.
export async function deleteSessionFile(
  path: string,
  runTrash: (args: string[]) => { status: number | null } = (args) => spawnSync("trash", args),
): Promise<SessionDeletion> {
  // security: no shell, and "--" keeps a path that starts with "-" from being read as an option.
  const trashResult = runTrash(path.startsWith("-") ? ["--", path] : [path]);
  if (trashResult.status === 0 || !existsSync(path)) return { deleted: true, method: "trash" };
  try {
    await unlink(path);
    return { deleted: true, method: "unlink" };
  } catch (error) {
    return { deleted: false, error: describeError(error) };
  }
}

export async function switchToSessionById(context: ExtensionCommandContext, id: string): Promise<void> {
  const sessionManager = context.sessionManager;
  const sessions = await SessionManager.list(sessionManager.getCwd(), sessionManager.getSessionDir());
  const found = findSessionByIdOrPrefix(sessions, id);
  if (found.ambiguous) {
    const previews = found.ambiguous
      .slice(0, 5)
      .map((session) => session.id.slice(0, 8))
      .join(", ");
    safeNotify(
      context,
      `Ambiguous session id ${id.slice(0, 8)}… (matches: ${previews}…) — use a longer prefix`,
    );
    return;
  }
  const target = found.target;
  if (!target) {
    const preview = id.length > 12 ? `${id.slice(0, 12)}…` : id;
    safeNotify(
      context,
      `No session found matching id ${preview} — try a longer prefix, or run /hub to browse sessions`,
    );
    return;
  }
  if (!context.isIdle()) {
    context.abort();
    await context.waitForIdle();
  }
  const targetDescription = target.name
    ? `"${sessionTextPreview(target.name)}"`
    : `session ${target.id.slice(0, 8)}…`;
  safeNotify(context, `Switching to ${targetDescription}`, "info");
  // pi-api: switchSession tears down this extension instance; context must not be used after it.
  await context.switchSession(target.path);
}
