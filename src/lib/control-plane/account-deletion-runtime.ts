import { attachmentsEnabled, deleteUploads } from "@/lib/attachments/blob";
import { KAIREN_IDENTITY_PROVIDER } from "@/veqi/kairen/connector";
import { getVeqi } from "@/veqi/kairen/runtime";
import type { AccountDeletionDeps } from "./account-deletion";
import { getControlPlane } from "./runtime";

/** The deletion's steps on this deployment. */
export function accountDeletion(): AccountDeletionDeps {
  const { store, service, connections } = getControlPlane();
  return {
    store,
    service,
    forgetKeys: () => connections.refresh(true),
    veqiAccountId: async (ownerId) => (await getVeqi().accounts.find(KAIREN_IDENTITY_PROVIDER, ownerId))?.id,
    deleteVeqiAccount: (accountId) => getVeqi().store.deleteAccount(accountId),
    deleteUploads: async (ownerId) => {
      if (attachmentsEnabled()) await deleteUploads(ownerId);
    },
  };
}
