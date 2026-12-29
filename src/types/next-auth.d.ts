import type { DefaultSession } from "next-auth";

import "next-auth";
import "next-auth/jwt";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      /** Their GitHub username, where accounts are separate. */
      login?: string;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    kairenUserId?: string;
    kairenLogin?: string;
  }
}

export {};
