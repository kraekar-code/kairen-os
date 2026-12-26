import { separateAccounts } from "@/lib/accounts";
import { deriveKey } from "@/lib/secret-box";

/**
 * The folder one account uploads its files to, once accounts are separate:
 * what it attaches, and so what it can later delete, must be there. A file's
 * address is public (it is in the GitHub issue), so knowing one proves
 * nothing; the folder is worked out from who is signed in. Undefined with
 * shared accounts: everyone uploads to the same place.
 */
export function uploadFolder(ownerId: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!separateAccounts(env)) return undefined;
  const secret = env.AUTH_SECRET?.trim();
  if (!secret) throw new Error("Attachments need AUTH_SECRET");
  return deriveKey(secret, `uploads:${ownerId}`).toString("hex").slice(0, 32);
}
