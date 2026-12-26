export type CouncilLogLevel = "debug" | "info" | "warn" | "error";

export type CouncilLogFields = Record<string, string | number | boolean | null | undefined>;

export interface CouncilLogger {
  log(level: CouncilLogLevel, event: string, fields?: CouncilLogFields): void;
}

/** Structured JSON logger writing one line per event to stdout/stderr. */
export class ConsoleCouncilLogger implements CouncilLogger {
  constructor(private readonly minimumLevel: CouncilLogLevel = "info") {}

  log(level: CouncilLogLevel, event: string, fields: CouncilLogFields = {}): void {
    const order: CouncilLogLevel[] = ["debug", "info", "warn", "error"];
    if (order.indexOf(level) < order.indexOf(this.minimumLevel)) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, component: "council", event, ...fields });
    if (level === "error" || level === "warn") console.error(line);
    else console.log(line);
  }
}

/** Test helper that keeps every logged event in memory. */
export class MemoryCouncilLogger implements CouncilLogger {
  readonly entries: Array<{ level: CouncilLogLevel; event: string; fields: CouncilLogFields }> = [];

  log(level: CouncilLogLevel, event: string, fields: CouncilLogFields = {}): void {
    this.entries.push({ level, event, fields });
  }
}
