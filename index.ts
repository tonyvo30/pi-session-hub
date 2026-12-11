import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describeError } from "./src/errors.ts";
import { hasMessagesOrUnreadable, safeNotify, switchToSessionById } from "./src/sessions.ts";
import { showHub } from "./src/show-hub.ts";

// pi-api: only command handlers get a context that can switch sessions, so the automatic hub
// opens by sending this command rather than calling showHub directly.
const OPEN_HUB_COMMAND = "/hub";

async function waitUntilIdle(context: ExtensionCommandContext): Promise<void> {
  if (context.isIdle()) return;
  context.abort();
  await context.waitForIdle();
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
    handler: async (args, context) => {
      const id = args.trim();
      if (id) {
        await switchToSessionById(context, id);
        return;
      }
      if (context.mode !== "tui") {
        safeNotify(context, "The hub needs an interactive TUI session", "warning");
        return;
      }
      await waitUntilIdle(context);
      await showHub(context, pi).catch((error) => safeNotify(context, `Hub failed: ${describeError(error)}`));
    },
  });

  pi.registerCommand("exit", {
    description: "Leave the current session and return to the hub (quits pi if the session is empty)",
    handler: async (_args, context) => {
      if (context.mode !== "tui" || !hasMessagesOrUnreadable(context.sessionManager)) {
        context.shutdown();
        return;
      }
      await waitUntilIdle(context);
      const enabled = hubEnabled();
      safeNotify(context, enabled ? "Back to the hub — new session started" : "New session started", "info");
      // pi-api: newSession tears down this extension instance; context must not be used after it,
      // except through safeNotify.
      const result = await context.newSession({
        parentSession: context.sessionManager.getSessionFile(),
        withSession: enabled
          ? async (newSessionContext) => {
              newSessionContext
                .sendUserMessage(OPEN_HUB_COMMAND, { expandPromptTemplates: true })
                .catch((error) =>
                  safeNotify(
                    newSessionContext,
                    `Hub failed to open: ${describeError(error)} — run /hub to retry`,
                  ),
                );
            }
          : undefined,
      });
      if (result.cancelled) {
        safeNotify(context, "Session switch canceled — still in the current session", "info");
      }
    },
  });

  pi.on("session_start", (event, context) => {
    if (event.reason !== "startup" || context.mode !== "tui" || !context.hasUI || !hubEnabled()) return;
    if (hasMessagesOrUnreadable(context.sessionManager)) return;
    pi.sendUserMessage(OPEN_HUB_COMMAND, { expandPromptTemplates: true });
  });
}
