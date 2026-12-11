import { appendFileSync } from "node:fs";
import {
  CustomEditor,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type KeybindingsManager,
  type SessionInfo,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { type EditorTheme, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { describeError } from "./errors.ts";
import type { Notice } from "./notices.ts";
import { sessionDescription, sessionLabel, shortenHomePath } from "./session-text.ts";
import {
  hasMessagesOrUnreadable,
  listNonEmptySessionsNewestFirst,
  safeNotify,
  switchToSessionById,
} from "./sessions.ts";
import { getLiveThemeOrUnstyled, type HubTheme } from "./theme.ts";

const SESSION_LIST_REFRESH_INTERVAL_MS = 250;
const FOOTER_TEXT = "↑↓ select · enter open · /cmd run command · !bash · text new session · esc back";

export interface HubEditorOptions {
  context: ExtensionCommandContext;
  pi: ExtensionAPI;
  cwd: string;
  sessions: SessionInfo[];
  notices: Notice[];
  commandNames: Set<string>;
  registeredCommandNames: Set<string>;
}

export class HubEditor extends CustomEditor {
  private keybindingManager: KeybindingsManager;
  private options: HubEditorOptions;
  private hubTheme: HubTheme;
  private selectedIndex = 0;
  private restored = false;
  private lastSessionListRefreshAt = 0;
  private sessionListRefreshInFlight = false;

  constructor(
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings: KeybindingsManager,
    options: HubEditorOptions,
  ) {
    super(tui, editorTheme, keybindings);
    this.keybindingManager = keybindings;
    this.options = options;
    this.hubTheme = getLiveThemeOrUnstyled();
    this.onEscape = () => this.restoreEditor();
  }

  isRestored(): boolean {
    return this.restored;
  }

  private appendDebugEvent(event: Record<string, unknown>): void {
    const debugLogFile = process.env.PI_HUB_DEBUG;
    if (!debugLogFile) return;
    try {
      appendFileSync(debugLogFile, `${JSON.stringify({ time: Date.now(), ...event })}\n`);
    } catch {}
  }

  private restoreEditor(): void {
    if (this.restored) return;
    try {
      this.options.context.ui.setEditorComponent(undefined);
      this.restored = true;
    } catch {}
  }

  private isCommand(text: string): boolean {
    if (text.startsWith("!")) return true;
    if (!text.startsWith("/")) return false;
    return this.options.commandNames.has(extractCommandName(text));
  }

  override handleInput(data: string): void {
    this.appendDebugEvent({ event: "input", data });
    if (this.keybindingManager.matches(data, "tui.input.submit")) {
      this.handleSubmitKey(data);
      return;
    }
    if (this.getText() === "" && !this.isShowingAutocomplete()) {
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

  private handleSubmitKey(data: string): void {
    if (this.isShowingAutocomplete()) {
      super.handleInput(data);
      return;
    }
    const text = this.getText().trim();
    if (text === "") {
      const session = this.options.sessions[this.selectedIndex];
      if (session) this.openSession(session);
      return;
    }
    if (this.isCommand(text)) this.submitAsCommand(text);
    else this.submitAsNewSessionPrompt(text);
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

  private refreshSessionList(): void {
    if (this.sessionListRefreshInFlight) return;
    const now = Date.now();
    if (now - this.lastSessionListRefreshAt < SESSION_LIST_REFRESH_INTERVAL_MS) return;
    this.lastSessionListRefreshAt = now;
    this.sessionListRefreshInFlight = true;
    void (async () => {
      try {
        const sessions = await listNonEmptySessionsNewestFirst(this.options.context.sessionManager);
        const previousId = this.options.sessions[this.selectedIndex]?.id;
        const index = previousId ? sessions.findIndex((session) => session.id === previousId) : -1;
        this.options.sessions = sessions;
        this.selectedIndex = Math.max(0, index);
      } catch {
      } finally {
        this.sessionListRefreshInFlight = false;
        this.tui.requestRender();
      }
    })();
  }

  private openSession(session: SessionInfo): void {
    this.restoreEditor();
    switchToSessionById(this.options.context, session.id).catch((error) =>
      safeNotify(this.options.context, `Switch failed: ${describeError(error)}`),
    );
  }

  private clearEditorText(): void {
    try {
      this.options.context.ui.setEditorText("");
    } catch {}
  }

  private submitAsCommand(text: string): void {
    // pi-api: interactive mode copies the default editor's onSubmit onto this editor, so commands
    // dispatch exactly as if typed there.
    const submit = this.onSubmit;
    if (!submit && !this.canRunWithoutEditorSubmit(text)) return;
    this.restoreEditor();
    this.clearEditorText();
    if (submit) submit(text);
    else this.options.pi.sendUserMessage(text, { expandPromptTemplates: true });
  }

  private canRunWithoutEditorSubmit(text: string): boolean {
    // pi-api: without the editor's onSubmit, sendUserMessage dispatches only registered
    // commands; built-ins and bash would reach the model as a prompt.
    const commandName = extractCommandName(text);
    if (text.startsWith("/") && this.options.registeredCommandNames.has(commandName)) return true;
    const label = text.startsWith("/") ? `/${commandName}` : "bash text (!…)";
    safeNotify(
      this.options.context,
      `${label} needs the normal editor to run — press esc and type it there`,
      "warning",
    );
    return false;
  }

  private submitAsNewSessionPrompt(text: string): void {
    this.restoreEditor();
    this.clearEditorText();
    const context = this.options.context;
    if (!hasMessagesOrUnreadable(context.sessionManager)) {
      this.options.pi.sendUserMessage(text, { expandPromptTemplates: true });
      return;
    }
    context
      .newSession({
        parentSession: context.sessionManager.getSessionFile(),
        withSession: async (newSessionContext) => {
          newSessionContext
            .sendUserMessage(text, { expandPromptTemplates: true })
            .catch((error) =>
              safeNotify(
                newSessionContext,
                `Sending the prompt to the new session failed: ${describeError(error)}`,
              ),
            );
        },
      })
      .catch((error) => safeNotify(context, `New session failed: ${describeError(error)}`));
  }

  override render(width: number): string[] {
    // pi-api: pi-tui stops the whole TUI when a rendered line is wider than the terminal.
    const clampToWidth = (line: string): string => truncateToWidth(line, width);
    const editorLines = super.render(width);
    const footerLine = clampToWidth(this.hubTheme.fg("dim", FOOTER_TEXT));
    return [...this.renderHubLines(width).map(clampToWidth), ...editorLines, footerLine];
  }

  private renderHubLines(width: number): string[] {
    const theme = this.hubTheme;
    const title = `v${VERSION} · ${shortenHomePath(this.options.cwd)}`;
    const lines = [`${theme.fg("accent", theme.bold("pi hub"))} ${theme.fg("dim", title)}`];
    for (const notice of this.options.notices) {
      lines.push(theme.fg(notice.color, `  ${notice.text}`));
    }
    lines.push("");
    lines.push(...this.renderSessionList(width));
    return lines;
  }

  private renderSessionList(width: number): string[] {
    const theme = this.hubTheme;
    const sessions = this.options.sessions;
    if (sessions.length === 0) return [theme.fg("muted", "no saved sessions for this directory yet")];
    const plural = sessions.length === 1 ? "" : "s";
    const lines = [
      theme.fg("muted", `${sessions.length} session${plural} for this directory — most recent first`),
    ];
    const maxVisible = Math.max(3, Math.min(8, (process.stdout.rows || 24) - 14));
    const start = Math.max(0, Math.min(this.selectedIndex - maxVisible + 1, sessions.length - maxVisible));
    const end = Math.min(sessions.length, start + maxVisible);
    for (let index = start; index < end; index++) {
      const session = sessions[index];
      if (!session) continue;
      const isSelected = index === this.selectedIndex;
      const description = truncateToWidth(` ${sessionDescription(session)}`, Math.max(0, width - 16));
      const label = truncateToWidth(
        sessionLabel(session),
        Math.max(1, width - visibleWidth(description) - 2),
      );
      const marker = isSelected ? "→" : " ";
      lines.push(
        `${theme.fg(isSelected ? "accent" : "text", `${marker} ${label}`)}${theme.fg("dim", description)}`,
      );
    }
    if (sessions.length > maxVisible) {
      lines.push(theme.fg("dim", `  ${sessions.length - maxVisible} more — ↑↓ to scroll`));
    }
    return lines;
  }
}

function extractCommandName(text: string): string {
  return text.slice(1).split(/\s/, 1)[0] ?? "";
}
