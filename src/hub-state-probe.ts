import { writeFileSync } from "node:fs";

export const HUB_STATE_FILE_VARIABLE = "PI_HUB_STATE";

export type HubMode = "browse" | "filter" | "rename" | "delete";

export interface HubStateSnapshot {
  restored: boolean;
  mode: HubMode;
  editorText: string;
  filter: string;
  matchPicked: boolean;
  selectedSessionId: string | null;
  matchingSessionIds: string[];
  sessionCount: number;
  sessionRowLimit: number;
  previewShown: boolean;
}

export class HubStateProbe {
  private readonly stateFile: string | undefined;
  private lastWrittenJson = "";

  constructor(stateFile: string | undefined = process.env[HUB_STATE_FILE_VARIABLE]) {
    this.stateFile = stateFile || undefined;
  }

  isEnabled(): boolean {
    return this.stateFile !== undefined;
  }

  record(snapshot: HubStateSnapshot): void {
    if (!this.stateFile) return;
    const json = JSON.stringify(snapshot);
    if (json === this.lastWrittenJson) return;
    try {
      writeFileSync(this.stateFile, `${json}\n`);
      this.lastWrittenJson = json;
    } catch {}
  }
}
