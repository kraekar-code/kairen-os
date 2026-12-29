import Image from "next/image";
import type { ActivityActor, AgentRole } from "@/lib/control-plane/domain/types";
import { cx } from "./ui";

/** Each role's portrait, in `public/agents/`: the team reads as people, the same face wherever a role appears. */
export const ROLE_PORTRAIT: Record<AgentRole, string> = {
  coordinator: "/agents/ava.png",
  product_owner: "/agents/product-owner.webp",
  product_design: "/agents/product-design.webp",
  developer: "/agents/developer.webp",
  qa: "/agents/qa.webp",
  code_review: "/agents/code-review.webp",
  merge: "/agents/merge.webp",
  release_manager: "/agents/release-manager.webp",
  explorer: "/agents/explorer.webp",
  business_coach: "/agents/business-coach.webp",
  assistant: "/agents/assistant-mascot.webp",
  ciso: "/agents/ciso.webp",
  dpo: "/agents/dpo.webp",
  architect: "/agents/architect.webp",
};

/** Portraits used only on the Agents role list, where a role's list artwork differs from its portrait elsewhere (Veqi's orb, dock and chat keep the mascot). */
export const ROLE_LIST_PORTRAIT: Partial<Record<AgentRole, string>> = {
  assistant: "/agents/veqi.png",
};

/** Whether an activity's actor is one of the roles (and so has a portrait), not Kairen, you or GitHub. */
export function isRoleActor(actor: ActivityActor): actor is AgentRole {
  return Object.hasOwn(ROLE_PORTRAIT, actor);
}

/** The size, in px, of a role's portrait on its card on the Agents page. */
export const CARD_AVATAR_SIZE = 112;

/** The larger size, in px, for the one agent a panel is about (the developer at the head of "Right now"). */
export const FOCUS_AVATAR_SIZE = 64;

/** The small size, in px, for a role mentioned in a line of text (a health chip, a notice): the portrait just before its name. */
export const MENTION_AVATAR_SIZE = 16;

/** Veqi's indicator beside its name (dock header, chat messages): a plain circle holding its initial, in the accent tokens. Decorative: "Veqi" is always written beside it. */
export function VeqiBadge({ size = 28, className, label = false }: { size?: 28 | 32; className?: string; label?: boolean }) {
  const text = label ? "text-[9px] tracking-tight" : size === 32 ? "text-sm" : "text-xs";
  return (
    <span
      aria-hidden="true"
      data-veqi-badge=""
      className={cx("inline-flex shrink-0 select-none items-center justify-center rounded-full border border-(--surface-border-soft) bg-accent-soft font-bold leading-none text-accent-strong", size === 32 ? "h-8 w-8" : "h-7 w-7", text, className)}
    >
      {label ? "Veqi" : "V"}
    </span>
  );
}

/** A role's small portrait, set before the text that names it. */
export function RoleMentionAvatar({ role }: { role: AgentRole }) {
  return <RoleAvatar role={role} size={MENTION_AVATAR_SIZE} className="inline-block align-middle" />;
}

/** A portrait card's height for a width: the files are 2:3 portraits, drawn whole, never cropped to a square or a circle. */
export function portraitHeight(width: number): number {
  return Math.round(width * 1.5);
}

/**
 * A role's portrait, as a portrait card with 5 px corners. Decorative: the
 * role's name is always written beside it. It is always drawn `size` px wide
 * and `portraitHeight(size)` px tall, set inline so no class, breakpoint or
 * container width can stretch it; any rounding class a caller passes (an old
 * `rounded-full`) gives way to the card's 5 px corners. (The files are
 * 256 x 384; next/image scales them down.)
 */
export function RoleAvatar({ role, size, className, list }: { role: AgentRole; size: number; className?: string; list?: boolean }) {
  const height = portraitHeight(size);
  const listPortrait = list ? ROLE_LIST_PORTRAIT[role] : undefined;
  const classes = className?.split(/\s+/).filter((token) => !/^(rounded|[wh]-)/.test(token)).join(" ");
  return (
    <Image
      src={listPortrait ?? ROLE_PORTRAIT[role]}
      alt=""
      width={size}
      height={height}
      // Veqi's list artwork is a square with its face on the left: framed on the face, never cut through it.
      style={{ width: size, height, minWidth: size, minHeight: height, ...(listPortrait ? { objectPosition: "left center" } : {}) }}
      className={cx("shrink-0 rounded-[5px] object-cover", classes)}
    />
  );
}
