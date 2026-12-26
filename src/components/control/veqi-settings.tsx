"use client";

import { useState } from "react";
import { buttonClass, Card, CardHeader, cx, EmptyState } from "./ui";
import { errorMessage } from "@/lib/error-message";

/**
 * Veqi's settings (/veqi): what Veqi may do in each connected application,
 * what it remembers, and the devices signed in to it. Every change goes
 * through Veqi's own API (`/api/veqi/v1`), as any other surface would.
 */

export interface VeqiSettingsConnection {
  connector: string;
  name: string;
  status: "active" | "revoked";
  grants: Record<"read" | "propose" | "write" | "execute", boolean>;
}

export interface VeqiSettingsMemory {
  id: string;
  content: string;
  scope: { kind: "personal" } | { kind: "app"; connector: string; workspace: string };
  createdAt: string;
}

export interface VeqiSettingsToken {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

const LEVELS: ReadonlyArray<{ level: keyof VeqiSettingsConnection["grants"]; label: string; hint: string }> = [
  { level: "read", label: "Read", hint: "Projects, missions, decisions and code" },
  { level: "propose", label: "Suggest", hint: "Cards you click to act; nothing changes before" },
  { level: "write", label: "Create and change", hint: "Missions, explorations, answers, instructions, drawings" },
  { level: "execute", label: "Run actions", hint: "Merges, releases, budget raises" },
];

const API = "/api/veqi/v1";
const TOGGLE = "h-4 w-4 accent-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft";

async function send<T>(path: string, method: string, body?: unknown): Promise<T | undefined> {
  const response = await fetch(`${API}/${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  if (response.status === 204) return undefined;
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(payload?.error ?? `Veqi answered ${response.status}`);
  return payload ?? undefined;
}

function scopeLabel(scope: VeqiSettingsMemory["scope"]): string {
  return scope.kind === "personal" ? "Everywhere" : `${scope.connector === "kairen" ? "Kairen" : scope.connector} · ${scope.workspace}`;
}

export function VeqiSettings(props: { connections: VeqiSettingsConnection[]; memory: VeqiSettingsMemory[]; memoryEnabled: boolean; tokens: VeqiSettingsToken[] }) {
  const [connections, setConnections] = useState(props.connections);
  const [memory, setMemory] = useState(props.memory);
  const [memoryEnabled, setMemoryEnabled] = useState(props.memoryEnabled);
  const [tokens, setTokens] = useState(props.tokens);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const updateConnection = (connector: string, patch: Partial<Pick<VeqiSettingsConnection, "grants" | "status">>) =>
    run(async () => {
      const result = await send<{ connection: VeqiSettingsConnection }>(`connections/${encodeURIComponent(connector)}`, "PATCH", patch);
      if (result) setConnections((all) => all.map((item) => (item.connector === connector ? { ...item, ...result.connection, name: item.name } : item)));
    });

  return (
    <div className="space-y-5">
      {error ? (
        <p role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-4 py-2 text-sm text-danger-strong">
          {error}
        </p>
      ) : null}

      <Card labelledBy="veqi-connections">
        <CardHeader id="veqi-connections" title="Connected applications" description="Veqi acts in an application as you, within its own permissions, and only at the levels you allow here." />
        {connections.length === 0 ? (
          <EmptyState title="No application is connected">Applications connect when you first talk to Veqi from them.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border">
            {connections.map((connection) => (
              <li key={connection.connector} className="space-y-3 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-foreground">
                    {connection.name}{" "}
                    <span className={cx("ml-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", connection.status === "active" ? "bg-success-soft text-success-strong" : "bg-surface-alt text-muted-foreground")}>
                      {connection.status === "active" ? "Connected" : "Disconnected"}
                    </span>
                  </p>
                  <button type="button" disabled={busy} className={buttonClass(connection.status === "active" ? "danger" : "secondary", "sm")} onClick={() => updateConnection(connection.connector, { status: connection.status === "active" ? "revoked" : "active" })}>
                    {connection.status === "active" ? "Disconnect" : "Reconnect"}
                  </button>
                </div>
                <fieldset disabled={busy || connection.status !== "active"} className="grid gap-2 sm:grid-cols-2">
                  <legend className="sr-only">What Veqi may do in {connection.name}</legend>
                  {LEVELS.map(({ level, label, hint }) => (
                    <label key={level} className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className={cx(TOGGLE, "mt-0.5")} checked={connection.grants[level]} onChange={(event) => updateConnection(connection.connector, { grants: { ...connection.grants, [level]: event.target.checked } })} />
                      <span>
                        <span className="font-medium text-foreground">{label}</span>
                        <span className="block text-xs text-muted-foreground">{hint}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card labelledBy="veqi-memory">
        <CardHeader
          id="veqi-memory"
          title="What Veqi remembers"
          count={memory.length}
          description="Personal memories follow you everywhere; a project's stay in that project. Delete anything, or turn memory off."
          action={
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={TOGGLE}
                checked={memoryEnabled}
                disabled={busy}
                onChange={(event) =>
                  run(async () => {
                    const result = await send<{ profile: { memoryEnabled: boolean } }>("me/profile", "PATCH", { memoryEnabled: event.target.checked });
                    if (result) setMemoryEnabled(result.profile.memoryEnabled);
                  })
                }
              />
              Memory on
            </label>
          }
        />
        {memory.length === 0 ? (
          <EmptyState title="Veqi remembers nothing yet">Ask Veqi to remember something in a conversation, or add it below.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border">
            {memory.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="break-words text-sm text-foreground">{item.content}</p>
                  <p className="text-xs text-muted-foreground">{scopeLabel(item.scope)}</p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Forget: ${item.content}`}
                  className={buttonClass("ghost", "sm")}
                  onClick={() =>
                    run(async () => {
                      await send(`memory/${encodeURIComponent(item.id)}`, "DELETE");
                      setMemory((all) => all.filter((candidate) => candidate.id !== item.id));
                    })
                  }
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-col gap-2 border-t border-surface-border px-5 py-4 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            const content = draft.trim();
            if (!content) return;
            void run(async () => {
              const result = await send<{ memory: VeqiSettingsMemory }>("memory", "POST", { content, scope: "personal" });
              if (result) setMemory((all) => (all.some((item) => item.id === result.memory.id) ? all : [...all, result.memory]));
              setDraft("");
            });
          }}
        >
          <label htmlFor="veqi-memory-new" className="sr-only">
            Something Veqi should remember
          </label>
          <input id="veqi-memory-new" className={FIELD} maxLength={500} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="I prefer short answers in French" disabled={busy || !memoryEnabled} />
          <button type="submit" className={buttonClass("primary")} disabled={busy || !memoryEnabled || !draft.trim()}>
            Remember
          </button>
        </form>
      </Card>

      <Card labelledBy="veqi-devices">
        <CardHeader id="veqi-devices" title="Signed-in devices" description="The browser extension and other devices signed in to your Veqi account." />
        {tokens.length === 0 ? (
          <EmptyState title="No device is signed in">Connect the browser extension from its side panel to use Veqi on any website.</EmptyState>
        ) : (
          <ul className="divide-y divide-surface-border">
            {tokens.map((token) => (
              <li key={token.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{token.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {token.revokedAt ? "Signed out" : `Last used ${token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleDateString() : "never"} · expires ${new Date(token.expiresAt).toLocaleDateString()}`}
                  </p>
                </div>
                {token.revokedAt ? null : (
                  <button
                    type="button"
                    disabled={busy}
                    className={buttonClass("danger", "sm")}
                    onClick={() =>
                      run(async () => {
                        const result = await send<{ token: VeqiSettingsToken }>(`tokens/${encodeURIComponent(token.id)}`, "DELETE");
                        if (result) setTokens((all) => all.map((item) => (item.id === token.id ? result.token : item)));
                      })
                    }
                  >
                    Sign out
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
