import { separateAccounts } from "./accounts";
import { readEnvValue } from "./env";

/**
 * What one account may use of the host's, once accounts are separate: the
 * database, the functions and the file store. Models and GitHub Actions are
 * the person's own and have no limit here.
 */
export interface AccountLimits {
  /** Active projects; archived ones do not count. */
  projects: number;
  /** Missions neither released nor cancelled, over every project. */
  missions: number;
  /** Files stored, in megabytes. */
  storageMb: number;
}

const DEFAULTS: AccountLimits = { projects: 3, missions: 30, storageMb: 500 };

function limit(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number): number {
  const raw = readEnvValue(env, name);
  if (!raw) return fallback;
  // A typo must not open the installation wide.
  if (!/^\d{1,6}$/.test(raw)) throw new Error(`${name} '${raw}' is not a whole number`);
  return Number(raw);
}

/** Undefined with shared accounts: no limit. */
export function accountLimits(env: Readonly<Record<string, string | undefined>> = process.env): AccountLimits | undefined {
  if (!separateAccounts(env)) return undefined;
  return {
    projects: limit(env, "KAIREN_LIMIT_PROJECTS", DEFAULTS.projects),
    missions: limit(env, "KAIREN_LIMIT_MISSIONS", DEFAULTS.missions),
    storageMb: limit(env, "KAIREN_LIMIT_STORAGE_MB", DEFAULTS.storageMb),
  };
}
