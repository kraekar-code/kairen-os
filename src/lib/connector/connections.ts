import { randomBytes, timingSafeEqual } from "node:crypto";
import { redeemCode, sha256, type ConnectionOwner } from "./oauth";

/**
 * An app one person connected to their account. Its tokens are kept as
 * hashes: the database cannot give one back. Deleting the record is what
 * disconnects the app, from its next call on.
 */
export interface AppConnection {
  id: string;
  ownerId: string;
  /** What they were signed in as, checked again at every call: someone no longer admitted has no connected app either. */
  email?: string;
  login?: string;
  app: string;
  clientHash: string;
  accessHash: string;
  accessExpiresAt: string;
  refreshHash: string;
  /** The refresh token replaced last, taken once more within `REFRESH_GRACE_MS`: the answer that carried the new one may have been lost. */
  previousRefreshHash?: string;
  refreshedAt: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface AppConnectionStore {
  /** False when one with this id exists already, which stays as it was. */
  createAppConnection(connection: AppConnection): Promise<boolean>;
  getAppConnection(id: string): Promise<AppConnection | undefined>;
  /** Newest first. */
  listAppConnections(ownerId: string): Promise<AppConnection[]>;
  /** Replaces it only while its refresh token is still `refreshHash`. Atomic. */
  updateAppConnection(connection: AppConnection, refreshHash: string): Promise<boolean>;
  /** False when the owner has no such connection. */
  deleteAppConnection(ownerId: string, id: string): Promise<boolean>;
}

export const ACCESS_TTL_MS = 60 * 60_000;
/** An app not used for this long signs in again. */
export const IDLE_TTL_MS = 60 * 24 * 60 * 60_000;
export const REFRESH_GRACE_MS = 60_000;
/** The last use is noted this often, not at every call. */
const USE_NOTED_EVERY_MS = 10 * 60_000;

export interface TokenAnswer {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
}

export interface ConnectionDeps {
  store: AppConnectionStore;
  isAdmitted: (owner: ConnectionOwner) => Promise<boolean>;
  now: () => Date;
  secret: string;
}

const ownerOf = ({ ownerId, email, login }: AppConnection): ConnectionOwner => ({ id: ownerId, ...(email ? { email } : {}), ...(login ? { login } : {}) });
const idle = (connection: AppConnection, now: Date) => now.getTime() - Date.parse(connection.refreshedAt) > IDLE_TTL_MS;

/** `<kind>_<connection id>.<secret>`: the id finds the record, the hash of the whole proves it. */
function newToken(kind: "kma" | "kmr", id: string): string {
  return `${kind}_${id}.${randomBytes(32).toString("base64url")}`;
}

function tokenId(token: string, kind: "kma" | "kmr"): string | undefined {
  return new RegExp(`^${kind}_([0-9a-f-]{36})\\.[A-Za-z0-9_-]{43}$`).exec(token)?.[1];
}

function matches(token: string, hash: string | undefined): boolean {
  if (!hash) return false;
  const [actual, expected] = [Buffer.from(sha256(token)), Buffer.from(hash)];
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function mint(id: string, now: Date) {
  const access = newToken("kma", id);
  const refresh = newToken("kmr", id);
  return {
    fields: { accessHash: sha256(access), accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS).toISOString(), refreshHash: sha256(refresh), refreshedAt: now.toISOString() },
    answer: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh } satisfies TokenAnswer,
  };
}

/** Opens the connection a code was issued for; undefined for a code that is not good, or not good any more. */
export async function connect(input: { code: string; clientId: string; redirectUri: string; verifier: string }, deps: ConnectionDeps): Promise<TokenAnswer | undefined> {
  const now = deps.now();
  const code = redeemCode({ ...input, now: now.getTime(), secret: deps.secret });
  if (!code || !(await deps.isAdmitted(code.owner))) return undefined;
  const { fields, answer } = mint(code.id, now);
  const { id: ownerId, email, login } = code.owner;
  const created = await deps.store.createAppConnection({ id: code.id, ownerId, ...(email ? { email } : {}), ...(login ? { login } : {}), app: code.app, clientHash: code.clientHash, ...fields, createdAt: now.toISOString() });
  if (!created) {
    // A code used twice may have been stolen: what it opened closes.
    await deps.store.deleteAppConnection(ownerId, code.id);
    return undefined;
  }
  for (const old of await deps.store.listAppConnections(ownerId)) if (idle(old, now)) await deps.store.deleteAppConnection(ownerId, old.id);
  return answer;
}

/** New tokens for the ones about to expire. A refresh token used again after its replacement closes the connection. */
export async function refresh(input: { token: string; clientId: string }, deps: ConnectionDeps): Promise<TokenAnswer | undefined> {
  const id = tokenId(input.token, "kmr");
  const connection = id ? await deps.store.getAppConnection(id) : undefined;
  if (!connection || connection.clientHash !== sha256(input.clientId)) return undefined;
  const now = deps.now();
  const current = matches(input.token, connection.refreshHash);
  if (!current && !matches(input.token, connection.previousRefreshHash)) return undefined;
  const late = !current && now.getTime() - Date.parse(connection.refreshedAt) > REFRESH_GRACE_MS;
  if (late || idle(connection, now) || !(await deps.isAdmitted(ownerOf(connection)))) {
    await deps.store.deleteAppConnection(connection.ownerId, connection.id);
    return undefined;
  }
  const { fields, answer } = mint(connection.id, now);
  const updated = await deps.store.updateAppConnection({ ...connection, ...fields, previousRefreshHash: sha256(input.token) }, connection.refreshHash);
  // Lost to another refresh of the same instant: the token is now the previous one, still good.
  return updated ? answer : refresh(input, deps);
}

/** Whose account an app's call is for; undefined when its token is unknown, expired or disconnected. */
export async function connectedOwner(authorization: string | null, deps: Omit<ConnectionDeps, "secret">): Promise<string | undefined> {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? "")?.[1];
  const id = token && tokenId(token, "kma");
  const connection = id ? await deps.store.getAppConnection(id) : undefined;
  const now = deps.now();
  if (!token || !connection || !matches(token, connection.accessHash) || now.getTime() >= Date.parse(connection.accessExpiresAt)) return undefined;
  if (!(await deps.isAdmitted(ownerOf(connection)))) return undefined;
  if (now.getTime() - Date.parse(connection.lastUsedAt ?? connection.createdAt) > USE_NOTED_EVERY_MS) await deps.store.updateAppConnection({ ...connection, lastUsedAt: now.toISOString() }, connection.refreshHash);
  return connection.ownerId;
}
