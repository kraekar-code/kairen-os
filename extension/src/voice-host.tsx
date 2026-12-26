// Veqi's voice inside the side panel: the app's own useVeqiVoice / VeqiVoicePanel,
// bundled into voice.js (scripts/build.mjs) and mounted by sidepanel.ts once
// the Kairen session is detected. The WebRTC offer goes to Kairen's
// /api/assistant/voice with the session cookie (credentials: "include", the
// extension's host_permissions allow it): there is no token anywhere. A voice
// or network error stays in the voice view; only a lost session, seen by the
// panel's own check, brings the sign-in screen back.
// Each question goes to Veqi on the project mapped to the tab's domain, with
// the tab's context (tab-context.ts). A mission Veqi drafts is created at once
// when the owner asked aloud to create one, else on their spoken go or the
// "Créer la mission" button; "ajoute une instruction à la mission N : …" goes
// straight to that mission's block, without Veqi and without a new mission.
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ChatMessage } from "@/components/control/assistant-chat";
import { VeqiVoicePanel } from "@/components/speech/VeqiVoicePanel";
import { useVeqiVoice } from "@/components/speech/useVeqiVoice";
import type { AssistantProposal } from "@/lib/control-plane/assistant";
import { ASSISTANT_MAX_MESSAGES, parseAssistantSse } from "@/lib/control-plane/assistant-wire";
import { LIVE_VOICE_ENDPOINT } from "@/lib/speech/live-voice";
import type { SendResult } from "./kairen.js";
import { hostOf, missionDraftOf, voiceIntent, withContext, type MissionDraft } from "./tab-context.js";
import type { MountVoice, VoiceTools } from "./voice-mount.js";

const ASSISTANT_PATH = "/api/assistant";

function origin(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * What Veqi says to a question the voice delegated, streamed from
 * /api/assistant (on the tab's project) with the session cookie; a mission Veqi
 * drafts comes through `onProposal`.
 */
async function askVeqi(
  baseUrl: string,
  project: string,
  thread: readonly ChatMessage[],
  question: string,
  onText: (text: string) => void,
  onProposal: (proposal: AssistantProposal) => void,
): Promise<void> {
  const messages = [...thread.filter((m) => m.content.trim()).map(({ role, content }) => ({ role, content })), { role: "user", content: question }].slice(-ASSISTANT_MAX_MESSAGES);
  const response = await fetch(`${origin(baseUrl)}${ASSISTANT_PATH}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ project, messages }),
  });
  if (!response.ok || !response.body) throw new Error(`Veqi answered with status ${response.status}.`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseAssistantSse(buffer);
    buffer = parsed.rest;
    for (const frame of parsed.frames) {
      if (frame.type === "text") onText(frame.text);
      else if (frame.type === "proposal") onProposal(frame.proposal);
      else if (frame.type === "failure") throw new Error(frame.message);
      else if (frame.type === "done") return;
    }
  }
}

let counter = 0;
const nextId = () => `ext-${++counter}`;

/** What Veqi says once Kairen has done it. */
function resultText(result: SendResult): string {
  if (result.kind === "mission") return `Mission #${result.number} créée.`;
  if (result.kind === "instruction") return `Instruction ajoutée à la mission #${result.number}.`;
  return result.message;
}

function failureText(what: string, error: unknown): string {
  return `${what} : ${error instanceof Error ? error.message : String(error)}`;
}

/** A mission Veqi drafted, waiting for the owner's go (said aloud, or the button). */
type PendingDraft = MissionDraft & { screenshot: boolean };

function VeqiVoice({ baseUrl, tools }: { baseUrl: string; tools: VoiceTools }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const thread = useRef(messages);
  useEffect(() => {
    thread.current = messages;
  });
  const busy = messages.at(-1)?.status === "streaming";
  const [draft, setDraftState] = useState<PendingDraft | undefined>();
  const draftRef = useRef(draft);
  const setDraft = useCallback((next: PendingDraft | undefined) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  /** Appends the owner's words and an answer; `answer` writes into it, and the voice speaks it once done. */
  const exchange = useCallback(
    (question: string, answer: (append: (text: string) => void) => Promise<void>) => {
      const answerId = nextId();
      const patch = (change: (m: ChatMessage) => ChatMessage) => setMessages((all) => all.map((m) => (m.id === answerId ? change(m) : m)));
      setMessages((all) => [
        ...all,
        { id: nextId(), role: "user", content: question, proposals: [], status: "done" },
        { id: answerId, role: "assistant", content: "", proposals: [], status: "streaming" },
      ]);
      answer((text) => patch((m) => ({ ...m, content: m.content + text }))).then(
        () => patch((m) => ({ ...m, status: "done" })),
        (error: unknown) => patch((m) => ({ ...m, status: "failed", error: error instanceof Error ? error.message : String(error) })),
      );
    },
    [],
  );

  const create = useCallback(
    async (pending: PendingDraft, append: (text: string) => void, screenshot = pending.screenshot) => {
      setDraft(undefined);
      try {
        append(resultText(await tools.createMission(pending, await tools.tabContext(), screenshot)));
      } catch (error) {
        append(failureText("Je n'ai pas pu créer la mission", error));
      }
    },
    [tools, setDraft],
  );

  const onSend = useCallback(
    (question: string) => {
      const previous = thread.current;
      exchange(question, async (append) => {
        const context = await tools.tabContext();
        const intent = voiceIntent(question, !!draftRef.current);
        if (intent.kind === "instruction") {
          if (!intent.instruction) return append(`Quelle instruction dois-je ajouter à la mission #${intent.number} ?`);
          try {
            append(resultText(await tools.addInstruction(intent.number, intent.instruction, context, intent.screenshot)));
          } catch (error) {
            append(failureText(`Je n'ai pas pu ajouter l'instruction à la mission #${intent.number}`, error));
          }
          return;
        }
        if (intent.kind === "confirm" && draftRef.current) return create(draftRef.current, append, draftRef.current.screenshot || intent.screenshot);
        if (!context.project) return append(`Aucun projet Kairen n'est associé à ${hostOf(context.url) || "cette page"} dans les options de l'extension.`);

        let proposed: MissionDraft | undefined;
        await askVeqi(baseUrl, context.project, previous, withContext(question, context), append, (proposal) => {
          proposed = missionDraftOf(proposal) ?? proposed;
        });
        if (!proposed) return;
        // Asked aloud to create a mission: created now. Otherwise the draft waits for the owner's go.
        if (intent.kind === "ask" && intent.create) return create({ ...proposed, screenshot: intent.screenshot }, (text) => append(`\n\n${text}`));
        setDraft({ ...proposed, screenshot: intent.screenshot });
        append("\n\nDites « oui, crée-la » pour créer cette mission.");
      });
    },
    [baseUrl, tools, exchange, create, setDraft],
  );

  // The button's outcome is shown, not spoken: the voice only speaks answers to what was said.
  const [notice, setNotice] = useState<string | undefined>();
  const onCreateClick = useCallback(() => {
    const pending = draftRef.current;
    if (!pending) return;
    setNotice("Création de la mission…");
    void create(pending, setNotice);
  }, [create]);

  const voice = useVeqiVoice({ messages, busy, onSend, endpoint: `${origin(baseUrl)}${LIVE_VOICE_ENDPOINT}`, credentials: "include" });
  const { state, start } = voice;
  const active = state === "live" || state === "connecting";
  // Veqi is ready to listen as soon as the panel shows the voice.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  return (
    <>
      <div className="flex h-12 items-center gap-2 px-4 text-sm font-semibold text-foreground">Veqi</div>
      {voice.error ? (
        <p role="alert" className="px-4 text-sm text-danger-strong">
          {voice.error}
        </p>
      ) : null}
      {draft ? (
        <section aria-labelledby="veqi-draft-title" className="mx-4 mb-3 flex flex-col gap-2 rounded-lg border border-surface-border bg-surface-elevated p-3">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Mission proposée</p>
          <p id="veqi-draft-title" className="text-sm font-semibold text-foreground">
            {draft.title}
          </p>
          <p className="line-clamp-4 whitespace-pre-line text-sm text-muted-foreground">{draft.request}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCreateClick}
              className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
            >
              Créer la mission
            </button>
            <button
              type="button"
              onClick={() => setDraft(undefined)}
              className="rounded-lg border border-surface-border px-3 py-1.5 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
            >
              Ignorer
            </button>
          </div>
        </section>
      ) : null}
      {notice ? (
        <p role="status" className="px-4 pb-3 text-sm text-foreground">
          {notice}
        </p>
      ) : null}
      {active ? (
        <VeqiVoicePanel
          controls={{ live: state === "live", waiting: voice.waiting || busy, muted: voice.muted, levels: voice.levels, toggleMute: voice.toggleMute, stop: voice.stop }}
        />
      ) : (
        <div className="flex justify-center p-4">
          <button
            type="button"
            onClick={() => void start()}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
          >
            Parler avec Veqi
          </button>
        </div>
      )}
    </>
  );
}

export const mountVoice: MountVoice = (target, { baseUrl, tools }) => {
  // VeqiVoicePanel portals into the element marked as the dock.
  target.setAttribute("data-assistant-dock", "");
  const root = createRoot(target);
  root.render(<VeqiVoice baseUrl={baseUrl} tools={tools} />);
  return () => {
    root.unmount();
    target.removeAttribute("data-assistant-dock");
  };
};
