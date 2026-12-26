import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { IdeaDetail, IdeaListItem } from "@/lib/control-plane/service";
import { at } from "@/lib/control-plane/testing";
import { CreateMissionForm } from "./idea-detail";
import { IdeaDetailSkeleton, IdeaDetailView, IdeaList, IdeaListSkeleton } from "./control-center";
import { MAIN_NAV } from "./nav-items";
import { SidebarNav } from "./navigation";

/** Mission #21: the Ideas screen and its place in the main navigation. */

const router: AppRouterInstance = {
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  bfcacheId: "test",
};

function render(element: ReactElement, pathname = "/ideas"): string {
  return renderToStaticMarkup(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>{element}</PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

function idea(id: string, minute: number, overrides: Partial<IdeaListItem> = {}): IdeaListItem {
  return {
    id,
    projectId: "project-1",
    projectName: "Snapnotes",
    projectSlug: "snapnotes",
    title: `Idea ${id}`,
    summary: `Summary of ${id}.`,
    status: "saved",
    exploration: { id: `exploration-${id}`, number: minute },
    createdBy: "owner-1",
    createdAt: at(minute),
    updatedAt: at(minute),
    ...overrides,
  };
}

test("each idea shows its title, clamped summary, project and saved date, in the order given (newest first)", () => {
  const now = Date.parse(at(60));
  const html = render(<IdeaList ideas={[idea("new", 50), idea("old", 10, { summary: "x".repeat(2000) })]} now={now} exploreHref="/projects/snapnotes/explore" />);
  assert.ok(html.indexOf("Idea new") < html.indexOf("Idea old"));
  assert.match(html, /Summary of new\./);
  assert.match(html, /line-clamp-3/);
  assert.match(html, /Saved 10 min ago/);
  assert.match(html, new RegExp(`dateTime="${at(50)}"`, "i"));
  assert.match(html, /href="\/projects\/snapnotes\/explore\/50"/);
  assert.doesNotMatch(html, /No ideas yet/);
  // An idea is not a mission: no status, schedule, PR or agent.
  assert.doesNotMatch(html, /Pull request|Depends on|Refining|Assigned/i);
});

test("no ideas: an empty state pointing to the exploration entry point", () => {
  const html = render(<IdeaList ideas={[]} now={Date.now()} exploreHref="/projects/snapnotes/explore" />);
  assert.match(html, /No ideas yet/);
  assert.match(html, /Keep as idea/);
  assert.match(html, /href="\/projects\/snapnotes\/explore"/);
});

test("the skeleton keeps the list's shape while it loads", () => {
  const html = render(<IdeaListSkeleton rows={3} />);
  assert.equal((html.match(/<li /g) ?? []).length, 3);
  assert.match(html, /aria-busy="true"/);
});

// ----- Mission #22: the idea detail screen -----

/** Stands in for the page's `IdeaActions` (idea-detail.tsx), which needs the Server Actions. */
const actions = (content: ReactNode) => (
  <div data-testid="idea-actions">
    <button type="button">Launch mission</button>
    {content}
  </div>
);

function detail(overrides: Partial<IdeaListItem> = {}, messages: Array<{ author: "human" | "explorer"; content: string }> = []): IdeaDetail {
  const item = idea("one", 30, { title: "Export notes as PDF", summary: "Export a note as a PDF.\nBatch export is still open.", ...overrides });
  return {
    idea: item,
    exploration: {
      id: "exploration-one",
      projectId: "project-1",
      number: 30,
      title: "PDF export",
      status: "open",
      messages: messages.map((message, index) => ({ id: `m${index}`, at: at(index), ...message })),
      createdBy: "owner-1",
      createdAt: at(1),
      updatedAt: at(1),
      revision: 1,
    } as IdeaDetail["exploration"],
    draft: { title: item.title, request: item.summary, acceptanceCriteria: [], impactedAreas: [], outOfScope: [] },
  };
}

test("each idea of the list opens its detail screen", () => {
  const html = render(<IdeaList ideas={[idea("abc", 5)]} now={Date.now()} exploreHref="/projects/snapnotes/explore" />);
  assert.match(html, /href="\/ideas\/abc"/);
});

test("the idea detail shows an Ideas back link, the title and status, the actions, the full summary, then the exploration", () => {
  const html = render(
    <IdeaDetailView
      detail={detail({}, [
        { author: "human", content: "Could we export notes to PDF?" },
        { author: "explorer", content: "Yes.\n\n- Server rendering\n- One button" },
      ])}
      now={Date.parse(at(60))}
      actions={actions}
    />,
    "/ideas/one",
  );
  assert.match(html, /href="\/ideas"[^>]*>← Ideas/);
  assert.match(html, /<h1[^>]*>Export notes as PDF<\/h1>/);
  assert.match(html, />Idea<\/span>/);
  assert.match(html, /Saved 30 min ago/);
  assert.ok(html.indexOf("</h1>") < html.indexOf("Launch mission") && html.indexOf("Launch mission") < html.indexOf(">Summary<"), "the actions sit between the heading and the content");
  assert.ok(html.indexOf(">Summary<") < html.indexOf(">Original exploration<"), "the summary comes first");
  assert.match(html, /whitespace-pre-wrap[^"]*">Export a note as a PDF\.\nBatch export is still open\.<\/p>/, "the summary is complete, line breaks kept");
  assert.doesNotMatch(html, /line-clamp/);
  assert.match(html, /Could we export notes to PDF\?/);
  assert.match(html, /<ul class="list-disc[^"]*"><li>Server rendering<\/li><li>One button<\/li><\/ul>/, "lists keep their items");
  assert.doesNotMatch(html, /Show exploration/, "a short exploration is shown as it is");
  assert.match(html, /href="\/projects\/snapnotes\/explore\/30"/);
});

test("a long exploration starts folded behind an accessible Show exploration button", () => {
  const html = render(<IdeaDetailView detail={detail({}, [{ author: "explorer", content: "word ".repeat(400) }])} now={Date.now()} actions={actions} />, "/ideas/one");
  assert.match(html, /aria-expanded="false" aria-controls="([^"]+)"[^>]*>Show exploration<\/button>/);
  const controls = html.match(/aria-controls="([^"]+)"[^>]*>Show exploration/)![1];
  assert.match(html, new RegExp(`<ol id="${controls}" hidden=""`));
});

test("a converted idea shows its status and a link to the mission it became", () => {
  const html = render(<IdeaDetailView detail={detail({ status: "converted", mission: { id: "m", number: 7 } })} now={Date.now()} actions={(content) => content} />, "/ideas/one");
  assert.match(html, />Converted<\/span>/);
  assert.match(html, /href="\/projects\/snapnotes\/missions\/7"[^>]*>Became Mission #7/);
  assert.match(html, /The original exploration is no longer available/, "no messages: said, not an empty section");
});

test("the idea detail skeleton covers the header, summary, exploration and actions", () => {
  const html = render(<IdeaDetailSkeleton />, "/ideas/one");
  assert.match(html, /aria-busy="true"/);
  assert.match(html, />Summary</);
  assert.match(html, />Original exploration</);
});

test("Explorations is no longer a destination of the main navigation (Mission #274)", () => {
  const hrefs: string[] = MAIN_NAV.map((entry) => entry.href);
  assert.ok(!hrefs.includes("/explorations"));
  const html = render(<SidebarNav projects={[]} />, "/explorations");
  assert.doesNotMatch(html, /href="\/explorations"/);
});

// ----- Mission #160: create a mission from an idea -----

const noopAction = async () => ({});

test("each idea row offers 'Créer une mission' until it has a mission, then links 'Mission #N' instead", () => {
  const now = Date.parse(at(60));
  const html = render(<IdeaList ideas={[idea("open", 50), idea("linked", 10, { missionNumber: 7 })]} now={now} exploreHref="/x" createMission={noopAction} />);
  assert.equal(html.match(/Créer une mission/g)?.length, 1);
  assert.match(html, /<a[^>]*href="\/projects\/snapnotes\/missions\/7"[^>]*>Mission #7<\/a>/);
  assert.match(html, /Idea linked/, "the linked idea stays listed");
});

test("the creation form is prefilled with the idea's title and rationale, labelled, uncapped, with the mode on the composer default", () => {
  const html = render(<CreateMissionForm idea={idea("a", 5, { defaultMode: "pair" })} action={noopAction} onCancel={() => undefined} />);
  assert.match(html, /<label[^>]*for="[^"]+-request"[^>]*>Demande<\/label>/);
  assert.match(html, /<textarea[^>]*name="request"[^>]*>Idea a\n\nSummary of a\.<\/textarea>/);
  assert.doesNotMatch(html, /placeholder=|maxLength=/i);
  assert.match(html, /<select[^>]*name="mode"/);
  assert.match(html, /<option value="pair" selected="">/);
  assert.match(html, /Autopilot/);
  assert.match(html, /Guided/);
  assert.doesNotMatch(html, /recommended/i);
});

test("the idea detail composer's microphone sits left of its submit button, outside the field (Mission #337)", () => {
  const html = render(<CreateMissionForm idea={idea("a", 5)} action={noopAction} onCancel={() => undefined} />);
  const fieldEnd = html.indexOf("</textarea>");
  const microphone = html.indexOf('aria-label="Dictate the request"');
  const submit = html.indexOf(">Créer la mission</button>");
  assert.ok(fieldEnd > 0 && microphone > fieldEnd, "the microphone is rendered after the field, not inside it");
  assert.ok(submit > microphone, "the microphone comes before the submit button");
  assert.equal(html.slice(microphone, submit).match(/<button/g)?.length ?? 0, 1, "no other button sits between the microphone and the submit button");
  assert.equal(html.split('aria-label="Dictate the request"').length - 1, 1, "the field renders no microphone of its own");
});

test("Ideas is no longer a destination of the main navigation (Mission #274)", () => {
  const hrefs: string[] = MAIN_NAV.map((entry) => entry.href);
  assert.ok(!hrefs.includes("/ideas"));
  const html = render(<SidebarNav projects={[]} />, "/ideas");
  assert.doesNotMatch(html, /href="\/ideas"/);
});
