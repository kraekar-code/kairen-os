import { type DiffLine, lineDiff } from "@/lib/control-plane/domain/line-diff";
import type { DocumentationUpdateProposal } from "@/lib/control-plane/domain/types";
import { cx } from "../ui";

/** Documentation updates and the next patch release. */

const DIFF_LINE: Record<DiffLine["kind"], { mark: string; style: string }> = {
  same: { mark: " ", style: "text-muted-foreground" },
  added: { mark: "+", style: "bg-success-soft text-success-strong" },
  removed: { mark: "-", style: "bg-danger-soft text-danger-strong" },
};

const DOCUMENT_TITLE: Record<"brief" | "knowledge", string> = { brief: "Brief", knowledge: "Knowledge" };

/** The Product Owner's proposed documentation update: its summary, then a line diff of each document it changes. */
export function DocumentationUpdateDiff({ update }: { update: DocumentationUpdateProposal }) {
  const documents = (["brief", "knowledge"] as const).filter((name) => update[name] !== undefined);
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer select-none font-medium text-accent-strong">Review the proposed {documents.map((name) => DOCUMENT_TITLE[name].toLowerCase()).join(" and ")}</summary>
      <p className="mt-2 whitespace-pre-line leading-5 text-foreground">{update.summary}</p>
      {documents.map((name) => (
        <section key={name} aria-label={`${DOCUMENT_TITLE[name]} changes`} className="mt-2">
          <h3 className="font-semibold text-foreground">{DOCUMENT_TITLE[name]}</h3>
          <pre className="mt-1 max-h-80 overflow-auto rounded-lg border border-surface-border bg-surface-alt py-1 font-mono text-[11px] leading-4">
            {lineDiff(update[name]!.before, update[name]!.after).map((line, index) => (
              <span key={index} data-diff={line.kind} className={cx("block whitespace-pre-wrap px-2", DIFF_LINE[line.kind].style)}>
                {`${DIFF_LINE[line.kind].mark} ${line.text}`}
              </span>
            ))}
          </pre>
        </section>
      ))}
    </details>
  );
}

/** The Releases page's "Next patch release: …" line, computed server-side (nextPatchReleaseLabel); nothing without a label ("every-merge", or the flag off). */
export function NextPatchRelease({ label }: { label?: string }) {
  return label ? <p className="text-sm text-muted-foreground">{label}</p> : null;
}
