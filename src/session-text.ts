import { homedir } from "node:os";
import type { SessionInfo } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";

const SESSION_LABEL_MAX_WIDTH = 42;

export function relativeTimeLabel(date: Date, now = Date.now()): string {
  const minutes = Math.floor((now - date.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function sessionAgeLabel(date: Date, now = Date.now()): string {
  const minutes = Math.floor((now - date.getTime()) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

export function pathComparisonKey(path: string, platform = process.platform): string {
  // platform: the same Windows path can differ in case and separator (C:\Users\name vs c:/users/name).
  return platform === "win32" ? path.toLowerCase().replaceAll("\\", "/") : path;
}

export function shortenHomePath(path: string, home = homedir(), platform = process.platform): string {
  const homeForComparison = pathComparisonKey(home, platform);
  const pathForComparison = pathComparisonKey(path, platform);
  if (pathForComparison === homeForComparison) return "~";
  const isInsideHome = pathForComparison.startsWith(`${homeForComparison}/`);
  return isInsideHome ? `~${path.slice(home.length)}` : path;
}

export function collapseToSingleLine(text: string, maxWidth: number): string {
  return truncateToWidth(text.replace(/\s+/g, " ").trim(), maxWidth);
}

export function stripTerminalControlText(text: string): string {
  return replaceControlCharacters(stripTerminalSequences(text));
}

export function sessionTextPreview(text: string, maxWidth = SESSION_LABEL_MAX_WIDTH): string {
  return collapseToSingleLine(stripTerminalControlText(text), maxWidth);
}

export function sessionLabel(session: SessionInfo, maxWidth = SESSION_LABEL_MAX_WIDTH): string {
  const name = session.name?.trim();
  if (name) return sessionTextPreview(name, maxWidth);
  const firstMessage = session.firstMessage.trim();
  if (firstMessage && firstMessage !== "(no messages)") return sessionTextPreview(firstMessage, maxWidth);
  return truncateToWidth(`#${session.id.slice(0, 8)}`, maxWidth);
}

export function filterFromEditorText(text: string): string {
  if (text.includes("\n")) return "";
  const trimmed = text.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return "";
  return trimmed.toLowerCase();
}

export function sessionMatchesFilter(session: SessionInfo, filter: string): boolean {
  const searchableTexts = [session.name ?? "", session.firstMessage];
  return session.id.startsWith(filter) || searchableTexts.some((text) => text.toLowerCase().includes(filter));
}

export function sessionDescription(session: SessionInfo, now = Date.now()): string {
  const plural = session.messageCount === 1 ? "" : "s";
  return `${session.messageCount} message${plural} · ${sessionAgeLabel(session.modified, now)}`;
}
