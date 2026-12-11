import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function cancelNewSessions(pi: ExtensionAPI): void {
  pi.on("session_before_switch", (event) => (event.reason === "new" ? { cancel: true } : undefined));
}
