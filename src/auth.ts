import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { separateAccounts } from "@/lib/accounts";
import { admitGitHubUser, isAdmitted } from "@/lib/auth/membership";
import { memberStore } from "@/lib/auth/member-store";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ user, account, profile }) {
      if (!account?.providerAccountId) return false;
      if (separateAccounts()) {
        const id = Number(account.providerAccountId);
        return account.provider === "github" && Number.isSafeInteger(id) && typeof profile?.login === "string" && admitGitHubUser({ id, login: profile.login }, memberStore);
      }
      return account.provider === "google" && isAdmitted({ id: `google_${account.providerAccountId}`, email: user.email }, memberStore);
    },
  },
});
