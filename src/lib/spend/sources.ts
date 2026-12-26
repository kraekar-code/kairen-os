import { separateAccounts } from "@/lib/accounts";
import { isKnownProvider, keyVariable, type KnownProvider } from "@/lib/ai-providers";

/**
 * Where the Spend page reads what the providers actually billed, across
 * every application and account (docs/control-center/configuration.md):
 *
 * - Anthropic: the Admin API's cost report, by workspace. One admin key per
 *   organization (`ANTHROPIC_ADMIN_KEY`, `ANTHROPIC_ADMIN_KEY_PERSONAL`).
 * - OpenAI: the organization's costs, by project. An admin key, or a key with
 *   the `api.usage.read` scope (`OPENAI_ADMIN_KEY`).
 * - ElevenLabs: the subscription's characters used and left
 *   (`ELEVENLABS_API_KEY`, the same key Kairen's voice uses).
 *
 * `KAIREN_SPEND_SOURCES` (JSON array of `{ label, provider, keyEnv }`)
 * replaces that list, for more accounts or other variable names. A source
 * whose variable is empty is listed as not connected, never called.
 */
export type SpendProvider = KnownProvider;

export interface SpendSource {
  /** How the account reads on the page: "Anthropic · business". */
  label: string;
  provider: SpendProvider;
  /** The environment variable holding its key: the key itself never leaves the server. */
  keyEnv: string;
}

export const DEFAULT_SPEND_SOURCES: readonly SpendSource[] = [
  { label: "Anthropic · business", provider: "anthropic", keyEnv: "ANTHROPIC_ADMIN_KEY" },
  { label: "Anthropic · personal", provider: "anthropic", keyEnv: "ANTHROPIC_ADMIN_KEY_PERSONAL" },
  { label: "OpenAI", provider: "openai", keyEnv: "OPENAI_ADMIN_KEY" },
  { label: "ElevenLabs", provider: "elevenlabs", keyEnv: keyVariable("elevenlabs") },
];

export function spendSourcesFromEnv(env: Readonly<Record<string, string | undefined>>): SpendSource[] {
  const raw = env.KAIREN_SPEND_SOURCES?.trim();
  if (!raw) return [...DEFAULT_SPEND_SOURCES];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_SPEND_SOURCES];
    const sources = parsed.flatMap((entry): SpendSource[] => {
      if (!entry || typeof entry !== "object") return [];
      const { label, provider, keyEnv } = entry as Record<string, unknown>;
      if (typeof label !== "string" || !label.trim() || typeof keyEnv !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(keyEnv)) return [];
      if (!isKnownProvider(provider)) return [];
      return [{ label: label.trim(), provider, keyEnv }];
    });
    return sources.length ? sources : [...DEFAULT_SPEND_SOURCES];
  } catch {
    return [...DEFAULT_SPEND_SOURCES];
  }
}

/**
 * Monthly budgets per application, in USD: `KAIREN_APP_MONTHLY_BUDGETS`, a
 * JSON object keyed by the application's name, which is the name of its
 * Anthropic workspace and its OpenAI project ("kairen", "veqi", "storefront").
 * `"total"` budgets every application together.
 */
export function appBudgetsFromEnv(env: Readonly<Record<string, string | undefined>>): Record<string, number> {
  const raw = env.KAIREN_APP_MONTHLY_BUDGETS?.trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const budgets: Record<string, number> = {};
    for (const [app, value] of Object.entries(parsed)) {
      const usd = typeof value === "number" ? value : Number(value);
      if (Number.isFinite(usd) && usd > 0) budgets[appKey(app)] = usd;
    }
    return budgets;
  } catch {
    return {};
  }
}

/**
 * The application a workspace or project belongs to: its name, lowercased,
 * without the provider's or an environment's decoration, so "Kairen",
 * "kairen-prod" and "Kairen (production)" all count for "kairen".
 */
export function appKey(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/\s*\((?:prod|production|preview|staging|dev|development)\)\s*$/, "")
      .replace(/[-_ ](?:prod|production|preview|staging|dev|development)$/, "")
      .trim() || "unnamed"
  );
}

/** Who may see the Spend page (nobody with separate accounts): `KAIREN_SPEND_VIEWERS` (comma-separated e-mails) when set, else everyone who can sign in to Kairen. */
export function canViewSpend(email: string | null | undefined, env: Readonly<Record<string, string | undefined>>): boolean {
  // The host's bills, and every account's calls: nobody's to see once accounts are separate.
  if (separateAccounts(env)) return false;
  const viewers = env.KAIREN_SPEND_VIEWERS?.split(",").map((entry) => entry.trim().toLowerCase()).filter(Boolean) ?? [];
  if (viewers.length === 0) return true;
  return Boolean(email && viewers.includes(email.trim().toLowerCase()));
}
