/**
 * A feature flag's value per environment, as every project's flag files hold
 * it (`feature-flags/<name>.json`, or an entry of the legacy
 * `feature-flags.json`): `"enabled": true` or `false` is the same value in
 * every environment; `"enabled": { "qa": true, "production": false }` gives
 * each environment its own. Anything else is off.
 */

/** QA runs the default branch; production runs the production branch (or the default branch when there is none). */
export type FlagEnvironment = "qa" | "production";

export interface FlagValue {
  qa: boolean;
  production: boolean;
}

export function isFlagEnvironment(value: unknown): value is FlagEnvironment {
  return value === "qa" || value === "production";
}

/** The value an `enabled` field holds: `true` everywhere, an object per environment, off otherwise. */
export function flagValueOf(enabled: unknown): FlagValue {
  if (enabled === true) return { qa: true, production: true };
  if (typeof enabled === "object" && enabled !== null && !Array.isArray(enabled)) {
    const entry = enabled as Record<string, unknown>;
    return { qa: entry.qa === true, production: entry.production === true };
  }
  return { qa: false, production: false };
}

/** The `enabled` field holding `value`: a plain boolean when every environment agrees, else one value per environment. */
export function enabledFieldOf(value: FlagValue): boolean | FlagValue {
  return value.qa === value.production ? value.qa : { qa: value.qa, production: value.production };
}

/**
 * The environment a running app is in: `KAIREN_ENVIRONMENT` (`qa` or
 * `production`) when set; else `production` on a Vercel production
 * deployment (`VERCEL_ENV=production`) and `qa` everywhere else (previews,
 * development, tests).
 */
export function runtimeFlagEnvironment(env: Readonly<Record<string, string | undefined>>): FlagEnvironment {
  const explicit = env.KAIREN_ENVIRONMENT?.trim().toLowerCase();
  if (isFlagEnvironment(explicit)) return explicit;
  return env.VERCEL_ENV?.trim().toLowerCase() === "production" ? "production" : "qa";
}

/** Whether an `enabled` field turns the flag on in the environment `env` describes. */
export function flagEnabledIn(enabled: unknown, env: Readonly<Record<string, string | undefined>>): boolean {
  return flagValueOf(enabled)[runtimeFlagEnvironment(env)];
}
