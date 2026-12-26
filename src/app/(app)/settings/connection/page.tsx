import type { Metadata } from "next";
import { Suspense } from "react";
import { disconnectGitHubAction, removeAiKeyAction, removeCompatibleAction, saveAiKeyAction, saveCompatibleAction, setAiModeAction } from "@/app/(app)/actions";
import { AiKeyRow, AiModeForm, CompatibleService, PlanSteps, type AiKeyView } from "@/components/control/ai-connection";
import { GitHubAccount } from "@/components/control/github-account";
import { ButtonLink, Card, CardHeader, PageHeader, WorkingDot } from "@/components/control/ui";
import { keyVariable, providerLabel, type KnownProvider } from "@/lib/ai-providers";
import { GITHUB_CONNECT_NOTICES, githubConnectNotice } from "@/lib/control-plane/github/connect";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "AI connection — Kairen" };
export const dynamic = "force-dynamic";
/** Testing a service's models takes up to 45 seconds. */
export const maxDuration = 120;

const KEY_PAGES: Record<KnownProvider, string> = {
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

/** Settings, AI connection: who pays for the missions, and Veqi's keys. With separate accounts, the person's own, and their GitHub account. */
export default async function AiConnectionPage({ searchParams }: { searchParams: Promise<{ github?: string | string[] }> }) {
  const user = await currentUser();
  const { connections, store, githubAccess, githubConnect } = getControlPlane();
  const { separate } = connections;
  await connections.refresh(true);
  const connection = connections.of(user.id);
  const [github, notice] = await Promise.all([githubAccess ? store.getGitHubIdentity(user.id) : undefined, searchParams.then((params) => githubConnectNotice(params.github))]);
  const { mode, canStore } = connection;

  const row = (provider: KnownProvider, use: string) => {
    const hint = connection.hint(provider);
    const view: AiKeyView = { provider, label: providerLabel(provider), use, variable: keyVariable(provider), source: connection.source(provider), url: KEY_PAGES[provider], ...(hint ? { hint } : {}) };
    return <AiKeyRow key={`${provider}-${view.source}-${hint ?? ""}`} view={view} canStore={canStore} save={saveAiKeyAction.bind(null, provider)} remove={removeAiKeyAction.bind(null, provider)} />;
  };
  const compatible = connection.compatible();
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

  const keys = (
    <div className="divide-y divide-surface-border">
      {row("anthropic", "Claude models, for the missions and for Veqi. One provider is enough.")}
      {row("openai", "OpenAI models, for the missions and for Veqi. Also Veqi's voice and dictation.")}
    </div>
  );

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {separate ? (
        <PageHeader eyebrow="Settings" title="Connections" description="Your GitHub account and your own AI keys. They serve your projects only." />
      ) : (
        <PageHeader eyebrow="Settings" title="AI connection" description="How Kairen reaches its models. It applies to everyone who signs in to this deployment." />
      )}
      {githubAccess ? (
        <Card labelledBy="github-connection">
          <CardHeader id="github-connection" title="GitHub" description="Kairen only opens the repositories you can write to yourself" />
          <GitHubAccount login={github?.login} configured={Boolean(githubConnect)} disconnect={disconnectGitHubAction} {...(notice ? { notice: { text: GITHUB_CONNECT_NOTICES[notice], ok: notice === "connected" } } : {})} />
        </Card>
      ) : null}
      <Card labelledBy="missions-connection">
        <CardHeader id="missions-connection" title="Missions" description={separate ? "They run on your own API key, billed to you by the provider" : mode === "plan" ? "They run on your Claude plan" : "They run on API keys"} />
        {separate ? <div className="border-t border-surface-border">{keys}</div> : <AiModeForm key={mode} action={setAiModeAction} mode={mode} keys={keys} plan={<PlanSteps readiness={readiness} />} />}
      </Card>
      <Card labelledBy="veqi-connection">
        <CardHeader
          id="veqi-connection"
          title="Veqi"
          description="Veqi answers live, so it always needs an API key. One OpenAI key covers conversation, voice and dictation"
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
      {separate ? null : (
      <Card labelledBy="compatible-connection">
        <CardHeader
          id="compatible-connection"
          title="Another service"
          description={`OpenRouter, Mistral, Groq, DeepSeek, Ollama… any service that speaks OpenAI's API. ${mode === "plan" ? "It only serves Veqi while your missions run on your Claude plan" : "Its models can take the same seats as Claude and OpenAI"}`}
        />
        <CompatibleService key={`${compatible.source}-${compatible.url ?? ""}-${compatible.models.join()}-${compatible.hint ?? ""}`} view={compatible} canStore={canStore} save={saveCompatibleAction} remove={removeCompatibleAction} />
        <p className="border-t border-surface-border px-5 py-3 text-xs text-muted-foreground">Voice, dictation and the Developer do not use it: they need OpenAI, ElevenLabs or Claude Code. Web search is not available on its models.</p>
      </Card>
      )}
    </div>
  );
}
