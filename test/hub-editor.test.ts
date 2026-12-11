import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  KeybindingsManager,
  SessionInfo,
} from "@earendil-works/pi-coding-agent";
import { type EditorTheme, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { HubEditor, type HubEditorOptions } from "../src/hub-editor.ts";

const identity = (text: string): string => text;
const fakeTui = { requestRender() {}, terminal: { rows: 40, columns: 80 } } as unknown as TUI;
const editorTheme = {
  borderColor: identity,
  selectList: {
    selectedPrefix: identity,
    selectedText: identity,
    description: identity,
    scrollInfo: identity,
    noMatch: identity,
  },
} as unknown as EditorTheme;
const keybindings = { matches: () => false, getKeys: () => [] } as unknown as KeybindingsManager;

function makeEditor(overrides: Partial<HubEditorOptions> = {}): HubEditor {
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/session-${index}.jsonl`,
    name: `a fairly long session name number ${index} with more words`,
    firstMessage: "hi",
    messageCount: 120 + index,
    modified: new Date(),
  })) as SessionInfo[];
  return new HubEditor(fakeTui, editorTheme, keybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "C:/Users/someone/projects/a/very/long/path/to/a/project/folder",
    sessions,
    notices: [{ color: "warning", text: "a long notice text ".repeat(6) }],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
    ...overrides,
  });
}

test("no rendered line is wider than the terminal, preview included", async () => {
  const longPreviewText = "a long preview line with \x1b[31mescapes\x1b[0m and words ".repeat(8);
  const editorWithPreview = makeEditor({
    readSessionPreview: async () => ({
      lastUserText: longPreviewText,
      lastAssistantText: longPreviewText,
    }),
  });
  editorWithPreview.render(80);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(editorWithPreview.render(80).some((line) => line.startsWith("  › a long preview line")));
  for (const editor of [editorWithPreview, makeEditor({ sessions: [] })]) {
    for (let width = 5; width <= 120; width++) {
      for (const line of editor.render(width)) {
        assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
      }
    }
  }
});

test("notices take rows from the session list on a short terminal", () => {
  const shortTui = { requestRender() {}, terminal: { rows: 24, columns: 80 } } as unknown as TUI;
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/session-${index}.jsonl`,
    name: `session ${index}`,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  })) as SessionInfo[];
  const countSessionRows = (noticeCount: number): number => {
    const editor = new HubEditor(shortTui, editorTheme, keybindings, {
      context: {} as ExtensionCommandContext,
      pi: {} as ExtensionAPI,
      cwd: "/project",
      sessions,
      notices: Array.from({ length: noticeCount }, () => ({ color: "dim" as const, text: "notice" })),
      commandNames: new Set(),
      registeredCommandNames: new Set(),
    });
    return editor.render(80).filter((line) => /^[→ ] session \d+/.test(line)).length;
  };
  assert.equal(countSessionRows(1), 8);
  assert.equal(countSessionRows(5), 5);
  assert.equal(countSessionRows(10), 3);
});

test("typing filters the list, and a match is picked only with the arrow keys", () => {
  const keyActions: Record<string, string> = { "\x1b[B": "tui.select.down" };
  const arrowKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const sessions = ["alpha", "beta one", "beta two", "gamma"].map((name, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/session-${index}.jsonl`,
    name,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  })) as SessionInfo[];
  const editor = new HubEditor(fakeTui, editorTheme, arrowKeybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  const renderedText = (): string => editor.render(100).join("\n");

  for (const character of "beta") editor.handleInput(character);
  assert.match(renderedText(), /2 of 4 sessions match/);
  assert.doesNotMatch(renderedText(), /alpha/);
  assert.doesNotMatch(renderedText(), /→/);

  editor.handleInput("\x1b[B");
  assert.match(renderedText(), /→ beta one/);
  assert.match(renderedText(), /enter opens the picked session/);
  editor.handleInput("\x1b[B");
  assert.match(renderedText(), /→ beta two/);

  editor.handleInput("x");
  assert.match(renderedText(), /no match here — \/resume searches all folders/);
});

test("tab on an empty editor opens pi's session picker on all folders in place of the hub", () => {
  const keyActions: Record<string, string> = { "\t": "tui.input.tab" };
  const tabKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const editor = new HubEditor(fakeTui, editorTheme, tabKeybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions: [],
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  const keysReceivedByPicker: string[] = [];
  const picker = {
    render: () => [],
    invalidate() {},
    handleInput: (data: string) => keysReceivedByPicker.push(data),
  };
  let focusedComponent: unknown;
  const tui = fakeTui as unknown as { setFocus: (component: unknown) => void };
  tui.setFocus = (component) => {
    focusedComponent = component;
  };
  editor.actionHandlers.set("app.session.resume", () => tui.setFocus(picker));
  editor.handleInput("\t");
  assert.equal(focusedComponent, picker);
  assert.deepEqual(keysReceivedByPicker, ["\t"]);
  assert.equal(editor.isRestored(), false);
  tui.setFocus(undefined);
  assert.equal(focusedComponent, undefined);
});

test("ctrl+r renames the selected session; esc cancels and keeps the list as it was", () => {
  const keyActions: Record<string, string> = {
    "\x12": "app.session.rename",
    "\r": "tui.input.submit",
  };
  const renameKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const sessions = ["alpha", "beta"].map((name, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/${name}.jsonl`,
    name,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  })) as SessionInfo[];
  const savedNames: string[] = [];
  const editor = new HubEditor(fakeTui, editorTheme, renameKeybindings, {
    context: {
      hasUI: true,
      ui: { notify() {} },
      sessionManager: { getSessionFile: () => "/sessions/alpha.jsonl" },
    } as unknown as ExtensionCommandContext,
    pi: { setSessionName: (name: string) => savedNames.push(name) } as unknown as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  const renderedText = (): string => editor.render(100).join("\n");

  editor.handleInput("\x12");
  assert.match(renderedText(), /new name for "alpha"/);
  assert.equal(editor.getText(), "alpha");
  editor.onEscape?.();
  assert.equal(editor.getText(), "");
  assert.equal(editor.isRestored(), false);
  assert.deepEqual(savedNames, []);

  editor.handleInput("\x12");
  editor.setText("Renamed");
  editor.handleInput("\r");
  assert.deepEqual(savedNames, ["Renamed"]);
  assert.match(renderedText(), /→ Renamed/);
  assert.equal(editor.getText(), "");
});

test("up also picks the top match first", () => {
  const keyActions: Record<string, string> = { "\x1b[A": "tui.select.up" };
  const arrowKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const sessions = ["beta one", "beta two"].map((name, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/session-${index}.jsonl`,
    name,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  })) as SessionInfo[];
  const editor = new HubEditor(fakeTui, editorTheme, arrowKeybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  for (const character of "beta") editor.handleInput(character);
  editor.handleInput("\x1b[A");
  assert.match(editor.render(100).join("\n"), /→ beta one/);
});

test("page keys move a page, home and end jump to the ends, and the hub captures them from pi", () => {
  const keyActions: Record<string, string> = {
    "\x1b[6~": "tui.select.pageDown",
    "\x1b[5~": "tui.select.pageUp",
    "\x1b[H": "tui.editor.cursorLineStart",
    "\x1b[F": "tui.editor.cursorLineEnd",
    "\x12": "app.session.rename",
  };
  const pageKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/session-${index}.jsonl`,
    name: `session ${index}`,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  })) as SessionInfo[];
  const editor = new HubEditor(fakeTui, editorTheme, pageKeybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  const selectedRow = (): string | undefined =>
    editor
      .render(100)
      .find((line) => line.startsWith("→"))
      ?.match(/session \d+/)?.[0];

  assert.equal(editor.capturesViewportInput, true);
  editor.handleInput("\x1b[6~");
  assert.equal(selectedRow(), "session 8");
  editor.handleInput("\x1b[F");
  assert.equal(selectedRow(), "session 11");
  editor.handleInput("\x1b[5~");
  assert.equal(selectedRow(), "session 3");
  editor.handleInput("\x1b[H");
  assert.equal(selectedRow(), "session 0");

  editor.setText("/model");
  assert.equal(editor.capturesViewportInput, false);
  editor.setText("");
  editor.handleInput("\x12");
  assert.equal(editor.capturesViewportInput, false);
  assert.match(editor.render(100).join("\n"), /enter saves the name · esc cancels/);
});

test("rows nest forks while browsing, list matches flat while filtering, and end with count and age", () => {
  const now = Date.now();
  const sessions = [
    { name: "source notes", path: "/sessions/source.jsonl", minutesAgo: 30 },
    { name: "fork notes", path: "/sessions/fork.jsonl", minutesAgo: 5, parent: "/sessions/source.jsonl" },
  ].map((entry, index) => ({
    id: `session-${index}-0000000000`,
    path: entry.path,
    parentSessionPath: entry.parent,
    name: entry.name,
    firstMessage: "hi",
    messageCount: 3,
    modified: new Date(now - entry.minutesAgo * 60_000),
  })) as SessionInfo[];
  const editor = new HubEditor(fakeTui, editorTheme, keybindings, {
    context: {} as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  const rows = (): string[] => editor.render(60).filter((line) => /notes\s+3 messages · \w+$/.test(line));

  assert.deepEqual(
    rows().map((line) => line.replace(/\s+\d+ messages · \w+$/, "")),
    ["→ source notes", "  └─ fork notes"],
  );
  for (const line of rows()) {
    assert.equal(visibleWidth(line), 60);
    assert.match(line, /\s3 messages · (30m|5m)$/);
  }

  for (const character of "notes") editor.handleInput(character);
  assert.deepEqual(
    rows().map((line) => line.replace(/\s+\d+ messages · \w+$/, "")),
    ["  source notes", "  fork notes"],
  );
});

test("ctrl+d asks before deleting the selected session; other keys are ignored and esc keeps it", async () => {
  const keyActions: Record<string, string[]> = {
    "\x04": ["app.session.delete", "app.exit"],
    "\r": ["tui.input.submit", "tui.select.confirm"],
    "\x1b": ["tui.select.cancel", "app.interrupt"],
  };
  const deleteKeybindings = {
    matches: (data: string, action: string) => keyActions[data]?.includes(action) ?? false,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const sessions = ["alpha", "beta"].map((name, index) => ({
    id: `session-${index}-0000000000`,
    path: `/sessions/${name}.jsonl`,
    name,
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(Date.now() - index * 60_000),
  })) as SessionInfo[];
  const deletedPaths: string[] = [];
  const notices: string[] = [];
  const editor = new HubEditor(fakeTui, editorTheme, deleteKeybindings, {
    context: {
      hasUI: true,
      ui: { notify: (message: string) => notices.push(message) },
      sessionManager: { getSessionFile: () => "/sessions/open.jsonl" },
    } as unknown as ExtensionCommandContext,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions,
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
    deleteSessionFile: async (path) => {
      deletedPaths.push(path);
      return { deleted: true, method: "unlink" };
    },
  });
  let exitRequests = 0;
  editor.actionHandlers.set("app.exit", () => exitRequests++);
  const renderedText = (): string => editor.render(100).join("\n");

  editor.handleInput("\x04");
  assert.match(renderedText(), /delete "alpha"\? enter deletes it, esc keeps it/);
  assert.equal(editor.capturesViewportInput, false);
  editor.handleInput("x");
  assert.equal(editor.getText(), "");
  editor.handleInput("\x1b");
  assert.doesNotMatch(renderedText(), /delete "alpha"/);
  assert.equal(editor.isRestored(), false);
  assert.deepEqual(deletedPaths, []);

  editor.handleInput("\x04");
  editor.handleInput("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deletedPaths, ["/sessions/alpha.jsonl"]);
  assert.doesNotMatch(renderedText(), /alpha/);
  assert.match(renderedText(), /→ beta/);
  assert.match(notices.at(-1) ?? "", /"alpha" deleted permanently/);
  assert.equal(exitRequests, 0);
});

test("ctrl+d never quits pi from an empty hub, and the open session cannot be deleted", () => {
  const keyActions: Record<string, string[]> = { "\x04": ["app.session.delete", "app.exit"] };
  const deleteKeybindings = {
    matches: (data: string, action: string) => keyActions[data]?.includes(action) ?? false,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const notices: string[] = [];
  const context = {
    hasUI: true,
    ui: { notify: (message: string) => notices.push(message) },
    sessionManager: { getSessionFile: () => "/sessions/open.jsonl" },
  } as unknown as ExtensionCommandContext;
  const makeHub = (sessions: SessionInfo[]): HubEditor =>
    new HubEditor(fakeTui, editorTheme, deleteKeybindings, {
      context,
      pi: {} as ExtensionAPI,
      cwd: "/project",
      sessions,
      notices: [],
      commandNames: new Set(),
      registeredCommandNames: new Set(),
    });
  let exitRequests = 0;

  const emptyHub = makeHub([]);
  emptyHub.actionHandlers.set("app.exit", () => exitRequests++);
  emptyHub.handleInput("\x04");
  assert.equal(exitRequests, 0);

  const openSession = {
    id: "open-0000000000",
    path: "/sessions/open.jsonl",
    name: "open one",
    firstMessage: "hi",
    messageCount: 1,
    modified: new Date(),
  } as SessionInfo;
  const hubWithOpenSession = makeHub([openSession]);
  hubWithOpenSession.handleInput("\x04");
  assert.doesNotMatch(hubWithOpenSession.render(100).join("\n"), /delete "open one"/);
  assert.match(notices.at(-1) ?? "", /open session cannot be deleted/);
});

test("a prompt comes back to the editor when its new session is canceled", async () => {
  const keyActions: Record<string, string> = { "\r": "tui.input.submit" };
  const submitKeybindings = {
    matches: (data: string, action: string) => keyActions[data] === action,
    getKeys: () => [],
  } as unknown as KeybindingsManager;
  const editorTexts: string[] = [];
  const notices: string[] = [];
  const context = {
    hasUI: true,
    ui: {
      notify: (message: string) => notices.push(message),
      setEditorComponent() {},
      setEditorText: (text: string) => editorTexts.push(text),
    },
    sessionManager: { getEntries: () => [{ type: "message" }], getSessionFile: () => "/sessions/open.jsonl" },
    newSession: async () => ({ cancelled: true }),
  } as unknown as ExtensionCommandContext;
  const editor = new HubEditor(fakeTui, editorTheme, submitKeybindings, {
    context,
    pi: {} as ExtensionAPI,
    cwd: "/project",
    sessions: [],
    notices: [],
    commandNames: new Set(),
    registeredCommandNames: new Set(),
  });
  editor.setText("a new topic");
  editor.handleInput("\r");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(editorTexts, ["", "a new topic"]);
  assert.match(notices.at(-1) ?? "", /New session canceled — your prompt is back in the editor/);
});

test("a failed restore can be retried with esc", () => {
  let attempts = 0;
  const context = {
    ui: {
      setEditorComponent: () => {
        attempts++;
        if (attempts === 1) throw new Error("interactive mode busy");
      },
    },
  } as unknown as ExtensionCommandContext;
  const editor = makeEditor({ context });
  editor.onEscape?.();
  assert.equal(editor.isRestored(), false);
  editor.onEscape?.();
  assert.equal(editor.isRestored(), true);
  editor.onEscape?.();
  assert.equal(attempts, 2);
});
