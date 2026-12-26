import { readEnvValue } from "./env";

/**
 * Whose accounts the people who sign in use (`KAIREN_ACCOUNTS`).
 *
 * `shared`, the default: one person or one team runs Kairen for itself, and
 * the keys of the deployment serve everyone who signs in.
 *
 * `separate`: Kairen is hosted for other people. Each account brings its own
 * AI key and reaches only the repositories its owner can write to on GitHub.
 * The host's own secrets then serve nobody: they are taken out of the
 * environment before anything reads it (`deploymentEnvironment`), so a call
 * that forgets whose account it is for finds no key, rather than the host's.
 */

type Environment = Readonly<Record<string, string | undefined>>;

export function separateAccounts(env: Environment = process.env): boolean {
  const value = readEnvValue(env, "KAIREN_ACCOUNTS")?.toLowerCase();
  if (!value || value === "shared") return false;
  if (value === "separate") return true;
  throw new Error(`Unknown KAIREN_ACCOUNTS '${env.KAIREN_ACCOUNTS}' (expected shared or separate)`);
}

/** What Kairen itself runs on, whoever signs in. Any other variable that names a secret is the host's own. */
const PLATFORM_SECRETS = new Set([
  "AUTH_SECRET",
  "AUTH_GOOGLE_SECRET",
  "CRON_SECRET",
  "GITHUB_WEBHOOK_SECRET",
  "KAIREN_GITHUB_APP_PRIVATE_KEY",
  "KAIREN_GITHUB_APP_CLIENT_SECRET",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "BLOB_READ_WRITE_TOKEN",
]);

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i;
/** What is no secret by its name, but leads to an account of the host's. */
const HOST_ACCOUNT = /^(?:KAIREN_COMPATIBLE_|KAIREN_API_OWNER_ID$|ELEVENLABS_|KAIREN_SPEND_|TWILIO_|TELEGRAM_|IDEA_LAB_)/;

/**
 * The environment Kairen's features are configured from: `env` as it is with
 * shared accounts; without the host's secrets and without its runner, which
 * works with the host's Claude credential, with separate ones.
 */
export function deploymentEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!separateAccounts(env)) return env;
  const kept = Object.entries(env).filter(([name]) => PLATFORM_SECRETS.has(name) || !(SECRET_NAME.test(name) || HOST_ACCOUNT.test(name)));
  return { ...Object.fromEntries(kept), KAIREN_RUNNER_REPOSITORY: "off" } as unknown as NodeJS.ProcessEnv;
}
