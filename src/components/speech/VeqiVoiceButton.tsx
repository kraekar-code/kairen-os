"use client";

import { useEffect } from "react";
import type { ChatMessage } from "@/components/control/assistant-chat";
import { useVoiceLaunch } from "@/components/control/assistant-provider";
import { VeqiVoicePanel, type VoiceCardConfirm } from "./VeqiVoicePanel";
import { useVeqiVoice, type VoiceSend } from "./useVeqiVoice";

/**
 * "Talk with Veqi": opens a spoken conversation over the open chat. While it
 * runs, the dock shows the call view (VeqiVoicePanel) and what is said lands
 * in the thread; the call view stays until the call ends.
 */

function WaveIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
    </svg>
  );
}

export function VeqiVoiceButton({
  messages,
  busy,
  onSend,
  confirm,
  slug,
}: {
  messages: readonly ChatMessage[];
  busy: boolean;
  onSend: VoiceSend;
  /** What confirms a create card in the call view, as in the thread; without it the call view shows no card. */
  confirm?: VoiceCardConfirm;
  slug?: string;
}) {
  const voice = useVeqiVoice({ messages, busy, onSend });
  const active = voice.state === "live" || voice.state === "connecting";
  // The floating avatar opens the dock on a call: start it once, as soon as this button shows.
  const launch = useVoiceLaunch();
  useEffect(() => {
    if (!launch.pending) return;
    launch.take();
    if (voice.state === "idle") void voice.start();
  }, [launch, voice]);
  const label = voice.state === "connecting" ? "Connexion à Veqi…" : voice.state === "live" ? "Show the call with Veqi" : "Parler avec Veqi";

  return (
    <span className="flex items-center gap-1">
      {voice.error ? (
        <span role="alert" className="max-w-40 text-[11px] text-danger-strong">
          {voice.error}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={active}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!active) void voice.start();
        }}
        className={
          active
            ? "inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white motion-safe:animate-pulse pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            : "inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        }
      >
        <WaveIcon className="h-4 w-4" />
      </button>
      {active ? (
        <VeqiVoicePanel
          controls={{ live: voice.state === "live", waiting: voice.waiting || busy, muted: voice.muted, levels: voice.levels, toggleMute: voice.toggleMute, stop: voice.stop }}
          cards={voice.cards}
          confirm={confirm}
          slug={slug}
        />
      ) : null}
    </span>
  );
}
