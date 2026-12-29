import type { GitHubIdentityStore } from "@/lib/control-plane/github/access";
import type { MemberStore } from "./membership";

/** Loaded on use: signing in on a shared installation never opens the store. */
export async function memberStore(): Promise<MemberStore & GitHubIdentityStore> {
  return (await import("@/lib/control-plane/runtime")).getControlPlane().store;
}
