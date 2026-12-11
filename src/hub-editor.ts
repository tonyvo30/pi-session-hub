import { appendFileSync } from "node:fs";
import {
  CustomEditor,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type KeybindingsManager,
  type SessionInfo,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type EditorTheme,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { describeError } from "./errors.ts";
import { type HubMode, HubStateProbe } from "./hub-state-probe.ts";
import type { Notice } from "./notices.ts";
import {
  readSessionPreview,
  type SessionPreview,
  SessionPreviewCache,
  type SessionPreviewReader,
} from "./session-preview.ts";
import {
  filterFromEditorText,
  sessionDescription,
  sessionLabel,
  sessionMatchesFilter,
  sessionTextPreview,
  shortenHomePath,
} from "./session-text.ts";
import { buildSessionTreeRows, type SessionTreeRow } from "./session-tree.ts";
import {
  deleteSessionFile,
  hasMessagesOrUnreadable,
  listNonEmptySessionsNewestFirst,
  renameSession,
  type SessionDeletion,
  safeNotify,
  switchToSessionById,
} from "./sessions.ts";
import { getLiveThemeOrUnstyled, type HubTheme } from "./theme.ts";

const SESSION_LIST_REFRESH_INTERVAL_MS = 250;
const MINIMUM_VISIBLE_SESSIONS = 3;
const MAXIMUM_VISIBLE_SESSIONS = 8;
const ROWS_RESERVED_FOR_PI_FOOTER = 4;
const PREVIEW_LINE_COUNT = 2;
const PREVIEW_LOAD_DELAY_MS = 120;
const FILTER_FOOTER_TEXT =
  "↑↓ pick a match to open it · enter starts a new session with this text · esc back";
const FILTER_PICKED_FOOTER_TEXT = "enter opens the picked session · keep typing to refine · esc back";
const RENAME_FOOTER_TEXT = "enter saves the name · esc cancels";
const DELETE_FOOTER_TEXT = "enter deletes the session · esc keeps it";

export interface HubEditorOptions {
  context: ExtensionCommandContext;
  pi: ExtensionAPI;
  cwd: string;
  sessions: SessionInfo[];
  notices: Notice[];
  commandNames: Set<string>;
  registeredCommandNames: Set<string>;
  readSessionPreview?: SessionPreviewReader;
  deleteSessionFile?: (path: string) => Promise<SessionDeletion>;
}

export class HubEditor extends CustomEditor {
  private keybindingManager: KeybindingsManager;
  private options: HubEditorOptions;
  private hubTheme: HubTheme;
  private selectedIndex = 0;
  private restored = false;
  private lastSessionListRefreshAt = 0;
  private sessionListRefreshInFlight = false;
  private lastFilter = "";
  private matchPicked = false;
  private lastMaxVisibleSessions = MAXIMUM_VISIBLE_SESSIONS;
  private previewCache: SessionPreviewCache;
  private renameTarget: SessionInfo | undefined;
  private deleteTarget: SessionInfo | undefined;
  private sessionTree: { sessions: SessionInfo[]; rows: SessionTreeRow[] } | undefined;
  private textBeforeRename = "";
  private stateProbe = new HubStateProbe();
  private lastPreviewShown = false;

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
    this.onEscape = () => {
      if (this.deleteTarget) this.cancelDelete();
      else if (this.renameTarget) this.finishRename(false);
      else this.restoreEditor();
    };
    this.previewCache = new SessionPreviewCache(
      options.readSessionPreview ?? readSessionPreview,
      () => this.tui.requestRender(),
      PREVIEW_LOAD_DELAY_MS,
    );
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
      this.previewCache.dispose();
    } catch {}
    this.recordState();
  }

  markClosedByPi(): void {
    if (this.restored) return;
    this.restored = true;
    this.previewCache.dispose();
    this.recordState();
  }

  private currentMode(): HubMode {
    if (this.deleteTarget) return "delete";
    if (this.renameTarget) return "rename";
    return this.currentFilter() === "" ? "browse" : "filter";
  }

  private recordState(): void {
    if (!this.stateProbe.isEnabled()) return;
    const matchingSessions = this.visibleSessions();
    this.stateProbe.record({
      restored: this.restored,
      mode: this.currentMode(),
      editorText: this.getText(),
      filter: this.currentFilter(),
      matchPicked: this.matchPicked,
      selectedSessionId: (this.isSelectionShown() ? this.selectedSession()?.id : undefined) ?? null,
      matchingSessionIds: matchingSessions.map((session) => session.id),
      sessionCount: this.options.sessions.length,
      sessionRowLimit: this.lastMaxVisibleSessions,
      previewShown: this.lastPreviewShown,
    });
  }

  private isCommand(text: string): boolean {
    if (text.startsWith("!")) return true;
    if (!text.startsWith("/")) return false;
    return this.options.commandNames.has(extractCommandName(text));
  }

  override handleInput(data: string): void {
    this.appendDebugEvent({ event: "input", data });
    const keybindings = this.keybindingManager;
    if (this.deleteTarget) {
      if (keybindings.matches(data, "tui.select.confirm")) this.confirmDelete();
      else if (keybindings.matches(data, "tui.select.cancel")) this.cancelDelete();
      return;
    }
    if (this.renameTarget) {
      if (keybindings.matches(data, "tui.input.submit") && !this.isShowingAutocomplete()) {
        this.finishRename(true);
      } else {
        super.handleInput(data);
      }
      return;
    }
    if (keybindings.matches(data, "tui.input.submit")) {
      this.handleSubmitKey(data);
      return;
    }
    if (!this.isShowingAutocomplete() && this.handleHubKey(data)) return;
    super.handleInput(data);
    this.resetSelectionWhenFilterChanges();
  }

  private handleHubKey(data: string): boolean {
    const keybindings = this.keybindingManager;
    if (this.getText() === "" && keybindings.matches(data, "tui.input.tab")) {
      this.openResumePickerForAllFolders(data);
      return true;
    }
    if (keybindings.matches(data, "app.session.rename")) {
      const picked = this.pickedSession();
      if (!picked) return false;
      this.startRename(picked);
      return true;
    }
    const isEditorEmpty = this.getText() === "";
    const isDeleteKey =
      keybindings.matches(data, "app.session.delete") ||
      (isEditorEmpty && keybindings.matches(data, "app.session.deleteNoninvasive"));
    if (isDeleteKey) {
      const picked = this.pickedSession();
      if (picked) this.startDelete(picked);
      return picked !== undefined || isEditorEmpty;
    }
    return this.handleSelectionKey(data);
  }

  private pickedSession(): SessionInfo | undefined {
    const isPicked = this.getText() === "" || (this.matchPicked && this.currentFilter() !== "");
    return isPicked ? this.selectedSession() : undefined;
  }

  private openSessionFile(): string | undefined {
    try {
      return this.options.context.sessionManager.getSessionFile();
    } catch {
      return undefined;
    }
  }

  private startDelete(session: SessionInfo): void {
    if (session.path === this.openSessionFile()) {
      safeNotify(this.options.context, "The open session cannot be deleted", "warning");
      return;
    }
    this.deleteTarget = session;
    this.tui.requestRender();
  }

  private cancelDelete(): void {
    this.deleteTarget = undefined;
    this.tui.requestRender();
  }

  private confirmDelete(): void {
    const session = this.deleteTarget;
    this.deleteTarget = undefined;
    if (!session) return;
    const deleteFile = this.options.deleteSessionFile ?? deleteSessionFile;
    void deleteFile(session.path).then((result) => {
      const label = sessionLabel(session);
      if (!result.deleted) {
        safeNotify(this.options.context, `Deleting "${label}" failed: ${result.error}`);
      } else {
        this.options.sessions = this.options.sessions.filter((listed) => listed.id !== session.id);
        this.selectedIndex = Math.max(0, Math.min(this.selectedIndex, this.visibleSessions().length - 1));
        const how = result.method === "trash" ? "moved to the trash" : "deleted permanently";
        safeNotify(this.options.context, `"${label}" ${how}`, "info");
      }
      this.tui.requestRender();
    });
    this.tui.requestRender();
  }

  private openResumePickerForAllFolders(tabKeyData: string): void {
    // pi-api: pi copies its action handlers onto this editor. This one shows pi's picker in place of
    // the hub; closing the picker shows the hub again, and a session switch removes the hub.
    const showResumePicker = this.actionHandlers.get("app.session.resume");
    if (!showResumePicker) {
      this.submitAsCommand("/resume");
      return;
    }
    const picker = this.captureFocusedComponent(showResumePicker);
    // pi-api: the picker opens on the current folder and has no option for all folders; tab is its
    // own scope toggle, so the same key is passed on to it.
    if (picker && picker !== this) picker.handleInput?.(tabKeyData);
  }

  private captureFocusedComponent(action: () => void): Component | undefined {
    const tui = this.tui;
    const setFocus = tui.setFocus;
    const hadOwnSetFocus = Object.hasOwn(tui, "setFocus");
    let focusedComponent: Component | undefined;
    tui.setFocus = (component) => {
      focusedComponent = component ?? undefined;
      setFocus.call(tui, component);
    };
    try {
      action();
    } finally {
      if (hadOwnSetFocus) tui.setFocus = setFocus;
      else Reflect.deleteProperty(tui, "setFocus");
    }
    return focusedComponent;
  }

  private startRename(session: SessionInfo): void {
    this.renameTarget = session;
    this.textBeforeRename = this.getText();
    this.setText(session.name ?? "");
    this.tui.requestRender();
  }

  private finishRename(save: boolean): void {
    const session = this.renameTarget;
    const name = this.getText().trim();
    this.renameTarget = undefined;
    this.setText(this.textBeforeRename);
    if (save && session && name && name !== session.name) {
      const renamed = renameSession(this.options.context, this.options.pi, session, name);
      if (renamed) {
        this.options.sessions = this.options.sessions.map((listed) =>
          listed.id === session.id ? { ...listed, name } : listed,
        );
      }
    }
    this.tui.requestRender();
  }

  private handleSubmitKey(data: string): void {
    if (this.isShowingAutocomplete()) {
      super.handleInput(data);
      return;
    }
    const text = this.getText().trim();
    const selectedSession = this.selectedSession();
    if (text === "" || (this.matchPicked && selectedSession && this.currentFilter() !== "")) {
      if (selectedSession) this.openSession(selectedSession);
      return;
    }
    if (this.isCommand(text)) this.submitAsCommand(text);
    else this.submitAsNewSessionPrompt(text);
  }

  override get capturesViewportInput(): boolean {
    // pi-api: in full-screen mode pi-tui scrolls the transcript with page keys unless the focused
    // component captures them, so the hub captures them while its list takes the selection keys.
    return super.capturesViewportInput || this.listTakesSelectionKeys();
  }

  private listTakesSelectionKeys(): boolean {
    if (this.restored || this.renameTarget || this.deleteTarget) return false;
    if (this.getText() === "") return true;
    return this.currentFilter() !== "" && this.visibleSessions().length > 0;
  }

  private handleSelectionKey(data: string): boolean {
    if (!this.listTakesSelectionKeys()) return false;
    const isEditorEmpty = this.getText() === "";
    const visibleCount = this.visibleSessions().length;
    const keybindings = this.keybindingManager;
    const pageSize = this.lastMaxVisibleSessions;
    let targetIndex: number;
    if (keybindings.matches(data, "tui.select.up")) targetIndex = this.selectedIndex - 1;
    else if (keybindings.matches(data, "tui.select.down")) targetIndex = this.selectedIndex + 1;
    else if (keybindings.matches(data, "tui.select.pageUp")) targetIndex = this.selectedIndex - pageSize;
    else if (keybindings.matches(data, "tui.select.pageDown")) targetIndex = this.selectedIndex + pageSize;
    else if (isEditorEmpty && keybindings.matches(data, "tui.editor.cursorLineStart")) targetIndex = 0;
    else if (isEditorEmpty && keybindings.matches(data, "tui.editor.cursorLineEnd"))
      targetIndex = visibleCount - 1;
    else return false;
    if (!isEditorEmpty && !this.matchPicked) {
      this.matchPicked = true;
      targetIndex = 0;
    }
    this.moveSelectionTo(targetIndex);
    this.refreshSessionList();
    return true;
  }

  private moveSelectionTo(targetIndex: number): void {
    const sessions = this.visibleSessions();
    if (sessions.length === 0) return;
    this.selectedIndex = Math.min(sessions.length - 1, Math.max(0, targetIndex));
    this.appendDebugEvent({
      event: "selection",
      selectedIndex: this.selectedIndex,
      id: sessions[this.selectedIndex]?.id,
    });
    this.tui.requestRender();
  }

  private currentFilter(): string {
    return filterFromEditorText(this.renameTarget ? this.textBeforeRename : this.getText());
  }

  private sessionTreeRows(): SessionTreeRow[] {
    const sessions = this.options.sessions;
    if (this.sessionTree?.sessions !== sessions) {
      this.sessionTree = { sessions, rows: buildSessionTreeRows(sessions) };
    }
    return this.sessionTree.rows;
  }

  private visibleSessions(): SessionInfo[] {
    const filter = this.currentFilter();
    if (filter === "") return this.sessionTreeRows().map((row) => row.session);
    return this.options.sessions.filter((session) => sessionMatchesFilter(session, filter));
  }

  private selectedSession(): SessionInfo | undefined {
    return this.visibleSessions()[this.selectedIndex];
  }

  private resetSelectionWhenFilterChanges(): void {
    const filter = this.currentFilter();
    if (filter === this.lastFilter) return;
    this.lastFilter = filter;
    this.selectedIndex = 0;
    this.matchPicked = false;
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
        const previousId = this.selectedSession()?.id;
        this.options.sessions = sessions;
        const index = this.visibleSessions().findIndex((session) => session.id === previousId);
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
    this.clearEditorText();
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
      .then((result) => {
        if (!result.cancelled) return;
        safeNotify(context, "New session canceled — your prompt is back in the editor", "info");
        try {
          context.ui.setEditorText(text);
        } catch {}
      })
      .catch((error) => safeNotify(context, `New session failed: ${describeError(error)}`));
  }

  override render(width: number): string[] {
    // pi-api: pi-tui stops the whole TUI when a rendered line is wider than the terminal.
    const clampToWidth = (line: string): string => truncateToWidth(line, width);
    const editorLines = super.render(width);
    const footerLine = clampToWidth(this.hubTheme.fg("dim", this.footerText()));
    const headerLines = this.renderHeaderLines();
    const listChromeLineCount = 2;
    const rowsLeftForSessions =
      this.tui.terminal.rows -
      ROWS_RESERVED_FOR_PI_FOOTER -
      headerLines.length -
      listChromeLineCount -
      editorLines.length -
      1;
    const hasRoomForPreview = rowsLeftForSessions >= MINIMUM_VISIBLE_SESSIONS + PREVIEW_LINE_COUNT;
    const previewLineCount = hasRoomForPreview && this.options.sessions.length > 0 ? PREVIEW_LINE_COUNT : 0;
    const maxVisible = Math.max(
      MINIMUM_VISIBLE_SESSIONS,
      Math.min(MAXIMUM_VISIBLE_SESSIONS, rowsLeftForSessions - previewLineCount),
    );
    this.lastMaxVisibleSessions = maxVisible;
    this.lastPreviewShown = previewLineCount > 0;
    const hubLines = [
      ...headerLines,
      ...this.renderSessionList(width, maxVisible),
      ...this.renderPreview(width, previewLineCount),
    ];
    this.recordState();
    return [...hubLines.map(clampToWidth), ...editorLines, footerLine];
  }

  private renderPreview(width: number, lineCount: number): string[] {
    if (lineCount === 0) return [];
    const selected = this.isSelectionShown() ? this.selectedSession() : undefined;
    const preview: SessionPreview = selected ? (this.previewCache.previewFor(selected) ?? {}) : {};
    const theme = this.hubTheme;
    const previewTextWidth = Math.max(1, width - 4);
    const lines = [
      preview.lastUserText &&
        theme.fg("muted", `  › ${sessionTextPreview(preview.lastUserText, previewTextWidth)}`),
      preview.lastAssistantText &&
        theme.fg("dim", `  ‹ ${sessionTextPreview(preview.lastAssistantText, previewTextWidth)}`),
    ];
    return lines.map((line) => line || "").slice(0, lineCount);
  }

  private isSelectionShown(): boolean {
    return this.currentFilter() === "" || this.matchPicked;
  }

  private keyNames(action: Parameters<KeybindingsManager["getKeys"]>[0]): string {
    return this.keybindingManager.getKeys(action).join("/");
  }

  private footerText(): string {
    if (this.deleteTarget) return DELETE_FOOTER_TEXT;
    if (this.renameTarget) return RENAME_FOOTER_TEXT;
    if (this.currentFilter() === "") {
      const hints = ["↑↓ select", "enter open", "type to filter or start a session"];
      const resumeKey = this.keyNames("tui.input.tab");
      const renameKey = this.keyNames("app.session.rename");
      const deleteKey = this.keyNames("app.session.delete");
      if (resumeKey) hints.push(`${resumeKey} all folders`);
      if (renameKey) hints.push(`${renameKey} rename`);
      if (deleteKey) hints.push(`${deleteKey} delete`);
      hints.push("/cmd", "!bash", "esc back");
      return hints.join(" · ");
    }
    if (this.matchPicked) return FILTER_PICKED_FOOTER_TEXT;
    return FILTER_FOOTER_TEXT;
  }

  private renderHeaderLines(): string[] {
    const theme = this.hubTheme;
    const title = `v${VERSION} · ${shortenHomePath(this.options.cwd)}`;
    const lines = [`${theme.fg("accent", theme.bold("pi hub"))} ${theme.fg("dim", title)}`];
    for (const notice of this.options.notices) {
      lines.push(theme.fg(notice.color, `  ${notice.text}`));
    }
    lines.push("");
    return lines;
  }

  private renderSessionList(width: number, maxVisible: number): string[] {
    const theme = this.hubTheme;
    const allSessionCount = this.options.sessions.length;
    if (allSessionCount === 0) return [theme.fg("muted", "no saved sessions for this directory yet")];
    const sessions = this.visibleSessions();
    const isFiltering = this.currentFilter() !== "";
    if (isFiltering && sessions.length === 0) {
      return [theme.fg("muted", "no match here — /resume searches all folders")];
    }
    const plural = allSessionCount === 1 ? "" : "s";
    const headerText = this.deleteTarget
      ? `delete "${sessionLabel(this.deleteTarget)}"? enter deletes it, esc keeps it`
      : this.renameTarget
        ? `new name for "${sessionLabel(this.renameTarget)}" — type it below`
        : isFiltering
          ? `${sessions.length} of ${allSessionCount} session${plural} match`
          : `${allSessionCount} session${plural} for this directory — most recent first, forks nested`;
    const lines = [theme.fg(this.deleteTarget ? "warning" : "muted", headerText)];
    const showSelection = this.isSelectionShown();
    const treePrefixes = new Map(
      isFiltering ? [] : this.sessionTreeRows().map((row) => [row.session.id, row.treePrefix]),
    );
    const start = Math.max(0, Math.min(this.selectedIndex - maxVisible + 1, sessions.length - maxVisible));
    const end = Math.min(sessions.length, start + maxVisible);
    for (let index = start; index < end; index++) {
      const session = sessions[index];
      if (!session) continue;
      const isSelected = showSelection && index === this.selectedIndex;
      const treePrefix = treePrefixes.get(session.id) ?? "";
      const ageColumn = sessionDescription(session);
      const labelWidth = width - 2 - visibleWidth(treePrefix) - visibleWidth(ageColumn) - 2;
      const label = sessionLabel(session, Math.max(1, labelWidth));
      const marker = isSelected ? "→" : " ";
      const leftWidth = 2 + visibleWidth(treePrefix) + visibleWidth(label);
      const spacing = " ".repeat(Math.max(1, width - leftWidth - visibleWidth(ageColumn)));
      const isDeleteTarget = session.id === this.deleteTarget?.id;
      const labelColor = isDeleteTarget ? "warning" : isSelected ? "accent" : "text";
      lines.push(
        `${theme.fg(labelColor, `${marker} `)}${theme.fg("dim", treePrefix)}${theme.fg(labelColor, label)}` +
          `${spacing}${theme.fg("dim", ageColumn)}`,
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
