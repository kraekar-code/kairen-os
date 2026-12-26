/**
 * When a stopped dictation may close (#50).
 *
 * Stopping sends one last commit and waits for the provider's last word. With
 * several segments in flight, "a final arrived" is not that word: a straggling
 * final for an earlier segment can land after the stop while the segment the
 * user just finished speaking is still being transcribed. Closing on it would
 * drop the last sentence. The session may close only once the final for the
 * *last committed* item has arrived — or when the grace period runs out, so a
 * provider that never answers cannot hold the microphone open.
 *
 * A provider that never reports commits has no last committed item to wait
 * for; there, as before, any final is the last word.
 *
 * Nothing here touches a socket: the gate is fed the events and owns only the
 * promise `finish` waits on, so the ordering cases are ordinary unit tests.
 */
export class FinishGate {
  private lastCommitted: string | null = null;
  private readonly finals = new Set<string>();
  /** Stopping sent a commit whose `committed` event has not arrived yet. */
  private stopCommitPending = false;
  private release?: () => void;

  /** The provider closed `item` into a segment; it is now the one to wait for. */
  committed(item: string): void {
    this.lastCommitted = item;
    this.stopCommitPending = false;
    // Transcripts can race their own commit: the final may already be here.
    this.check();
  }

  /** The provider settled `item`. */
  final(item: string): void {
    this.finals.add(item);
    this.check();
  }

  /** The item whose final the gate is waiting for, if any has been committed. */
  get awaiting(): string | null {
    return this.lastCommitted;
  }

  /**
   * Resolves once the final of the last committed item arrives after this
   * call, or after `graceMs`, whichever comes first. A final already received
   * does not count: stopping sends a commit of its own, whose segment is the
   * one still to come. Until that commit is announced, no final for an item
   * committed earlier can satisfy the wait; if it never is (nothing was left
   * to commit), the grace period closes the session.
   */
  wait(graceMs: number): Promise<void> {
    this.finals.clear();
    // The item committed before the stop is not the one to wait for until the
    // stop's own commit is announced: a late final for it must not slip in first.
    this.stopCommitPending = this.lastCommitted !== null;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.open(), graceMs);
      this.release = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** Stop waiting now: the session is being torn down. */
  open(): void {
    const release = this.release;
    this.release = undefined;
    release?.();
  }

  private check(): void {
    if (!this.release || this.stopCommitPending) return;
    const ready = this.lastCommitted === null ? this.finals.size > 0 : this.finals.has(this.lastCommitted);
    if (ready) this.open();
  }
}
