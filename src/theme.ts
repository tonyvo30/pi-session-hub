import type { NoticeColor } from "./notices.ts";

export interface HubTheme {
  fg(color: NoticeColor | "text", text: string): string;
  bold(text: string): string;
}

const UNSTYLED_THEME: HubTheme = {
  fg: (_color, text) => text,
  bold: (text) => text,
};

// pi-api: pi shares its live theme only through this undocumented global; the old package
// name's key is kept for older pi versions.
const THEME_SYMBOL_KEYS = [
  Symbol.for("@earendil-works/pi-coding-agent:theme"),
  Symbol.for("@mariozechner/pi-coding-agent:theme"),
];
export const THEME_KEY_LAST_VERIFIED_PI_VERSION = "1.9.1";

export function findLiveTheme(): HubTheme | undefined {
  const globalScope = globalThis as Record<symbol, unknown>;
  for (const key of THEME_SYMBOL_KEYS) {
    const theme = globalScope[key] as HubTheme | undefined;
    if (theme && typeof theme.fg === "function" && typeof theme.bold === "function") return theme;
  }
  return undefined;
}

export function getLiveThemeOrUnstyled(): HubTheme {
  return findLiveTheme() ?? UNSTYLED_THEME;
}
