# Voice dictation

How speaking into any Kairen text field works, what is configurable, and what never leaves the server (#106, #109).

Dictation is an input method, not a separate mode: the microphone produces ordinary editable text in the field the user was already typing in, and everything downstream — validation, Enter-to-send, drafts — is unchanged.

Since #109 it is also **live**. Words reach the field while the sentence is still being spoken, and the user can correct what has already landed without waiting for the microphone to stop.

## The shape of it

```text
useDictation()               # the only code in Kairen that touches a microphone
   ├── liveTranscriber       #   streaming transport: worklet → socket → provider
   └── VoiceTextarea         # a controlled <textarea> with the microphone attached
          └── every free-form input (composer, request, clarification, correction)

POST /api/speech/realtime-sessions          → 200 {"token":"…","url":"wss://…","model":"…"}
POST /api/speech/transcriptions  (multipart) → 200 {"text":"…","language":"…"?}
   → {"error":{"code":"…","message":"…"}}
```

A new free-form input gets voice by using `VoiceTextarea` instead of a raw `<textarea>`. No screen records audio of its own, and no screen knows which provider transcribes it — or which of the two transports it got.

## One microphone, two transports

There is a single capability with a streaming path and a fallback, not two microphone implementations.

**Streaming (the normal path).** The browser asks Kairen for a credential good for one transcription session, opens a socket straight to the provider, and streams PCM from an `AudioWorklet`. Transcript deltas come back within a few hundred milliseconds and land in the field as they arrive.

**Recording (the fallback).** The browser records with `MediaRecorder` and posts the audio to `/api/speech/transcriptions` when the user stops — dictation exactly as #106 shipped it. This is what happens when the deployment has `KAIREN_SPEECH_LIVE` off, when the browser has no `AudioWorklet` or `WebSocket`, and when a live session cannot be opened for any other reason.

The field cannot tell them apart: both report the same transcript events, and the same reconciliation model places them. The user is always told which one they got, because it changes what they should expect — "Listening — your words appear as you speak" against "Live transcription could not connect — recording instead. Your words appear when you stop dictation." The fallback is never silent (mission #40); `src/lib/speech/dictation-transport.ts` keeps the reason it was taken.

The session is minted in the GA shape of `/v1/realtime/client_secrets` — audio format `audio/pcm` at 24 kHz — and the socket is opened with the `realtime` and `openai-insecure-api-key.<token>` subprotocols only. The beta names (`pcm16`, `openai-beta.realtime-v1`) are refused against a GA credential, and used to make every dictation fall back silently.

## Finalized text, live text, and the user's own edits

The hard part of live dictation is that the field becomes a shared document: the provider keeps revising its latest guess while the user corrects what came before. `src/lib/speech/live-transcript.ts` is the boundary, and it is a pure function of a string, a caret and an event — no DOM, no socket, no provider.

It owns one contiguous stretch of the value, and inside it **only the trailing pending slice is ever rewritten**:

```text
  Voici la note que j'avais tapée   Bonjour tout le monde.   et les mots qui arrivent    !!
  └── the user's, from before ──┘   └── finalized ───────┘   └── still unstable ────┘   └ the user's ┘
                                                              (marked in the field)
```

- **Finalized transcript** is ordinary editable text the moment the provider settles a segment. Nothing arriving later can reach it.
- **The pending slice** is the current hypothesis. It is marked in the field — a soft accent wash and a dotted underline — and replaced wholesale on each delta.
- **A user edit** moves the region rather than fighting it. An edit before it shifts it; an edit inside finalized text is absorbed; an edit that reaches into the live slice *claims* that segment — the user's version stands, the provider's final for it is discarded, and later fragments of the same segment are appended after what they wrote rather than replacing it.

That last rule is what makes "correct a word while still dictating" safe. It is also the rule most worth reading the tests for (`live-transcript.test.ts`).

Stopping never costs words: whatever hypothesis is on screen is settled in place. Cancelling with Escape does the same — it closes the microphone, it does not erase.

## Automatic language detection

Neither path sends a language. The transcription model detects what is being spoken, so a user dictates a French sentence, then an English one, then a French one again without touching a setting — and any other language the model supports works the same way. `language` exists in the batch contract as an override for a future "always transcribe as X" preference; nothing in the UI sets it, and the realtime session request deliberately has no place for it either.

## Configuration

```text
OPENAI_API_KEY=...                       # the key the OpenAI agents already use
KAIREN_SPEECH_LIVE=...                   # default: on. Off falls back to record-then-transcribe
KAIREN_SPEECH_REALTIME_MODEL=...         # default: gpt-4o-transcribe
KAIREN_SPEECH_REALTIME_URL=...           # default: wss://api.openai.com/v1/realtime?intent=transcription
KAIREN_SPEECH_CLIENT_SECRETS_URL=...     # default: https://api.openai.com/v1/realtime/client_secrets
KAIREN_SPEECH_MODEL=...                  # default: gpt-4o-transcribe  (the fallback transport)
KAIREN_SPEECH_MAX_AUDIO_BYTES=...        # default: 20971520 (20 MiB)
KAIREN_SPEECH_TIMEOUT_MS=...             # default: 60000
```

Only the key is required, and a deployment with OpenAI agents already has it. With no key, both routes answer `503 NOT_CONFIGURED`; the browser reads that on the session route as "record instead", and on the transcription route as "dictation is not configured on this deployment".

The models are variables, not constants, on purpose — and realtime transcription is the fastest-moving part of the provider's surface, which is why `src/lib/speech/realtime-events.ts` recognises server events by what they *end in* rather than by an exact name. A release that renames `conversation.item.input_audio_transcription.delta` to something ending the same way keeps working; one that changes the shape outright surfaces as unrecognised events rather than as wrong text in a field. Everything upstream of `RealtimeSessionService` and `TranscriptionService` is written against those interfaces, so a provider swap touches two files in `src/lib/speech/` and no input component.

A live dictation runs for at most **ten minutes** and a recorded one for **two** (`MAX_LIVE_MS`, `MAX_RECORDING_MS`); the recording ceiling keeps the upload small, the live one only stops a microphone somebody forgot about.

## Privacy and credentials

- **Audio never passes through Kairen on the live path.** The browser streams straight to the provider, so there is nothing for this deployment to buffer, store or log. On the fallback path the audio is held in memory for the duration of one request and nothing writes it anywhere.
- **The deployment's API key never leaves the server.** `/api/speech/realtime-sessions` reads it, exchanges it for a credential the provider mints for one transcription session, and returns only that. A browser never sees `OPENAI_API_KEY`, and the credential it does get cannot be reused elsewhere. Both routes answer `cache-control: no-store`.
- Both routes require an authenticated identity, like every other Kairen API route.
- Provider error text stays on the server: the browser gets a code from the shared vocabulary and renders its own message, so a model ID, an organisation or a key prefix in a provider message cannot leak.
- The capture device is stopped — every track of the `MediaStream`, the worklet, the audio context and the socket — when dictation ends, when the user cancels, when the ceiling is reached, when the session fails, and when the component unmounts (a closed panel, a navigation).

## States the user sees

| State | What is shown |
| --- | --- |
| idle | A microphone button in the corner of the field. |
| requesting permission | "Waiting for microphone access…", the button cancels. |
| connecting | "Connecting live transcription…", a spinner, cancel available. |
| listening (live) | "Listening — your words appear as you speak.", the button is a stop square, Escape cancels. |
| listening (recording fallback) | Why live transcription is not running, and that the words arrive on stop: "This browser cannot stream live transcription — …", "Live transcription is off on this deployment — …" or "Live transcription could not connect — recording instead. Your words appear when you stop dictation." |
| reconnecting | "Connection lost — reconnecting. Everything transcribed so far is kept.", the button pulses. |
| transcribing | "Finishing the last words…" live, "Transcribing…" recorded. |
| completed | "Dictation stopped — the text is yours to edit.", then back to idle. |
| permission denied | "Kairen needs microphone access to dictate…", the button can try again. |
| error | The reason (offline, connection lost, session expired, too long, nothing heard, not configured, rate limited…). |

All of it is derived from one pure state machine (`src/lib/speech/dictation-state.ts`), so every input reads identically, and the status line is announced with `role="status"` for screen readers. The microphone button never takes focus — the caret is where dictation lands, so lending it away even for the instant of a click would move where the next words go. A browser without `MediaRecorder` renders no microphone at all and keeps the field exactly as it was.

## Checking it by hand

```bash
# Not signed in: refused before any provider is contacted.
curl -i -X POST http://localhost:3000/api/speech/realtime-sessions   # 401 AUTHENTICATION_REQUIRED
curl -i -X POST http://localhost:3000/api/speech/transcriptions      # 401 AUTHENTICATION_REQUIRED

# Signed in, no key configured (or KAIREN_SPEECH_LIVE=0):            # 503 NOT_CONFIGURED
```

In the browser: open a mission request or the Assistant, click the microphone in the composer, allow the prompt, and start a long French sentence. The words should appear while you are still speaking. Without stopping, click back into a word you already dictated, fix it, and keep talking — the fix must survive, and the new speech must land after it rather than on top of it. Then stop, and check the text is plain, editable and sendable. Repeat in English without changing anything.

## Tests

`npm test` covers the shared capability and its failure states:

- **reconciliation** (`live-transcript.test.ts`): deltas appearing progressively, finalization, dictating into the middle of existing text, correcting finalized text mid-dictation, editing into the live slice and what the provider is then allowed to do about it, deleting live text, an edit spanning both, stopping with a hypothesis on screen, caret movement, and language switching;
- **provider events** (`realtime-events.test.ts`): deltas, finals, renamed events, failures, and the refusal to guess at anything unrecognised;
- **audio** (`pcm.test.ts`): float to PCM16 with clipping, little-endian framing, resampling, and base64 checked against the platform's own encoder;
- **sessions** (`realtime-session.test.ts`): the request shape, the absence of a language, credential extraction wherever the provider nests it, every provider status, and the guarantee that the deployment key is not in what comes back;
- **the state machine** (`dictation-state.test.ts`): connecting, reconnecting, permission denial, cancellation mid-flight and out-of-order events;
- and the batch path as before: recording-format selection, the OpenAI service, upload validation and the HTTP mapping including the guarantee that nothing internal reaches the browser.

The interim mark was also checked in Chromium against a production build: the layer carrying it wraps identically to the field it sits behind, so the mark stays on its words across line breaks.
