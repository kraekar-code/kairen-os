import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { isAllowedEmail } from "@/lib/auth/access";

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: process.env.AUTH_SECRET,
  trustHost: true,
  session: { strategy: "jwt" },
  providers: [Google],
  pages: {
    signIn: "/login",
    error: "/login",
  },
  callbacks: {
    async signIn({ user, account }) {
      return account?.provider === "google" && isAllowedEmail(user.email, process.env.KAIREN_ALLOWED_EMAILS);
    },
    async jwt({ token, account }) {
      if (account?.provider === "google" && account.providerAccountId) {
        token.kairenUserId = `google_${account.providerAccountId}`;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = typeof token.kairenUserId === "string" ? token.kairenUserId : "";
      }
      return session;
    },
  },
});
