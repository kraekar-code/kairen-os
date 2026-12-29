import type { NextAuthConfig } from "next-auth";
import Google from "next-auth/providers/google";
import { separateAccounts } from "@/lib/accounts";
import { githubSignIn } from "@/lib/auth/github-sign-in";
import { githubOwnerId } from "@/lib/auth/membership";

/** What reading a session takes. The proxy uses this alone: who may sign in (auth.ts) needs the store, which it must not load. */
export const authConfig = {
  secret: process.env.AUTH_SECRET,
  trustHost: true,
  session: { strategy: "jwt" },
  // With shared accounts, people sign in with Google; with separate ones, with GitHub.
  providers: [separateAccounts() ? githubSignIn(process.env) : Google],
  pages: {
    signIn: "/login",
    error: "/login",
  },
  callbacks: {
    async jwt({ token, account, profile }) {
      if (account?.provider === "google" && account.providerAccountId) {
        token.kairenUserId = `google_${account.providerAccountId}`;
      }
      if (account?.provider === "github" && account.providerAccountId && typeof profile?.login === "string") {
        token.kairenUserId = githubOwnerId(account.providerAccountId);
        token.kairenLogin = profile.login;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = typeof token.kairenUserId === "string" ? token.kairenUserId : "";
        if (typeof token.kairenLogin === "string") session.user.login = token.kairenLogin;
      }
      return session;
    },
  },
} satisfies NextAuthConfig;
