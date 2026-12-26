/** Reading the environment's variables: one place for their trimming and for the names they used to have. */

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Surrounding whitespace is never part of a key or a model ID: a value pasted
 * into a dashboard field with a trailing newline is the same value. Anything
 * that trims to nothing counts as absent: a variable created with an empty
 * value must not look configured.
 */
export function readEnvValue(env: Environment, name: string): string | undefined {
  const trimmed = env[name]?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * The variables that changed name: the current one, then the old one, still
 * read when the current one is unset so that no deployment has to change.
 * Kairen's log names the old ones a deployment still sets (`oldNamesInUse`).
 */
export const RENAMED_VARIABLES = {
  KAIREN_DATABASE_URL: "COUNCIL_DATABASE_URL",
  KAIREN_MODELS_JSON: "COUNCIL_MODELS_JSON",
  KAIREN_MODEL_PRICING_JSON: "COUNCIL_MODEL_PRICING_JSON",
  KAIREN_VEQI_VOICE: "KAIREN_REN_VOICE",
  KAIREN_VEQI_VOICE_MODEL: "KAIREN_REN_VOICE_MODEL",
  KAIREN_VEQI_VOICE_URL: "KAIREN_REN_VOICE_URL",
} as const;

export type RenamedVariable = keyof typeof RENAMED_VARIABLES;

/** The variable a renamed setting is read from: its current name when set, else its old one when that is; undefined when neither is. */
export function nameInUse(env: Environment, name: RenamedVariable): string | undefined {
  return [name, RENAMED_VARIABLES[name]].find((candidate) => readEnvValue(env, candidate) !== undefined);
}

/** The value of a renamed setting, under its current name or its old one. */
export function readRenamed(env: Environment, name: RenamedVariable): string | undefined {
  return readEnvValue(env, name) ?? readEnvValue(env, RENAMED_VARIABLES[name]);
}

/** The old names this environment still sets, each with the name to use now. Names only, never a value. */
export function oldNamesInUse(env: Environment): { old: string; current: string }[] {
  return Object.entries(RENAMED_VARIABLES).flatMap(([current, old]) => (readEnvValue(env, old) === undefined ? [] : [{ old, current }]));
}
