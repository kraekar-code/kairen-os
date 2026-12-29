import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentEnvironment, separateAccounts } from "./accounts";
import { ideaLabEnabled, ideaLabLaunchEnabled } from "./feature-flags";

const environment = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

test("accounts are shared unless KAIREN_ACCOUNTS says separate, and a typo stops Kairen rather than share the host's keys", () => {
  assert.equal(separateAccounts({}), false);
  assert.equal(separateAccounts({ KAIREN_ACCOUNTS: " " }), false);
  assert.equal(separateAccounts({ KAIREN_ACCOUNTS: "shared" }), false);
  assert.equal(separateAccounts({ KAIREN_ACCOUNTS: " Separate " }), true);
  assert.throws(() => separateAccounts({ KAIREN_ACCOUNTS: "seperate" }), /Unknown KAIREN_ACCOUNTS 'seperate'/);
});

test("with shared accounts the environment is used as it is", () => {
  const env = environment({ OPENAI_API_KEY: "sk-host" });
  assert.equal(deploymentEnvironment(env), env);
});

test("with separate accounts, none of the host's own secrets is left, not even one Kairen does not know yet", () => {
  const host = {
    ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", ELEVENLABS_API_KEY: "x", ANTHROPIC_ADMIN_KEY: "x", OPENAI_ADMIN_KEY: "x",
    KAIREN_COMPATIBLE_URL: "https://models.example/v1", KAIREN_COMPATIBLE_API_KEY: "x", KAIREN_COMPATIBLE_MODELS: "m",
    KAIREN_GITHUB_TOKEN: "x", GITHUB_TOKEN: "x", GH_TOKEN: "x", CLAUDE_CODE_OAUTH_TOKEN: "x",
    KAIREN_VERCEL_TOKEN: "x", NEON_API_KEY: "x", KAIREN_CUSTOMERS_TOKENS: "{}", KAIREN_API_TOKEN: "x", KAIREN_API_OWNER_ID: "google_1",
    TWILIO_ACCOUNT_SID: "x", TWILIO_AUTH_TOKEN: "x", TWILIO_WHATSAPP_FROM: "x", TELEGRAM_BOT_TOKEN: "x", TELEGRAM_BOT_TOKEN_OTHER: "x",
    IDEA_LAB_TELEGRAM_BOT_TOKEN: "x", AUTH_GOOGLE_SECRET: "x", ELEVENLABS_AGENT_ID: "agent_1", KAIREN_SPEND_SOURCES: "[]", KAIREN_SPEND_VIEWERS: "a@example.com", SOME_FUTURE_SERVICE_SECRET: "x", SOME_FUTURE_API_KEY_BACKUP: "x",
  };
  const kept = {
    KAIREN_ACCOUNTS: "separate", AUTH_SECRET: "s", KAIREN_HOSTS: "ada", CRON_SECRET: "s", GITHUB_WEBHOOK_SECRET: "s",
    KAIREN_GITHUB_APP_ID: "1", KAIREN_GITHUB_APP_PRIVATE_KEY: "pem", KAIREN_GITHUB_APP_CLIENT_ID: "c", KAIREN_GITHUB_APP_CLIENT_SECRET: "s",
    VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "s", BLOB_READ_WRITE_TOKEN: "t", DATABASE_URL: "postgres://x", KAIREN_PUBLIC_URL: "https://kairen.example",
  };
  const env = deploymentEnvironment(environment({ ...host, ...kept, KAIREN_RUNNER_REPOSITORY: "host/runner" }));
  assert.deepEqual({ ...env }, { ...kept, KAIREN_RUNNER_REPOSITORY: "off" });
});

test("Idea Lab, one library for the whole deployment, is off with separate accounts, even when its flag is forced on", () => {
  const on = { FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" };
  assert.deepEqual([ideaLabEnabled(on), ideaLabLaunchEnabled(on)], [true, true]);
  const separate = { ...on, KAIREN_ACCOUNTS: "separate" };
  assert.deepEqual([ideaLabEnabled(separate), ideaLabLaunchEnabled(separate)], [false, false]);
});

test("no route or screen hands the raw environment to code that may read the host's secrets", () => {
  const root = path.join(process.cwd(), "src/app");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file));
  // A single variable (`process.env.CRON_SECRET`) names what it reads; the whole environment does not.
  const raw = files.filter((file) => /process\.env\b(?!\.)/.test(readFileSync(path.join(root, file), "utf8")));
  assert.deepEqual(raw, []);
});
