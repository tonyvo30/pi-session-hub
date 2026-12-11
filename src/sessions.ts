import {
  type ExtensionCommandContext,
  type SessionInfo,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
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
  ctx: NotifyCapableContext,
  message: string,
  type: "info" | "warning" | "error" = "error",
): void {
  try {
    if (ctx.hasUI) ctx.ui.notify(message, type);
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

export async function switchToSessionById(ctx: ExtensionCommandContext, id: string): Promise<void> {
  const sessionManager = ctx.sessionManager;
  const sessions = await SessionManager.list(sessionManager.getCwd(), sessionManager.getSessionDir());
  const found = findSessionByIdOrPrefix(sessions, id);
  if (found.ambiguous) {
    const previews = found.ambiguous
      .slice(0, 5)
      .map((session) => session.id.slice(0, 8))
      .join(", ");
    safeNotify(ctx, `Ambiguous session id ${id.slice(0, 8)}… (matches: ${previews}…) — use a longer prefix`);
    return;
  }
  const target = found.target;
  if (!target) {
    const preview = id.length > 12 ? `${id.slice(0, 12)}…` : id;
    safeNotify(
      ctx,
      `No session found matching id ${preview} — try a longer prefix, or run /hub to browse sessions`,
    );
    return;
  }
  if (!ctx.isIdle()) {
    ctx.abort();
    await ctx.waitForIdle();
  }
  const targetDescription = target.name
    ? `"${sessionTextPreview(target.name)}"`
    : `session ${target.id.slice(0, 8)}…`;
  safeNotify(ctx, `Switching to ${targetDescription}`, "info");
  // pi-api: switchSession tears down this extension instance; ctx must not be used after it.
  await ctx.switchSession(target.path);
}
