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

test("no rendered line is wider than the terminal", () => {
  for (const editor of [makeEditor(), makeEditor({ sessions: [] })]) {
    for (let width = 5; width <= 120; width++) {
      for (const line of editor.render(width)) {
        assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
      }
    }
  }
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
