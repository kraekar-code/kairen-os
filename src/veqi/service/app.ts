import { neon } from "@neondatabase/serverless";
import { anthropicModel, DEFAULT_VEQI_MODEL, fixedModelSelector } from "../core/anthropic-model";
import { handleVeqiRequest, type VeqiHttpDeps } from "../core/api";
import { signAssertion } from "../core/assertion";
import type { VeqiConnector } from "../core/connectors";
import { allowedExtensionRedirect, extensionIds, GoogleSignIn } from "../core/google-signin";
import { createVeqiCore, type VeqiCore } from "../core/index";
import { createMcpConnector } from "../core/mcp-connector";
import { PostgresVeqiStore, type VeqiSqlClient } from "../core/postgres-store";
import { versionedMigrator } from "../core/schema";
import type { VeqiStore } from "../core/store";
import type { VeqiAccount } from "../core/types";

/**
 * Veqi as its own service: Veqi Core with its own database, its own model,
 * its own Google sign-in, and Kairen reached over MCP like any connected
 * application. It imports nothing from Kairen (a test checks it) and serves
 * the same API as Kairen's host (`/api/veqi/v1/*`), so the browser extension
 * only changes the address it talks to.
 *
 * Environment:
 *   VEQI_DATABASE_URL           Veqi's own Neon database (required)
 *   ANTHROPIC_API_KEY           Veqi's model provider; VEQI_MODEL picks the model (default claude-sonnet-5-5)
 *   VEQI_PUBLIC_URL             this service's public address (Google's callback is built on it)
 *   VEQI_GOOGLE_CLIENT_ID, VEQI_GOOGLE_CLIENT_SECRET, VEQI_SECRET   Google sign-in
 *   VEQI_EXTENSION_IDS          extensions allowed to receive a sign-in (required in production)
 *   VEQI_ENVIRONMENT            "production" or anything else
 *   KAIREN_URL                  Kairen's address: its MCP endpoint and its pages
 *   VEQI_CONNECTOR_SECRET       shared with Kairen: signs the assertions it trusts
 */

export type ServiceEnv = Readonly<Record<string, string | undefined>>;

export interface VeqiService {
  core: VeqiCore;
  handle(request: Request): Promise<Response>;
}

const KAIREN_PAGE = /^\/projects\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/(missions|explore)\/(\d+))?(?:\/|$)/;

/** Kairen over MCP: its tools under their own names, acting as the user's Kairen owner id, which Kairen checks against its own allowlist. */
export function kairenOverMcp(kairenUrl: string, secret: string, fetchImpl?: typeof fetch): VeqiConnector {
  const origin = new URL(kairenUrl).origin;
  return createMcpConnector({
    id: "kairen",
    name: "Kairen",
    description: "Development projects, missions, explorations, releases, agents and codebases.",
    url: `${origin}/api/veqi/connectors/kairen/mcp`,
    toolPrefix: "",
    origins: [origin],
    workspaceOf: (url) => KAIREN_PAGE.exec(url.pathname)?.[1],
    itemOf: (url) => {
      const match = KAIREN_PAGE.exec(url.pathname);
      const number = match?.[3] ? Number.parseInt(match[3], 10) : 0;
      return number > 0 ? { kind: match?.[2] === "missions" ? "mission" : "exploration", number } : undefined;
    },
    async authorize(connection, account: VeqiAccount) {
      const identity = account.identities.find((candidate) => candidate.provider === "kairen" && candidate.subject === connection.subject);
      const email = identity?.email ?? account.email;
      return { authorization: `Bearer ${signAssertion(secret, { aud: "kairen", sub: connection.subject, ...(email ? { email } : {}) })}` };
    },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    timeoutMs: 60_000,
  });
}

function neonClient(url: string): VeqiSqlClient {
  const sql = neon(url);
  return {
    async query<Row extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      return (await sql.query(text, [...params])) as Row[];
    },
  };
}

export function createVeqiService(env: ServiceEnv, options: { store?: VeqiStore; fetch?: typeof fetch } = {}): VeqiService {
  const databaseUrl = env.VEQI_DATABASE_URL?.trim();
  if (!options.store && !databaseUrl) throw new Error("VEQI_DATABASE_URL is required: Veqi's service keeps its own database");
  const store = options.store ?? new PostgresVeqiStore({ client: neonClient(databaseUrl as string), migrate: versionedMigrator });
  const production = env.VEQI_ENVIRONMENT?.trim().toLowerCase() === "production";

  const connectors: VeqiConnector[] = [];
  const kairenUrl = env.KAIREN_URL?.trim();
  const connectorSecret = env.VEQI_CONNECTOR_SECRET?.trim();
  if (kairenUrl && connectorSecret && connectorSecret.length >= 32) connectors.push(kairenOverMcp(kairenUrl, connectorSecret, options.fetch));

  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const model = apiKey ? anthropicModel({ apiKey, model: env.VEQI_MODEL?.trim() || DEFAULT_VEQI_MODEL, ...(options.fetch ? { fetch: options.fetch } : {}) }) : undefined;
  const core = createVeqiCore({ store, connectors, models: fixedModelSelector(model), connectorForProvider: connectors.some((connector) => connector.id === "kairen") ? { kairen: "kairen" } : {} });

  const clientId = env.VEQI_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.VEQI_GOOGLE_CLIENT_SECRET?.trim();
  const secret = env.VEQI_SECRET?.trim();
  const ids = extensionIds(env.VEQI_EXTENSION_IDS);
  const signIn =
    clientId && clientSecret && secret && secret.length >= 32
      ? new GoogleSignIn({ clientId, clientSecret, secret, allowRedirect: (redirect) => allowedExtensionRedirect(redirect, ids, production), ...(options.fetch ? { fetch: options.fetch } : {}) })
      : undefined;
  const publicUrl = env.VEQI_PUBLIC_URL?.trim().replace(/\/+$/, "");

  const deps: VeqiHttpDeps = {
    veqi: { ...core, origins: new Set(kairenUrl ? [new URL(kairenUrl).origin] : []) },
    // No session of its own: devices sign in with Google and call with their token.
    session: async () => null,
    ...(signIn
      ? {
          google: {
            signIn,
            // Kairen's owner id for a Google account is google_<id>: the Kairen connection is offered, and Kairen decides on each call whether it admits the user.
            identity: (profile) => ({ provider: "google", subject: profile.sub, email: profile.email, ...(profile.name ? { displayName: profile.name } : {}), aliases: connectors.some((connector) => connector.id === "kairen") ? [{ provider: "kairen", subject: `google_${profile.sub}` }] : [] }),
            callbackUrl: (request) => `${publicUrl || new URL(request.url).origin}/api/veqi/v1/auth/google/callback`,
          },
        }
      : {}),
  };

  return {
    core,
    async handle(request) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") return Response.json({ ok: true, kairen: connectors.some((connector) => connector.id === "kairen"), model: Boolean(model), google: Boolean(signIn) });
      const match = /^\/api\/veqi\/v1\/(.+)$/.exec(url.pathname);
      if (!match) return Response.json({ error: "Not found" }, { status: 404 });
      return handleVeqiRequest(deps, request, match[1].split("/").map((segment) => decodeURIComponent(segment)));
    },
  };
}
