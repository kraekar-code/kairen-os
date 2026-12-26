import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { noteOwner } from "@/lib/control-plane/action-journal";
import { confirmProposal, parseProposalForm } from "@/lib/control-plane/assistant-proposal";
import { COMMUNICATION_CHANNELS, NOTIFICATION_PRIORITIES, TELEGRAM_NOTIFICATION_TYPES } from "@/lib/control-plane/domain/types";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { parseTeamRevision } from "@/lib/control-plane/service";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { VeqiConflictError, VeqiValidationError } from "@/veqi/core/types";
import { kairenIdentity } from "@/veqi/kairen/connector";
import { getVeqi } from "@/veqi/kairen/runtime";
import { failure, ownerId, text } from "../action-helpers";
import { advanceLater, answerLater } from "./shared";

/** Veqi's settings and how it reaches the owner. */

/** The signed-in user's Veqi account, created and filled from Kairen on first sight. */
async function veqiAccount() {
  let identity;
  try {
    identity = await requireAuthenticatedIdentity();
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) redirect("/login");
    throw error;
  }
  noteOwner(identity.id);
  const veqi = getVeqi();
  return { veqi, account: await veqi.accounts.resolve(kairenIdentity(identity)) };
}

/** What a Veqi profile save returns: its validation and conflict errors are the owner's to read. */
function veqiFailure(error: unknown): ActionState {
  if (error instanceof VeqiValidationError) return { error: error.message, ...(error.field ? { field: error.field } : {}) };
  if (error instanceof VeqiConflictError) return { error: VEQI_PROFILE_CONFLICT, conflict: true };
  return failure(error);
}

const VEQI_PROFILE_CONFLICT = "Veqi's profile was changed since this was read, so nothing was saved: reload and try again";

/**
 * Accept on the card of Veqi's `veqi_propose_instructions`: saves the
 * proposed text as Veqi's instructions, unless the profile was saved since
 * the proposal (`basedOn`). They apply from Veqi's next message, everywhere.
 */
export async function acceptVeqiInstructionsAction(instructions: string, basedOn: string): Promise<ActionState> {
  try {
    const { veqi, account } = await veqiAccount();
    await veqi.accounts.updateProfile(account.id, { instructions }, { basedOn });
  } catch (error) {
    if (error instanceof VeqiConflictError) return { error: "Veqi's instructions were changed since this proposal, so nothing was saved: ask Veqi to propose the change again", conflict: true };
    return veqiFailure(error);
  }
  refresh();
  return { ok: true, message: "Instructions saved: they apply from Veqi's next message" };
}

/** Veqi's personality, from /veqi: validated by Veqi, saved on its profile unless it changed since the page was read. */
export async function saveVeqiPersonalityAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  try {
    const slider = (name: string) => (/^\d{1,3}$/.test(text(form, name)) ? Number(text(form, name)) : Number.NaN);
    const customInstructions = text(form, "customInstructions");
    const personality = {
      preset: text(form, "preset"),
      sliders: { warmth: slider("warmth"), humor: slider("humor"), criticalThinking: slider("criticalThinking"), creativity: slider("creativity"), energy: slider("energy") },
      ...(customInstructions ? { customInstructions } : {}),
    };
    const { veqi, account } = await veqiAccount();
    await veqi.accounts.updateProfile(account.id, { personality }, { basedOn: text(form, "basedOn") });
  } catch (error) {
    return veqiFailure(error);
  }
  refresh();
  return { ok: true, message: "Personality saved: it applies to Veqi's next messages and next voice session" };
}

/** Who speaks for Veqi out loud, from /veqi/settings: OpenAI, or ElevenLabs with a voice ID. */
export async function saveVeqiVoiceAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  try {
    const elevenLabsVoiceId = text(form, "elevenLabsVoiceId");
    const { veqi, account } = await veqiAccount();
    const voice = { provider: text(form, "provider"), openAiModel: text(form, "openAiModel"), openAiVoice: text(form, "openAiVoice"), ...(elevenLabsVoiceId ? { elevenLabsVoiceId } : {}) };
    await veqi.accounts.updateProfile(account.id, { voice }, { basedOn: text(form, "basedOn") });
  } catch (error) {
    return veqiFailure(error);
  }
  refresh();
  return { ok: true, message: "Voice saved: it applies from the next voice conversation" };
}

/** The model Veqi's conversations run on, from /veqi/settings: `choice` is "<agent>:<model>". */
export async function saveVeqiModelAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  const [agentId, ...model] = text(form, "choice").split(":");
  try {
    const revision = parseTeamRevision(form.get("revision"));
    if (revision === undefined) return { error: "Reload the page and try again" };
    await getControlPlane().service.updateVeqiModel(owner, agentId, model.join(":"), revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Model saved: it applies from Veqi's next message" };
}

/** Veqi's instructions, from /veqi: empty clears them. */
export async function saveVeqiInstructionsAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { veqi, account } = await veqiAccount();
    await veqi.accounts.updateProfile(account.id, { instructions: text(form, "instructions") }, { basedOn: text(form, "basedOn") });
  } catch (error) {
    return veqiFailure(error);
  }
  refresh();
  return { ok: true, message: "Instructions saved: they apply from Veqi's next message" };
}

/**
 * Veqi's Communication settings, from /agents/assistant/communication: the
 * number, with `intent=connect` the number alone. Behind `ren-multi-channel`;
 * saved on the assistant seat at the team revision the form was read at.
 */
export async function updateCommunicationAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  if (!veqiMultiChannelEnabled()) return { error: "Communication settings are not available yet" };
  try {
    const revision = parseTeamRevision(form.get("revision"));
    const connectOnly = text(form, "intent") === "connect";
    const { service } = getControlPlane();
    const routes = {} as Record<string, string>;
    for (const priority of NOTIFICATION_PRIORITIES) routes[priority] = text(form, `priority:${priority}`);
    await service.updateCommunication(
      owner,
      {
        number: text(form, "number"),
        channels: Object.fromEntries(COMMUNICATION_CHANNELS.map((channel) => [channel, form.get(`channel:${channel}`) === "on"])),
        priorityChannels: routes,
        workingHours: { start: text(form, "start"), end: text(form, "end"), timezone: text(form, "timezone") },
        doNotDisturb: form.get("doNotDisturb") === "on",
        proactiveCalls: form.get("proactiveCalls") === "on",
        telegramNotifications: Object.fromEntries(TELEGRAM_NOTIFICATION_TYPES.map((type) => [type, form.get(`telegram:${type}`) === "on"])),
      },
      revision,
      connectOnly,
    );
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: text(form, "intent") === "connect" ? "Number saved" : "Saved" };
}

/**
 * Confirms an Assistant proposal card: the click is what creates the
 * exploration or the mission. Only the card's editable fields are read, and
 * they are validated again; the project's ownership is re-checked by the
 * service. The chat stays on screen, so the result points to what was created.
 */
export async function confirmAssistantProposalAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { service } = getControlPlane();
    const confirmed = await confirmProposal(service, owner, slug, parseProposalForm(form));
    if (confirmed.kind === "exploration") {
      const { number } = confirmed.exploration;
      answerLater(owner, slug, number);
      refresh();
      return { ok: true, message: `Exploration #${number} opened — the Explorer is answering.`, href: `/projects/${slug}/explore/${number}` };
    }
    const { result } = confirmed;
    advanceLater((await service.project(owner, slug)).id);
    refresh();
    if (result.kind === "release") return { ok: true, message: result.message, href: `/projects/${slug}/releases` };
    return { ok: true, message: `Mission #${result.mission.number} created — the Product Owner is refining it.`, href: `/projects/${slug}/missions/${result.mission.number}` };
  } catch (error) {
    return failure(error);
  }
}
