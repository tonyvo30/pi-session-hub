import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describeError } from "./src/errors.ts";
import { hasMessagesOrUnreadable, safeNotify, switchToSessionById } from "./src/sessions.ts";
import { showHub } from "./src/show-hub.ts";

// pi-api: only command handlers get a context that can switch sessions, so the automatic hub
// opens by sending this command rather than calling showHub directly.
const OPEN_HUB_COMMAND = "/hub";

async function waitUntilIdle(ctx: ExtensionCommandContext): Promise<void> {
  if (ctx.isIdle()) return;
  ctx.abort();
  await ctx.waitForIdle();
}

export default function registerSessionHub(pi: ExtensionAPI): void {
  pi.registerFlag("no-hub", {
    description: "Skip the session hub at startup and after /exit",
    type: "boolean",
    default: false,
  });
  const hubEnabled = (): boolean => pi.getFlag("no-hub") !== true;

  pi.registerCommand("hub", {
    description:
      "Show the session hub (switch sessions, run commands, start new sessions); /hub <sessionId> opens a session by id or id prefix",
    handler: async (args, ctx) => {
      const id = args.trim();
      if (id) {
        await switchToSessionById(ctx, id);
        return;
      }
      if (ctx.mode !== "tui") {
        safeNotify(ctx, "The hub needs an interactive TUI session", "warning");
        return;
      }
      await waitUntilIdle(ctx);
      await showHub(ctx, pi).catch((error) => safeNotify(ctx, `Hub failed: ${describeError(error)}`));
    },
  });

  pi.registerCommand("exit", {
    description: "Leave the current session and return to the hub (quits pi if the session is empty)",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui" || !hasMessagesOrUnreadable(ctx.sessionManager)) {
        ctx.shutdown();
        return;
      }
      await waitUntilIdle(ctx);
      const enabled = hubEnabled();
      safeNotify(ctx, enabled ? "Back to the hub — new session started" : "New session started", "info");
      // pi-api: newSession tears down this extension instance; ctx must not be used after it,
      // except through safeNotify.
      const result = await ctx.newSession({
        parentSession: ctx.sessionManager.getSessionFile(),
        withSession: enabled
          ? async (newCtx) => {
              newCtx
                .sendUserMessage(OPEN_HUB_COMMAND, { expandPromptTemplates: true })
                .catch((error) =>
                  safeNotify(newCtx, `Hub failed to open: ${describeError(error)} — run /hub to retry`),
                );
            }
          : undefined,
      });
      if (result.cancelled) {
        safeNotify(ctx, "Session switch canceled — still in the current session", "info");
      }
    },
  });

  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup" || ctx.mode !== "tui" || !ctx.hasUI || !hubEnabled()) return;
    if (hasMessagesOrUnreadable(ctx.sessionManager)) return;
    pi.sendUserMessage(OPEN_HUB_COMMAND, { expandPromptTemplates: true });
  });
}
