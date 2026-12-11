import { type FauxResponseFactory, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const FAKE_PROVIDER_NAME = "fake-provider";
export const FAKE_MODEL_ID = "fake-model";
export const FAKE_MODEL_REFERENCE = `${FAKE_PROVIDER_NAME}/${FAKE_MODEL_ID}`;
export const FAKE_REPLY_PREFIX = "Fake reply to: ";
export const SLOW_PROMPT_PREFIX = "[slow] ";
const SLOW_REPLY_LONGEST_WAIT_MS = 60_000;
const QUEUED_REPLY_COUNT = 10_000;

interface MessageLike {
  role?: unknown;
  content?: unknown;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: { type?: unknown; text?: unknown }) =>
      block?.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("");
}

export function lastUserText(messages: readonly MessageLike[]): string {
  const lastUserMessage = messages.findLast((message) => message.role === "user");
  return lastUserMessage ? textOfContent(lastUserMessage.content).trim() : "";
}

export default function registerFakeModel(pi: ExtensionAPI): void {
  const handle = fauxProvider({
    provider: FAKE_PROVIDER_NAME,
    models: [{ id: FAKE_MODEL_ID, name: "Fake model for end-to-end tests" }],
  });
  const replyToLastUserMessage: FauxResponseFactory = async (context, options) => {
    const prompt = lastUserText(context.messages as MessageLike[]);
    if (prompt.startsWith(SLOW_PROMPT_PREFIX.trim())) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SLOW_REPLY_LONGEST_WAIT_MS);
        options?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return fauxAssistantMessage(`${FAKE_REPLY_PREFIX}${prompt}`);
  };
  // pi-api: the faux provider takes a queued reply before it runs it, so a request that fails early
  // uses one up; a long queue keeps later prompts answered.
  handle.setResponses(Array.from({ length: QUEUED_REPLY_COUNT }, () => replyToLastUserMessage));
  pi.registerProvider(handle.provider);
}
