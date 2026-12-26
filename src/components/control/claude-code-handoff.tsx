import Image from "next/image";
import type { HandoffLinks } from "@/lib/control-plane/claude-code-handoff";
import { DismissibleDetails } from "./outside-dismiss";
import { buttonClass } from "./ui";

/** The trigger's accessible name: the button shows only the Claude logo. */
export const CLAUDE_CODE_HANDOFF_LABEL = "Continue in Claude Code";

/**
 * "Continue in Claude Code": opens the mission in a Claude Code session the
 * owner drives, in the terminal (the CLI's deep link) or on the web, with a
 * prompt that carries the mission's context. The owner sends it; nothing runs
 * from the click alone. The trigger is the Claude logo; the menu closes on a
 * click or focus outside it.
 */
export function ClaudeCodeHandoff({ links, repository }: { links: HandoffLinks; repository: string }) {
  const item = "block rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11";
  return (
    <DismissibleDetails className="group relative" data-claude-code-handoff>
      <summary
        aria-label={CLAUDE_CODE_HANDOFF_LABEL}
        title={CLAUDE_CODE_HANDOFF_LABEL}
        className={`${buttonClass("secondary", "sm")} cursor-pointer list-none pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden`}
      >
        <Image src="/brand/claude.svg" alt="" width={16} height={16} unoptimized className="h-4 w-4 shrink-0" />
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      <div className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-surface-border bg-surface-elevated p-1.5 shadow-lg">
        <a href={links.terminal} className={item}>
          <span className="block text-sm font-medium text-foreground">In the terminal</span>
          <span className="block text-xs text-muted-foreground">Opens Claude Code in your clone of {repository}. Run claude there once first.</span>
        </a>
        <a href={links.web} target="_blank" rel="noreferrer" className={item}>
          <span className="block text-sm font-medium text-foreground">On the web ↗</span>
          <span className="block text-xs text-muted-foreground">Opens claude.ai/code on {repository}.</span>
        </a>
        <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-muted-foreground">The prompt carries the mission, its branch and what is in the way. Read it, then send it.</p>
      </div>
    </DismissibleDetails>
  );
}
