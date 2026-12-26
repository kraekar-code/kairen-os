import { errorMessage } from "@/lib/error-message";

/**
 * Kairen's client for an application's customers route (contract v1,
 * docs/control-center/customers.md): `GET {baseUrl}/api/kairen/customers`
 * with a bearer token. Hand-written, with an
 * injectable fetch.
 *
 * The tokens come from the environment only: KAIREN_CUSTOMERS_TOKENS
 * (`{ "<connection name>": "<token>" }`). A project holds its application's
 * base URL and the name of the connection it uses
 * (`settings.customersUrl`, `settings.customersConnection`); the token never
 * reaches the store, the page or a log. Every error message is redacted of
 * the token before it leaves this module.
 */

export const CUSTOMERS_TIMEOUT_MS = 8_000;
export const CUSTOMERS_PATH = "/api/kairen/customers";
/** A connection's name in KAIREN_CUSTOMERS_TOKENS, as a project setting holds it. */
export const CUSTOMERS_CONNECTION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** `credits.left` from which an application means unlimited. */
export const UNLIMITED_CREDITS = 1_000_000;
const MIN_TOKEN_LENGTH = 16;
const MAX_CUSTOMERS = 5_000;
const REDACTED = "[redacted]";

export const CUSTOMER_STATUSES = ["free", "trial", "active", "complimentary", "past_due", "canceled"] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export const ALERT_SEVERITIES = ["critical", "warning", "info"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export interface CustomerAlert {
  severity: AlertSeverity;
  message: string;
}

/** One account of an application, as its customers route describes it. */
export interface AppCustomer {
  id: string;
  email: string | null;
  name: string | null;
  account: string | null;
  signedUpAt: string | null;
  lastSignInAt: string | null;
  lastActiveAt: string | null;
  members: number | null;
  plan: string | null;
  status: CustomerStatus;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  paymentFailed: boolean;
  totalPaidCents: number | null;
  credits: { left: number | null; used: number | null; included: number | null } | null;
  usage: { total: number | null; lastAt: string | null } | null;
  /** Optional: what the account's AI calls cost the application, in USD, over the last `days` days (null days: period not given). */
  aiCost: { usd: number; tokens: number | null; days: number | null } | null;
  alerts: CustomerAlert[];
}

/** An application's answer, validated: unknown fields dropped, malformed optional ones nulled. */
export interface CustomersResponse {
  contract: 1;
  app: string;
  generatedAt: string;
  commercial: boolean;
  currency: string | null;
  usageLabel: string | null;
  creditUnit: string | null;
  customers: AppCustomer[];
}

export interface CustomersClient {
  customers(): Promise<CustomersResponse>;
}

/** Why a call failed. `status` is absent when the application never answered. */
export class CustomersApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CustomersApiError";
  }
}

/** `message` without any of `secrets`, within 500 characters. */
export function redactSecrets(message: string, secrets: readonly string[]): string {
  let text = message;
  for (const secret of secrets) if (secret) text = text.split(secret).join(REDACTED);
  return text.slice(0, 500);
}

function statusMeaning(status: number): string {
  if (status === 401) return "the token is missing or does not match the application's KAIREN_CUSTOMERS_TOKEN";
  if (status === 404) return "the application has no customers route, or KAIREN_CUSTOMERS_TOKEN is not set on it";
  if (status === 429) return "rate limited; try again later";
  return status >= 500 ? "the application failed" : "the application refused the call";
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown, max = 300): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function date(value: unknown): string | null {
  const raw = text(value, 40);
  return raw && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function count(value: unknown): number | null {
  const n = number(value);
  return n !== null && n >= 0 ? n : null;
}

function alert(value: unknown): CustomerAlert | undefined {
  const item = record(value);
  const message = text(item?.message, 200);
  const severity = ALERT_SEVERITIES.find((s) => s === item?.severity);
  return message ? { severity: severity ?? "info", message } : undefined;
}

function customer(value: unknown): AppCustomer | undefined {
  const item = record(value);
  const id = text(item?.id, 200);
  if (!item || !id) return undefined;
  const credits = record(item.credits);
  const usage = record(item.usage);
  const ai = record(item.aiCost);
  const aiUsd = count(ai?.usd);
  const aiDays = count(ai?.days);
  const rank: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
  const alerts = (Array.isArray(item.alerts) ? item.alerts : []).slice(0, 20).map(alert).filter((a): a is CustomerAlert => Boolean(a));
  return {
    id,
    email: text(item.email, 320)?.toLowerCase() ?? null,
    name: text(item.name, 200),
    account: text(item.account, 200),
    signedUpAt: date(item.signedUpAt),
    lastSignInAt: date(item.lastSignInAt),
    lastActiveAt: date(item.lastActiveAt),
    members: count(item.members),
    plan: text(item.plan, 80),
    status: CUSTOMER_STATUSES.find((s) => s === item.status) ?? "free",
    periodEnd: date(item.periodEnd),
    cancelAtPeriodEnd: item.cancelAtPeriodEnd === true,
    paymentFailed: item.paymentFailed === true,
    totalPaidCents: count(item.totalPaidCents),
    credits: credits ? { left: count(credits.left), used: count(credits.used), included: count(credits.included) } : null,
    usage: usage ? { total: count(usage.total), lastAt: date(usage.lastAt) } : null,
    aiCost: ai && aiUsd !== null ? { usd: aiUsd, tokens: count(ai.tokens), days: aiDays !== null && Number.isInteger(aiDays) && aiDays > 0 ? aiDays : null } : null,
    alerts: alerts.sort((a, b) => rank[a.severity] - rank[b.severity]),
  };
}

/**
 * Validates an application's answer against contract v1. Throws when it is
 * not one (another contract, no app, no customers list); within the list a
 * customer without an id is dropped, and a malformed optional field is null.
 */
export function parseCustomersResponse(body: unknown): CustomersResponse {
  const root = record(body);
  if (!root) throw new CustomersApiError("The application's answer is not a JSON object");
  if (root.contract !== 1) throw new CustomersApiError(`The application answers contract ${JSON.stringify(root.contract ?? null).slice(0, 20)}; Kairen reads contract 1`);
  const app = text(root.app, 64);
  if (!app) throw new CustomersApiError("The application's answer lacks its app name");
  if (!Array.isArray(root.customers)) throw new CustomersApiError("The application's answer lacks its customers list");
  const commercial = root.commercial === true;
  return {
    contract: 1,
    app: app.toLowerCase(),
    generatedAt: date(root.generatedAt) ?? new Date().toISOString(),
    commercial,
    currency: commercial ? (text(root.currency, 3)?.toLowerCase() ?? null) : null,
    usageLabel: text(root.usageLabel, 60),
    creditUnit: text(root.creditUnit, 40),
    customers: root.customers.slice(0, MAX_CUSTOMERS).map(customer).filter((c): c is AppCustomer => Boolean(c)),
  };
}

export function createCustomersClient(options: { baseUrl: string; token: string; fetchImpl?: typeof fetch; timeoutMs?: number }): CustomersClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.baseUrl.replace(/\/+$/, "");
  const redact = (message: string) => redactSecrets(message, [options.token]);
  return {
    async customers() {
      let response: Response;
      try {
        response = await fetchImpl(`${base}${CUSTOMERS_PATH}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(options.timeoutMs ?? CUSTOMERS_TIMEOUT_MS),
          cache: "no-store",
        });
      } catch (error) {
        const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        throw new CustomersApiError(redact(timedOut ? `The application did not answer within ${Math.round((options.timeoutMs ?? CUSTOMERS_TIMEOUT_MS) / 1000)} s` : `The application did not answer: ${errorMessage(error)}`));
      }
      if (!response.ok) throw new CustomersApiError(redact(`The application answered ${response.status}: ${statusMeaning(response.status)}`), response.status);
      const raw = await response.text().catch(() => "");
      let parsed: unknown;
      try {
        parsed = raw ? JSON.parse(raw) : undefined;
      } catch {
        throw new CustomersApiError(`The application answered ${response.status} without a JSON body`, response.status);
      }
      return parseCustomersResponse(parsed);
    },
  };
}

/** A project's application base URL: https (http only for localhost), without a trailing slash or a path beyond it. Undefined when it is not one. */
export function normalizeBaseUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return undefined;
    if (url.username || url.password || url.search || url.hash) return undefined;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/** The named tokens the deployment has (KAIREN_CUSTOMERS_TOKENS). */
export interface CustomersConnections {
  /** Sorted. */
  names: string[];
  /** The client for a connection and a base URL, or undefined when the deployment has no such name. */
  client(name: string, baseUrl: string): CustomersClient | undefined;
}

/**
 * The connections from the environment; `problem` says what is wrong with a
 * configuration that is present but unusable (never quoting a token).
 * Absent, customers are simply not configured.
 */
export function customersConnectionsFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): { connections?: CustomersConnections; problem?: string } {
  const raw = env.KAIREN_CUSTOMERS_TOKENS?.trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { problem: 'KAIREN_CUSTOMERS_TOKENS is not JSON: expected { "<connection name>": "<token>" }' };
  }
  const entries = record(parsed);
  if (!entries) return { problem: 'KAIREN_CUSTOMERS_TOKENS must be a JSON object: { "<connection name>": "<token>" }' };
  const tokens = new Map<string, string>();
  for (const [name, token] of Object.entries(entries)) {
    if (!CUSTOMERS_CONNECTION_NAME.test(name)) return { problem: 'KAIREN_CUSTOMERS_TOKENS holds a connection name Kairen does not accept: use letters, digits, ".", "_" or "-", up to 64 characters' };
    if (typeof token !== "string" || token.trim().length < MIN_TOKEN_LENGTH || /\s/.test(token.trim())) return { problem: `KAIREN_CUSTOMERS_TOKENS["${name}"] must be a token of at least ${MIN_TOKEN_LENGTH} characters, without spaces` };
    tokens.set(name, token.trim());
  }
  return {
    connections: {
      names: [...tokens.keys()].sort(),
      client(name, baseUrl) {
        const token = tokens.get(name);
        return token ? createCustomersClient({ baseUrl, token, fetchImpl }) : undefined;
      },
    },
  };
}
