import { open } from "node:fs/promises";

const SESSION_TAIL_BYTE_COUNT = 256 * 1024;

export interface SessionPreview {
  lastUserText?: string;
  lastAssistantText?: string;
}

interface MessageLike {
  role?: unknown;
  content?: unknown;
}

function extractMessageText(message: MessageLike): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join(" ");
}

function parseMessageLine(line: string): { role: string; text: string } | undefined {
  try {
    const entry = JSON.parse(line) as { type?: unknown; message?: MessageLike };
    if (entry.type !== "message" || !entry.message) return undefined;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") return undefined;
    const text = extractMessageText(entry.message).trim();
    return text ? { role, text } : undefined;
  } catch {
    return undefined;
  }
}

// pi-api: session files are JSON lines; message entries are { type: "message", message: { role,
// content } }, with content a string or text blocks, as in pi's own session listing.
export function findLastExchange(lines: string[]): SessionPreview {
  const preview: SessionPreview = {};
  for (let index = lines.length - 1; index >= 0; index--) {
    const message = parseMessageLine(lines[index] ?? "");
    if (!message) continue;
    if (message.role === "user") {
      preview.lastUserText = message.text;
      return preview;
    }
    preview.lastAssistantText ??= message.text;
  }
  return preview;
}

export type SessionPreviewReader = (path: string) => Promise<SessionPreview>;

export class SessionPreviewCache {
  private previews = new Map<string, SessionPreview>();
  private pendingKey: string | undefined;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private readonly readPreview: SessionPreviewReader;
  private readonly onPreviewLoaded: () => void;
  private readonly loadDelayMs: number;

  constructor(readPreview: SessionPreviewReader, onPreviewLoaded: () => void, loadDelayMs: number) {
    this.readPreview = readPreview;
    this.onPreviewLoaded = onPreviewLoaded;
    this.loadDelayMs = loadDelayMs;
  }

  previewFor(session: { path: string; modified: Date }): SessionPreview | undefined {
    const key = `${session.path}\n${session.modified.getTime()}`;
    const cached = this.previews.get(key);
    if (cached || this.disposed || key === this.pendingKey) return cached;
    clearTimeout(this.pendingTimer);
    this.pendingKey = key;
    this.pendingTimer = setTimeout(() => void this.load(key, session.path), this.loadDelayMs);
    return undefined;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.pendingTimer);
  }

  private async load(key: string, path: string): Promise<void> {
    const preview = await this.readPreview(path).catch((): SessionPreview => ({}));
    this.previews.set(key, preview);
    if (this.pendingKey === key) this.pendingKey = undefined;
    if (!this.disposed) this.onPreviewLoaded();
  }
}

export async function readSessionPreview(path: string): Promise<SessionPreview> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - SESSION_TAIL_BYTE_COUNT);
    const buffer = Buffer.alloc(size - start);
    await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    return findLastExchange(start > 0 ? lines.slice(1) : lines);
  } finally {
    await file.close();
  }
}
