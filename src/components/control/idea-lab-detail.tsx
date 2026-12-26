import Link from "next/link";
import type { ReactNode } from "react";
import type { LibraryEntry } from "@/lib/idea-lab/store";
import { InspirationStatusBadge, ThemeTag } from "./idea-lab";
import { Card, CardHeader, PageHeader, relativeTime } from "./ui";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} />
      <div className="px-5 py-4 text-sm leading-6 text-foreground">{children}</div>
    </Card>
  );
}

const Missing = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>;

/** One inspiration: its core idea, the analysis (summary, AI tech, hook reason, transcript) and the post it came from. */
export function IdeaLabDetailView({ entry, now, beta }: { entry: LibraryEntry; now: number; beta?: boolean }) {
  const { inspiration, analysis } = entry;
  const pending = "Not analyzed yet.";
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <Link href="/idea-lab" className="text-xs font-medium text-muted-foreground hover:text-foreground">
        ← Idea Lab
      </Link>
      <PageHeader
        eyebrow="Idea Lab"
        title={analysis?.core_idea || "Inspiration"}
        beta={beta}
        description={
          <>
            {inspiration.author ? <>@{inspiration.author} · </> : null}
            Received {relativeTime(inspiration.receivedAt, now)}
          </>
        }
        actions={<InspirationStatusBadge status={inspiration.status} />}
      />
      {analysis?.themes.length ? (
        <div className="flex flex-wrap gap-1">
          {analysis.themes.map((name) => (
            <ThemeTag key={name}>{name}</ThemeTag>
          ))}
        </div>
      ) : null}
      {analysis?.uncertain ? (
        <p role="note" className="rounded-xl bg-warning-soft px-5 py-3 text-sm text-warning-strong">
          <span className="font-semibold">Uncertain analysis.</span> The transcript was empty or poor, so this rests mostly on the caption and your note.
        </p>
      ) : null}
      {inspiration.status === "failed" && inspiration.lastError ? (
        <p role="status" className="rounded-xl bg-danger-soft px-5 py-3 text-sm text-danger-strong">
          <span className="font-semibold">Analysis failed</span> after {inspiration.attempts} attempt{inspiration.attempts === 1 ? "" : "s"}: {inspiration.lastError}
        </p>
      ) : null}
      <Section title="Original post">
        <a href={inspiration.sourceUrl} target="_blank" rel="noopener noreferrer" className="break-all font-medium text-accent-strong hover:underline">
          {inspiration.sourceUrl}
        </a>
        {inspiration.userNote ? (
          <p className="mt-2">
            <span className="text-muted-foreground">Your note: </span>
            {inspiration.userNote}
          </p>
        ) : null}
      </Section>
      <Section title="Summary">{analysis?.summary ? <p>{analysis.summary}</p> : <Missing>{pending}</Missing>}</Section>
      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="AI tech">
          {analysis?.ai_tech.length ? (
            <ul className="list-disc space-y-0.5 pl-5">
              {analysis.ai_tech.map((tech) => (
                <li key={tech}>{tech}</li>
              ))}
            </ul>
          ) : (
            <Missing>{analysis ? "None named." : pending}</Missing>
          )}
        </Section>
        <Section title="Hook reason">{analysis?.hook_reason ? <p>{analysis.hook_reason}</p> : <Missing>{pending}</Missing>}</Section>
      </div>
      <Section title="Transcript">
        {analysis?.transcript ? <p className="whitespace-pre-wrap">{analysis.transcript}</p> : <Missing>{analysis ? "No transcript: the video could not be downloaded or transcribed." : pending}</Missing>}
      </Section>
    </div>
  );
}
