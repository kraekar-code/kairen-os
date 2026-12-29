import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET as openDesktopSession } from "@/app/api/desktop/session/route";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { PostgresControlStore } from "@/lib/control-plane/store/postgres-store";
import { type ControlStore, MemoryControlStore } from "@/lib/control-plane/store/store";
import { challengeOf, issueDesktopCode } from "./desktop-handoff";
import { admitGitHubUser, githubOwnerId, isAdmitted, isHost, normalizeLogin } from "./membership";
import { findGitHubUser } from "./github-users";
import { readGitHubProfile } from "./github-sign-in";

const SEPARATE = { KAIREN_ACCOUNTS: "separate", KAIREN_HOSTS: "Host-One, @other-host", KAIREN_ALLOWED_EMAILS: "host@example.com" };
const SHARED = { KAIREN_ALLOWED_EMAILS: "host@example.com", KAIREN_HOSTS: "host-one" };
const AT = "2027-01-02T10:00:00.000Z";
const now = () => new Date(AT);

/** The life of an invitation, on a store. */
async function invitations(store: ControlStore) {
  const signIn = (id: number, login: string) => admitGitHubUser({ id, login }, () => store, SEPARATE, now);
  const admitted = (id: number, login: string) => isAdmitted({ id: githubOwnerId(id), login }, () => store, SEPARATE);

  assert.equal(await signIn(1, "ada"), false, "not invited");
  assert.equal(await store.getGitHubIdentity("github_1"), undefined, "nothing is kept of someone refused");
  assert.equal(await store.inviteMember({ ownerId: "github_1", login: "ada", invitedAt: AT }), true);
  assert.equal(await admitted(1, "ada"), false, "invited, but has not signed in: an old session opens nothing");
  assert.equal(await signIn(2, "ada"), false, "the username, taken over by another account");
  assert.equal(await signIn(1, "ada-new"), true, "renamed on GitHub since");
  assert.deepEqual(await store.getMember("github_1"), { ownerId: "github_1", login: "ada-new", invitedAt: AT, joinedAt: AT });
  assert.deepEqual(await store.getGitHubIdentity("github_1"), { id: 1, login: "ada-new", connectedAt: AT });
  assert.deepEqual([await admitted(1, "ada-new"), await admitted(2, "ada")], [true, false]);
  assert.equal(await isAdmitted({ id: "github_1", email: "host@example.com" }, () => store, SEPARATE), false, "a session without a GitHub sign-in");
  assert.equal(await store.inviteMember({ ownerId: "github_1", login: "ada", invitedAt: AT }), false);
  assert.equal((await store.getMember("github_1"))?.joinedAt, AT, "inviting twice changes nothing");

  await store.setMemberLeaving("github_1", AT);
  assert.deepEqual([await admitted(1, "ada-new"), await signIn(1, "ada-new")], [false, false], "being erased");
  await store.removeMember("github_1");
  assert.deepEqual([await admitted(1, "ada-new"), await store.listMembers()], [false, []]);

  assert.equal(await signIn(9, "HOST-one"), true, "a host needs no invitation");
  assert.equal((await store.getGitHubIdentity("github_9"))?.login, "HOST-one");
}

test("memory: an invitation lets one GitHub account in, until it is removed", () => invitations(new MemoryControlStore()));

test("Postgres: an invitation lets one GitHub account in, until it is removed", async () => {
  const { client, close } = await createPgliteSqlClient();
  try {
    await invitations(new PostgresControlStore({ client }));
  } finally {
    await close();
  }
});

test("a host's session never needs the store, and a shared installation reads no invitation and admits no GitHub account", async () => {
  const never = (): ControlStore => assert.fail("the store was opened");
  assert.equal(await isAdmitted({ id: "github_9", login: "other-host" }, never, SEPARATE), true);
  assert.deepEqual([await isAdmitted({ id: "google_9", email: "Host@example.com" }, never, SHARED), await isAdmitted({ id: "google_1", email: "ada@example.com" }, never, SHARED)], [true, false]);
  assert.deepEqual([await admitGitHubUser({ id: 9, login: "host-one" }, never, SHARED), await isAdmitted({ id: "github_9", login: "host-one" }, never, SHARED), isHost("host-one", SHARED)], [false, false, false]);
  assert.equal(await isAdmitted({ id: "", login: "host-one" }, never, SEPARATE), false);
  assert.equal(isHost("host-one", { KAIREN_ACCOUNTS: "separate" }), false, "without KAIREN_HOSTS, nobody hosts");
});

test("a GitHub username is read however it is typed, and nothing else is one", () => {
  assert.deepEqual(["ada", " @Ada ", "https://github.com/ada/", "github.com/ada-l"].map(normalizeLogin), ["ada", "ada", "ada", "ada-l"]);
  for (const wrong of ["", "ada@example.com", "ada/notes", "-ada", "ada--l", "a".repeat(40), null]) assert.equal(normalizeLogin(wrong), null, String(wrong));
});

test("inviting looks the person up on GitHub: an organization is nobody, and an outage is not an absence", async () => {
  const env = { KAIREN_GITHUB_APP_CLIENT_ID: "Iv1", KAIREN_GITHUB_APP_CLIENT_SECRET: "s" };
  const find = (...answers: Response[]) => findGitHubUser("ada", { env, fetchImpl: (async () => answers.shift()!) as typeof fetch });
  assert.deepEqual(await find(Response.json({ id: 1, login: "Ada", type: "User" })), { id: 1, login: "Ada" });
  assert.equal(await find(Response.json({ id: 2, login: "ada", type: "Organization" })), undefined);
  assert.equal(await find(new Response(null, { status: 404 })), undefined);
  assert.deepEqual(await find(new Response(null, { status: 401 }), Response.json({ id: 1, login: "Ada", type: "User" })), { id: 1, login: "Ada" }, "asked again without the app");
  await assert.rejects(find(new Response(null, { status: 500 })), /try again/);
});

test("the token of a sign-in is revoked, even when GitHub does not say who it is for", async () => {
  const calls: string[] = [];
  const github = (user: Response) => (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)}`);
    return String(input).endsWith("/user") ? user : new Response(null, { status: 204 });
  }) as typeof fetch;
  const app = { clientId: "Iv1", clientSecret: "s" };
  assert.equal((await readGitHubProfile("ghu", app, github(Response.json({ id: 1, login: "ada", name: null, avatar_url: "" })))).login, "ada");
  await assert.rejects(readGitHubProfile("ghu", app, github(new Response(null, { status: 500 }))), /did not say who/);
  assert.equal(calls.filter((call) => call === "DELETE https://api.github.com/applications/Iv1/token").length, 2);
});

test("the Mac app gets no session for an address that is not allowed any more", async () => {
  const before = { AUTH_SECRET: process.env.AUTH_SECRET, KAIREN_ALLOWED_EMAILS: process.env.KAIREN_ALLOWED_EMAILS };
  const secret = "test-secret-at-least-32-characters-long";
  const verifier = randomBytes(32).toString("base64url");
  const open = () => {
    const code = issueDesktopCode({ identity: { id: "google_9", email: "host@example.com", name: null, image: null }, challenge: challengeOf(verifier), secret, now: Date.now() });
    return openDesktopSession(new NextRequest(`https://kairen.example/api/desktop/session?code=${code}&verifier=${verifier}`));
  };
  try {
    process.env.AUTH_SECRET = secret;
    process.env.KAIREN_ALLOWED_EMAILS = "host@example.com";
    assert.ok((await open()).headers.get("set-cookie")?.includes("authjs.session-token"));
    process.env.KAIREN_ALLOWED_EMAILS = "someone@else.com";
    const refused = await open();
    assert.deepEqual([refused.headers.get("set-cookie"), new URL(refused.headers.get("location")!).search], [null, "?error=Desktop"]);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
