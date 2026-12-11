import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { BUILTIN_COMMAND_NAMES } from "./builtin-commands.ts";
import { HubEditor } from "./hub-editor.ts";
import { buildLocalNotices } from "./notices.ts";
import { listNonEmptySessionsNewestFirst } from "./sessions.ts";
import { refreshUpdateNotices } from "./update-check.ts";

function listRegisteredCommandNames(pi: ExtensionAPI): Set<string> {
  try {
    return new Set(pi.getCommands().map((command) => command.name));
  } catch {
    return new Set();
  }
}

export async function showHub(context: ExtensionCommandContext, pi: ExtensionAPI): Promise<void> {
  if (!context.hasUI) return;
  const sessions = await listNonEmptySessionsNewestFirst(context.sessionManager);
  const notices = buildLocalNotices(context);
  const registeredCommandNames = listRegisteredCommandNames(pi);
  const commandNames = new Set([...BUILTIN_COMMAND_NAMES, ...registeredCommandNames]);
  context.ui.setEditorComponent((tui, editorTheme, keybindings) => {
    const editor = new HubEditor(tui, editorTheme, keybindings, {
      context,
      pi,
      cwd: context.sessionManager.getCwd(),
      sessions,
      notices,
      commandNames,
      registeredCommandNames,
    });
    void refreshUpdateNotices(
      pi,
      notices,
      () => tui.requestRender(),
      () => editor.isRestored(),
    );
    // pi-api: pi removes extension editors before a session switch without telling them, for example
    // when a session is picked in pi's picker opened from the hub.
    const stopWatchingShutdown = pi.on("session_shutdown", () => {
      editor.markClosedByPi();
      stopWatchingShutdown();
    });
    return editor;
  });
}
