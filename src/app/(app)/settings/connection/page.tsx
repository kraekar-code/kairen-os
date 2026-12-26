import type { Metadata } from "next";
import { Suspense } from "react";
import { removeAiKeyAction, saveAiKeyAction, setAiModeAction } from "@/app/(app)/actions";
import { AiKeyRow, AiModeForm, PlanSteps, type AiKeyView } from "@/components/control/ai-connection";
import { ButtonLink, Card, CardHeader, PageHeader, WorkingDot } from "@/components/control/ui";
import { AI_KEY_VARIABLES, AI_PROVIDER_LABELS } from "@/lib/control-plane/ai-connection";
import type { AiProvider } from "@/lib/control-plane/domain/ai";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "AI connection — Kairen" };
export const dynamic = "force-dynamic";

const KEY_PAGES: Record<AiProvider, string> = {
  anthropic: "https://platform.claude.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  elevenlabs: "https://elevenlabs.io/app/settings/api-keys",
};

/** Whether the runner can answer on the plan, asked from GitHub while the rest of the page shows. */
async function PlanReadiness() {
  const { status, message, url } = await getControlPlane().plan.readiness();
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p role="status" className={status === "ready" ? "text-sm text-success-strong" : "text-sm text-warning-strong"}>
        {message}
      </p>
      <div className="flex shrink-0 gap-2">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="text-xs font-medium text-accent-strong hover:underline">
            Open on GitHub
          </a>
        ) : null}
        <ButtonLink href="/settings/connection?check=1" variant="secondary" size="sm">
          Check again
        </ButtonLink>
      </div>
    </div>
  );
}

/** Settings, AI connection: who pays for the missions, and Veqi's keys. */
export default async function AiConnectionPage() {
  await currentUser();
  const { connection } = getControlPlane();
  await connection.refresh(true);
  const { mode, canStore } = connection;

  const row = (provider: AiProvider, use: string) => {
    const hint = connection.hint(provider);
    const view: AiKeyView = { provider, label: AI_PROVIDER_LABELS[provider], use, variable: AI_KEY_VARIABLES[provider], source: connection.source(provider), url: KEY_PAGES[provider], ...(hint ? { hint } : {}) };
    return <AiKeyRow key={`${provider}-${view.source}-${hint ?? ""}`} view={view} canStore={canStore} save={saveAiKeyAction.bind(null, provider)} remove={removeAiKeyAction.bind(null, provider)} />;
  };
  const readiness = (
    <Suspense
      fallback={
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <WorkingDot /> Checking your runner repository…
        </p>
      }
    >
      <PlanReadiness />
    </Suspense>
  );

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Settings" title="AI connection" description="How Kairen reaches its models. It applies to everyone who signs in to this deployment." />
      <Card labelledBy="missions-connection">
        <CardHeader id="missions-connection" title="Missions" description={mode === "plan" ? "They run on your Claude plan" : "They run on API keys"} />
        <AiModeForm
          key={mode}
          action={setAiModeAction}
          mode={mode}
          keys={
            <div className="divide-y divide-surface-border">
              {row("anthropic", "Claude models, for the missions and for Veqi. One of these two keys is enough.")}
              {row("openai", "OpenAI models, for the missions and for Veqi. Also Veqi's voice and dictation.")}
            </div>
          }
          plan={<PlanSteps readiness={readiness} />}
        />
      </Card>
      <Card labelledBy="veqi-connection">
        <CardHeader
          id="veqi-connection"
          title="Veqi"
          description="Veqi answers live, so it always needs its own API key. One OpenAI key covers conversation, voice and dictation"
          action={
            <ButtonLink href="/veqi/settings#model" variant="secondary" size="sm">
              Choose model and voice
            </ButtonLink>
          }
        />
        <div className="divide-y divide-surface-border border-t border-surface-border">
          {mode === "plan" ? (
            <>
              <p className="px-5 py-3 text-xs text-muted-foreground">These keys only serve Veqi. They never pay for a mission while your missions run on your Claude plan.</p>
              {row("anthropic", "Conversation on Claude models.")}
              {row("openai", "Conversation on OpenAI models, voice and dictation.")}
            </>
          ) : (
            <p className="px-5 py-3 text-xs text-muted-foreground">Veqi uses the Anthropic and OpenAI keys above.</p>
          )}
          {row("elevenlabs", "Optional: an ElevenLabs voice for Veqi.")}
        </div>
      </Card>
    </div>
  );
}
