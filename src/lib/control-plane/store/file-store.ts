import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Snapshot } from "./contract";
import { MemoryControlStore } from "./memory-store";

/** The memory store, saved to a file: development without a database. */

/**
 * Local-development store: the memory store, saved to one JSON file after
 * every write (atomically, through a rename). One process only — Vercel
 * deployments use Postgres.
 */
export class FileControlStore extends MemoryControlStore {
  readonly filePath: string;

  constructor(filePath: string) {
    super();
    this.filePath = filePath;
    if (existsSync(filePath)) this.restore(JSON.parse(readFileSync(filePath, "utf8")) as Partial<Snapshot>);
  }

  protected override changed(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ ...this.extensionCollections, ...this.snapshot() }));
    renameSync(temporary, this.filePath);
  }
}
