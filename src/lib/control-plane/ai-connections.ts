import { AiConnection, type AiConnectionStore } from "./ai-connection";
import type { AiConnectionRecord } from "./domain/ai";

/**
 * Whose AI connection a call uses. With shared accounts there is one, the
 * deployment's. With separate ones (accounts.ts) each account has its own,
 * and the deployment's is empty and stays so: whoever asks without saying for
 * which account gets no key.
 */

export interface AccountAiConnectionStore {
  listAccountAiConnections(): Promise<{ ownerId: string; record: AiConnectionRecord }[]>;
  getAccountAiConnection(ownerId: string): Promise<AiConnectionRecord | undefined>;
  saveAccountAiConnection(ownerId: string, record: AiConnectionRecord): Promise<void>;
}

/** Another instance's change is seen within this long. */
const FRESH_MS = 10_000;

const NOBODY: AiConnectionStore = {
  getAiConnection: async () => undefined,
  saveAiConnection: async () => {
    throw new Error("Each account has its own AI connection here: the deployment has none");
  },
};

export class AiConnections {
  /** The deployment's: everyone's with shared accounts, nobody's with separate ones. */
  readonly shared: AiConnection;
  private readonly accounts = new Map<string, AiConnection>();
  private readonly listeners: Array<(ownerId: string | undefined) => void> = [];
  private readAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | undefined;

  constructor(
    private readonly store: AiConnectionStore & AccountAiConnectionStore,
    private readonly base: NodeJS.ProcessEnv,
    readonly separate: boolean,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.shared = new AiConnection(separate ? NOBODY : store, base, clock);
    this.shared.onChange(() => this.changed(undefined));
  }

  /** The connection that serves this account. */
  of(ownerId: string | undefined): AiConnection {
    if (!this.separate || !ownerId) return this.shared;
    let connection = this.accounts.get(ownerId);
    if (!connection) {
      connection = new AiConnection(
        { getAiConnection: () => this.store.getAccountAiConnection(ownerId), saveAiConnection: (record) => this.store.saveAccountAiConnection(ownerId, record) },
        this.base,
        this.clock,
        ownerId,
      );
      connection.onChange(() => this.changed(ownerId));
      this.accounts.set(ownerId, connection);
    }
    return connection;
  }

  /** Called with the account whose connection changed; undefined for the deployment's. */
  onChange(listener: (ownerId: string | undefined) => void): void {
    this.listeners.push(listener);
  }

  /** Reads what is stored again when it was last read more than a few seconds ago: every account's at once, since a pass may work for any of them. */
  async refresh(force = false): Promise<void> {
    if (!this.separate) return this.shared.refresh(force);
    if (!force && this.clock().getTime() - this.readAt < FRESH_MS) return;
    const saves = new Map([...this.accounts].map(([ownerId, connection]) => [ownerId, connection.saves]));
    this.reading ??= this.store
      .listAccountAiConnections()
      .then((all) => {
        this.readAt = this.clock().getTime();
        const stored = new Map(all.map(({ ownerId, record }) => [ownerId, record]));
        for (const ownerId of stored.keys()) this.of(ownerId);
        // An account whose record is gone loses its keys here too.
        for (const [ownerId, connection] of this.accounts) connection.load(stored.get(ownerId), saves.get(ownerId) ?? 0);
      })
      .finally(() => {
        this.reading = undefined;
      });
    await this.reading;
  }

  private changed(ownerId: string | undefined): void {
    for (const listener of this.listeners) listener(ownerId);
  }
}
