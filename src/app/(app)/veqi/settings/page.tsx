import type { Metadata } from "next";
import { Card, CardHeader, PageHeader } from "@/components/control/ui";
import { VeqiInstructionsEditor } from "@/components/control/veqi-instructions-editor";
import { VeqiPersonalityEditor } from "@/components/control/veqi-personality-editor";
import { VeqiSettings } from "@/components/control/veqi-settings";
import { VeqiModelEditor, type VeqiModelProvider } from "@/components/control/veqi-model-editor";
import { VeqiVoiceEditor } from "@/components/control/veqi-voice-editor";
import { AI_KEY_VARIABLES, AI_PROVIDER_LABELS } from "@/lib/control-plane/ai-connection";
import type { AiProvider } from "@/lib/control-plane/domain/ai";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { readLiveVoiceConfiguration } from "@/lib/speech/live-voice";
import { kairenIdentity } from "@/veqi/kairen/connector";
import { getVeqi } from "@/veqi/kairen/runtime";
import { saveVeqiModelAction, saveVeqiInstructionsAction, saveVeqiPersonalityAction, saveVeqiVoiceAction } from "../../actions";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "Veqi settings — Kairen" };
export const dynamic = "force-dynamic";

/** Veqi's settings (/veqi/settings), opened from Veqi Focus's menu: the only place its model, voice, personality and instructions are edited. */
export default async function VeqiPage() {
  const user = await currentUser();
  const veqi = getVeqi();
  const account = await veqi.accounts.resolve(kairenIdentity(user));
  const plane = getControlPlane();
  const [editor, profile, connections, memory, tokens] = await Promise.all([plane.service.teamEditor(user.id), veqi.accounts.profile(account.id), veqi.accounts.connections(account.id), veqi.memory.list(account.id), veqi.accounts.tokens(account.id)]);

  const { connection } = plane;
  const env = connection.env();
  const keyless = (provider: AiProvider) => !env[AI_KEY_VARIABLES[provider]]?.trim();
  const providers: VeqiModelProvider[] = plane.agents
    .liveAgents()
    .filter((agent) => agent.kind === "language_model" && agent.roles.includes("assistant"))
    .map((agent) => ({ id: agent.id, label: agent.label, models: agent.models.map(({ id, label }) => ({ id, label })), ...(agent.available ? {} : { missing: AI_PROVIDER_LABELS[agent.id === "openai" ? "openai" : "anthropic"] }) }));
  // What answers today: the seat, or what stands in for it (AgentRuntime).
  const answering = plane.agents.resolve({ team: editor.team, repository: undefined }, "assistant");
  const live = readLiveVoiceConfiguration(env);

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Veqi" title="Settings" description="Your AI companion across Kairen and your browser: one account, one memory, one personality." />
      <Card id="personality" labelledBy="veqi-personality-title">
        <CardHeader id="veqi-personality-title" title="Personality" description="How Veqi sounds in text and out loud, everywhere. It changes his style, never what he does" />
        <VeqiPersonalityEditor action={saveVeqiPersonalityAction} personality={profile.personality} basedOn={profile.updatedAt} />
      </Card>
      <Card id="model" labelledBy="veqi-model-title">
        <CardHeader id="veqi-model-title" title="Conversation model" description="What Veqi thinks with when you write or talk to him" />
        <VeqiModelEditor
          action={saveVeqiModelAction}
          providers={providers}
          revision={editor.revision}
          {...(answering.ok ? { current: { provider: answering.agent.id, model: answering.model } } : {})}
          {...(env.VEQI_MODEL?.trim() ? { pinned: env.VEQI_MODEL.trim() } : {})}
        />
      </Card>
      <Card id="voice" labelledBy="veqi-voice-title">
        <CardHeader id="veqi-voice-title" title="Voice" description="Who speaks for Veqi when you talk to him out loud" />
        <VeqiVoiceEditor action={saveVeqiVoiceAction} voice={profile.voice} basedOn={profile.updatedAt} defaults={{ model: live.model, voice: live.voice }} missing={(["openai", "elevenlabs"] as const).filter(keyless)} />
        {keyless("openai") ? <p className="border-t border-surface-border px-5 py-3 text-xs text-muted-foreground">Dictation, the microphone in every message box, also needs an OpenAI API key.</p> : null}
      </Card>
      <Card id="instructions" labelledBy="veqi-instructions-title">
        <CardHeader id="veqi-instructions-title" title="Instructions" description="What you want Veqi to do, or not, on every surface" />
        <VeqiInstructionsEditor action={saveVeqiInstructionsAction} instructions={profile.instructions} basedOn={profile.updatedAt} />
      </Card>
      <VeqiSettings
        connections={connections.flatMap((connection) => {
          const connector = veqi.connectors.get(connection.connector);
          return connector ? [{ connector: connector.id, name: connector.name, status: connection.status, grants: connection.grants }] : [];
        })}
        memory={memory.map((item) => ({ id: item.id, content: item.content, scope: item.scope, createdAt: item.createdAt }))}
        memoryEnabled={profile.memoryEnabled}
        tokens={tokens.map((token) => ({ id: token.id, label: token.label, createdAt: token.createdAt, expiresAt: token.expiresAt, ...(token.lastUsedAt ? { lastUsedAt: token.lastUsedAt } : {}), ...(token.revokedAt ? { revokedAt: token.revokedAt } : {}) }))}
      />
    </div>
  );
}
