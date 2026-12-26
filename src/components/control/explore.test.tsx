import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import { explorationPath, type ExplorationPath } from "./exploration-path";
import {
  FOLLOW_THRESHOLD_PX,
  choosePath,
  CollapsibleHistory,
  DecisionActions,
  DecisionLock,
  DeleteExplorationDialog,
  DiagnosisDossier,
  DirectionField,
  DraftMissionButton,
  ExplorationActivityBadge,
  ExplorationNextActionBadge,
  ExplorationStateBanner,
  JumpToLatest,
  NextStepPanel,
  nextStepState,
  PathChooserView,
  PathDecision,
  ReadFiles,
  resolvedPath,
  SaveIdeaButton,
  scrollBehavior,
  SetAsideButton,
  watchConversationEnd,
  type PathChoice,
} from "./explore";
import { buttonClass } from "./ui";

/** Mission #93: "Set aside" is the third exit of the decision card, and a closed exploration says so in a banner. */

const action = async (): Promise<ActionState> => ({});

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

// SaveIdeaButton navigates on success, so it needs a router in context.
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

function decisions() {
  return (
    <AppRouterContext.Provider value={router}>
      <SaveIdeaButton action={action} />
      <DraftMissionButton action={action} label="Draft the mission" primary />
      <SetAsideButton action={action} />
    </AppRouterContext.Provider>
  );
}

/** The opening tag of the button reading `label`. */
function button(html: string, label: string): string {
  const match = new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`).exec(html);
  assert.ok(match, `a "${label}" button is rendered`);
  return match[0];
}

test("the decision card offers keep, draft and set aside, the last in the ghost variant", () => {
  const html = render(<DecisionActions>{decisions()}</DecisionActions>);
  for (const label of ["Keep as idea", "Draft the mission", "Set aside"]) button(html, label);
  assert.ok(button(html, "Set aside").includes(buttonClass("ghost", "sm")));
  assert.ok(!html.includes('disabled=""'), "nothing is disabled while no decision runs");
});

test("while a decision runs, the shared lock disables the others", () => {
  const html = render(<DecisionLock.Provider value={{ busy: true, setBusy: () => {}, direction: "", setDirection: () => {} }}>{decisions()}</DecisionLock.Provider>);
  for (const label of ["Keep as idea", "Draft the mission", "Set aside"]) assert.match(button(html, label), /disabled=""/,`${label} is disabled`);
});

/** Mission #180: one Next step panel to decide in. */

const draft = {
  at: "2026-01-01T00:00:00.000Z",
  title: "Redesign the page",
  request: "Goal: one place to decide.",
  acceptanceCriteria: ["The header has no buttons"],
  impactedAreas: ["src/components/control/explore.tsx"],
  outOfScope: ["A sticky rail"],
};

function panel(props: Partial<ComponentProps<typeof NextStepPanel>> = {}, lock = false) {
  return render(
    <AppRouterContext.Provider value={router}>
      <DecisionLock.Provider value={{ busy: lock, setBusy: () => {}, direction: "", setDirection: () => {} }}>
        <NextStepPanel
          status="open"
          missionHref="/projects/demo/missions/7"
          defaultMode="guided"
          draftAction={action}
          saveIdeaAction={action}
          archiveAction={action}
          convertAction={action}
          {...props}
        />
      </DecisionLock.Provider>
    </AppRouterContext.Provider>,
  );
}

test("the panel state follows converted > kept > drafting > draft ready > no draft", () => {
  assert.equal(nextStepState({ converted: true, kept: true, drafting: true, hasDraft: true }), "converted");
  assert.equal(nextStepState({ converted: false, kept: true, drafting: true, hasDraft: true }), "kept");
  assert.equal(nextStepState({ converted: false, kept: false, drafting: true, hasDraft: true }), "drafting");
  assert.equal(nextStepState({ converted: false, kept: false, drafting: false, hasDraft: true }), "draft-ready");
  assert.equal(nextStepState({ converted: false, kept: false, drafting: false, hasDraft: false }), "no-draft");
});

test("no draft: a labelled direction field, Draft the mission, Keep as idea and Set aside", () => {
  const html = panel();
  assert.match(html, /<section id="decision"[^>]*border-2/);
  assert.match(html, /Next step/);
  assert.match(html, /<label[^>]*>Direction for the Explorer/);
  assert.match(html, /Dictate a direction/);
  assert.ok(button(html, "Draft the mission").includes(buttonClass("primary", "md")));
  button(html, "Keep as idea");
  assert.ok(button(html, "Set aside").includes(buttonClass("ghost", "sm")));
  assert.ok(!html.includes("Create the mission"));
  assert.match(button(html, "Draft the mission"), /pointer-coarse:min-h-11/);
  assert.match(button(html, "Draft the mission"), /w-full/);
});

test("drafting: a working dot and the other actions locked", () => {
  const html = panel({ drafting: true }, true);
  assert.ok(html.includes("The Explorer is drafting…"));
  for (const label of ["Draft the mission", "Keep as idea", "Set aside"]) assert.match(button(html, label), /disabled=""/);
});

test("draft ready: the draft, the visible mode with its recommendation, and the two-step actions", () => {
  const html = panel({ draft: { ...draft, recommendedMode: "autopilot", modeRationale: "No domain change." }, mockups: [{ id: "m1", title: "Page", width: 1280, height: 2120, href: "/m1" }] });
  assert.ok(html.includes("Draft ready"));
  for (const text of ["Redesign the page", "Goal: one place to decide.", "Show all", "Acceptance criteria", "The header has no buttons", "Expected areas", "Out of scope", "A sticky rail", "Mockup carried: Page", "No domain change."]) {
    assert.ok(html.includes(text), `${text} is shown`);
  }
  assert.match(html, /<code[^>]*>src\/components\/control\/explore\.tsx<\/code>/);
  assert.ok(html.includes("What to build"));
  assert.ok(html.includes("Recommended: Autopilot"));
  assert.match(html, /<select[^>]*name="mode"[^>]*>/);
  assert.match(html, /<option value="autopilot" selected="">/);
  assert.match(html, /bg-surface-alt/);
  assert.match(button(html, "Create the mission"), /form="[^"]+"/);
  button(html, "Edit draft");
  button(html, "Keep as idea");
  button(html, "Redraft");
  assert.ok(html.includes("The direction also applies to “Keep as idea”."));
  assert.ok(!html.includes("Start development"));
  assert.ok(!html.includes("Draft the mission"));
});

test("draft ready without a recommendation: the default mode and no 'Recommended' label", () => {
  const html = panel({ draft, defaultMode: "pair" });
  assert.match(html, /<option value="pair" selected="">/);
  assert.ok(!html.includes("Recommended"));
});

test("kept as idea: a banner linking to the idea, no Keep as idea, creation still possible", () => {
  const withDraft = panel({ ideaHref: "/ideas/i1", draft });
  assert.ok(withDraft.includes("Saved as idea"));
  assert.match(withDraft, /bg-info-soft[^>]*text-info-strong/);
  assert.ok(withDraft.includes("Saved in Ideas with the Explorer&#x27;s summary. You can still create the mission from here."));
  assert.match(withDraft, /<a[^>]*href="\/ideas\/i1"[^>]*>Open idea →<\/a>/);
  assert.ok(!withDraft.includes("Keep as idea"));
  button(withDraft, "Create the mission");
  button(withDraft, "Set aside");
  const without = panel({ ideaHref: "/ideas/i1" });
  assert.ok(!without.includes("Keep as idea"));
  button(without, "Draft the mission");
});

test("converted: one banner replaces the panel; set aside: nothing", () => {
  const html = panel({ status: "converted", mission: { number: 7 }, ideaHref: "/ideas/i1", draft });
  assert.equal(html.split("Converted to Mission #7").length, 2);
  assert.match(html, /bg-accent-soft/);
  assert.ok(html.includes("The Product Owner is refining it; follow it on its mission page."));
  assert.match(html, /<a[^>]*href="\/projects\/demo\/missions\/7"[^>]*>Open mission →<\/a>/);
  assert.ok(!html.includes('id="decision"') && !html.includes("Keep as idea"));
  assert.equal(panel({ status: "archived" }), "");
});

test("the direction field is labelled, empty, without placeholder, counter or length cap", () => {
  const html = render(
    <DecisionActions>
      <DirectionField />
      {decisions()}
    </DecisionActions>,
  );
  const field = /<textarea[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(field, "a textarea is rendered");
  assert.doesNotMatch(field, /placeholder=|maxLength=|maxlength=/);
  assert.match(html, /<label[^>]*>Direction for the Explorer/);
  const id = /id="([^"]+)"/.exec(field)?.[1];
  assert.ok(id && html.includes(`for="${id}"`), "the label points at the field");
  assert.match(html, /<textarea[^>]*><\/textarea>/, "starts empty");
});

test("a set-aside exploration shows a banner, with the reopen action it is given", () => {
  const html = render(
    <ExplorationStateBanner status="archived" missionHref="/x">
      <button>Reopen</button>
    </ExplorationStateBanner>,
  );
  assert.match(html, /role="status"/);
  assert.ok(html.includes("Set aside."));
  assert.ok(html.includes("Reopen"));
});

/** Mission #278: an exploration nothing was built from can be deleted for good, behind a confirmation; a linked one says why not. */

test("a deletable exploration offers a danger 'Delete' that names it and lists what goes before 'Delete permanently'", () => {
  const html = render(<DeleteExplorationDialog action={action} number={12} title="Dark mode" messages={4} images={2} />);
  assert.ok(button(html, "Delete").includes(buttonClass("danger", "sm")));
  assert.ok(html.includes("Delete exploration?"));
  assert.ok(html.includes("Exploration #12 · Dark mode"));
  assert.ok(html.includes("its conversation (4 messages)"));
  assert.ok(html.includes("2 attached images, deleted from storage."));
  assert.ok(html.includes("There is no undo"));
  assert.ok(button(html, "Delete permanently").includes('type="submit"'));
  assert.ok(!html.includes("Can’t delete"));
});

test("a deletable exploration without images says none is attached, in the singular for one message", () => {
  const html = render(<DeleteExplorationDialog action={action} number={3} messages={1} images={0} />);
  assert.ok(html.includes("Exploration #3</strong>"));
  assert.ok(html.includes("its conversation (1 message)"));
  assert.ok(html.includes("no image: none is attached."));
});

test("an exploration linked to a mission or a kept idea has no 'Delete': the dialog explains the refusal and confirms nothing", () => {
  const refusal = "Exploration #5 already became Mission #9; it cannot be deleted";
  const html = render(<DeleteExplorationDialog action={action} number={5} title="Export" messages={2} images={1} refusal={refusal} />);
  assert.ok(button(html, "Can’t delete").includes(buttonClass("secondary", "sm")));
  assert.ok(!/<button[^>]*>Delete<\/button>/.test(html), "no Delete trigger");
  assert.ok(!html.includes("Delete permanently"));
  assert.ok(!html.includes('type="submit"'), "nothing to submit");
  assert.ok(html.includes("This exploration cannot be deleted"));
  assert.ok(html.includes(`${refusal}.`));
  assert.ok(button(html, "Close"));
});

test("a converted exploration shows 'Converted to Mission #N' with an 'Open mission →' link", () => {
  const html = render(<ExplorationStateBanner status="converted" mission={{ number: 7 }} missionHref="/projects/demo/missions/7" />);
  assert.ok(html.includes("Converted to Mission #7"));
  assert.match(html, /<a[^>]*href="\/projects\/demo\/missions\/7"[^>]*>Open mission →<\/a>/);
});

test("an open exploration shows no banner", () => {
  assert.equal(render(<ExplorationStateBanner status="open" missionHref="/x" />), "");
});

/** Mission #95: less scrolling on the exploration page. */

const earlier = [<li key="a">old one</li>, <li key="b">old two</li>, <li key="c">old three</li>];

test("the history folds the earlier messages behind a button with their count", () => {
  const html = render(
    <CollapsibleHistory earlier={earlier} count={3}>
      <li>recent</li>
    </CollapsibleHistory>,
  );
  assert.ok(html.includes("Show 3 earlier messages"));
  assert.ok(html.includes("recent"));
  assert.ok(!html.includes("old one"));
});

test("the history shows the earlier messages once expanded, and no button", () => {
  const html = render(
    <CollapsibleHistory earlier={earlier} count={3} defaultExpanded>
      <li>recent</li>
    </CollapsibleHistory>,
  );
  assert.ok(html.includes("old one") && html.includes("old three") && html.includes("recent"));
  assert.ok(!html.includes("Voir"));
});

test("a short history has no button", () => {
  const html = render(
    <CollapsibleHistory earlier={[]} count={0}>
      <li>recent</li>
    </CollapsibleHistory>,
  );
  assert.ok(!html.includes("Voir"));
});

/** Mission #113: the view opens on the latest message, and a button brings the owner back to it. */

test("the scroll is smooth, and instant under prefers-reduced-motion", () => {
  assert.equal(scrollBehavior(false), "smooth");
  assert.equal(scrollBehavior(true), "auto");
});

test("the end marker is watched with a one screen-height margin, and the button follows it", () => {
  let callback: (entries: { isIntersecting: boolean }[]) => void = () => {};
  let options: IntersectionObserverInit | undefined;
  let observed: Element | undefined;
  let disconnected = false;
  class FakeObserver {
    constructor(cb: typeof callback, init?: IntersectionObserverInit) {
      callback = cb;
      options = init;
    }
    observe(element: Element) {
      observed = element;
    }
    disconnect() {
      disconnected = true;
    }
  }
  const end = {} as Element;
  const seen: boolean[] = [];
  const view = { innerHeight: 640, addEventListener() {}, removeEventListener() {} };
  const stop = watchConversationEnd(end, (near) => seen.push(near), FakeObserver as unknown as typeof IntersectionObserver, view);
  assert.equal(observed, end);
  assert.equal(options?.rootMargin, "0px 0px 640px 0px");
  callback([{ isIntersecting: false }]);
  callback([{ isIntersecting: true }]);
  assert.deepEqual(seen, [false, true]);
  stop();
  assert.ok(disconnected);
});

test("a scrolling root and a pixel threshold replace the window and the screen-height margin", () => {
  let options: IntersectionObserverInit | undefined;
  class FakeObserver {
    constructor(_cb: unknown, init?: IntersectionObserverInit) {
      options = init;
    }
    observe() {}
    disconnect() {}
  }
  const root = {} as Element;
  const view = { innerHeight: 640, addEventListener() {}, removeEventListener() {} };
  watchConversationEnd({} as Element, () => {}, FakeObserver as unknown as typeof IntersectionObserver, view, { root, threshold: FOLLOW_THRESHOLD_PX })();
  assert.equal(FOLLOW_THRESHOLD_PX, 100);
  assert.equal(options?.root, root);
  assert.equal(options?.rootMargin, "0px 0px 100px 0px");
});

test("the jump button is hidden until the owner has scrolled away from the end", () => {
  const html = render(<JumpToLatest hasMessages />);
  assert.ok(!html.includes("Jump to latest"));
});

test("the files read are in a closed <details> summarised 'Read: N files'", () => {
  const html = render(<ReadFiles files={["a.ts", "b.ts"]} />);
  assert.match(html, /^<details(?![^>]*\sopen)/);
  assert.match(html, /<summary[^>]*>Read: 2 files<\/summary>/);
  assert.ok(html.includes("a.ts") && html.includes("b.ts"));
  assert.match(render(<ReadFiles files={["a.ts"]} />), /Read: 1 file</);
});

test("a diagnosis's blocker dossier is shown as plain text in a closed <details>, with the sections cut to fit", () => {
  const diagnosis = {
    missionNumber: 215,
    pullRequest: { number: 543, headSha: "abcdef0123", baseBranch: "main" },
    dossier: "## Blocage\n> <b>not markup</b>",
    sections: [
      { key: "diff", title: "Diff de la PR", chars: 40_000, omitted: 12 },
      { key: "spec", title: "Spécification", chars: 300, omitted: 0 },
    ],
  };
  const html = render(<DiagnosisDossier diagnosis={diagnosis} missionHref="/projects/kairen/missions/215" />);
  assert.match(html, /^<details(?![^>]*\sopen)/);
  assert.match(html, /<summary[^>]*>Blocker dossier — Mission #215 · PR #543 at abcdef0 · 30 characters<\/summary>/);
  assert.match(html, /<pre[^>]*>## Blocage\n&gt; &lt;b&gt;not markup&lt;\/b&gt;<\/pre>/);
  assert.ok(html.includes("Cut to fit: Diff de la PR (12 omitted)") && !html.includes("Spécification ("));
  assert.ok(html.includes('href="/projects/kairen/missions/215"'));
});

test("the activity and next-action badges read in English", () => {
  assert.match(render(<ExplorationActivityBadge activity="answering" />), /Thinking…/);
  assert.match(render(<ExplorationActivityBadge activity="analysing" />), /Deep analysis…/);
  assert.match(render(<ExplorationActivityBadge activity="failed" />), />Failed</);
  assert.equal(render(<ExplorationActivityBadge activity={undefined} />), "");
  assert.match(render(<ExplorationNextActionBadge nextAction="À vous" />), />Your turn</);
  assert.match(render(<ExplorationNextActionBadge nextAction="Brouillon prêt" />), />Draft ready</);
  assert.match(render(<ExplorationNextActionBadge nextAction="Analyse proposée" />), />Analysis proposed</);
  assert.match(render(<ExplorationNextActionBadge nextAction="Gardée en idée" />), />Saved as idea</);
  assert.equal(render(<ExplorationNextActionBadge nextAction={undefined} />), "");
});

/** Mission #240: Classic mission or Marathon, picked before any panel shows. */

const missionPanel = <section>NEXT-STEP-PANEL</section>;
const marathonPanel = <section>MARATHON-PANEL</section>;

function chooser(path: ExplorationPath | undefined) {
  return render(<PathChooserView path={path} onSelect={() => {}} onChange={() => {}} mission={missionPanel} marathon={marathonPanel} />);
}

test("no path yet: one chooser card with two equal radio cards, and no panel", () => {
  const html = chooser(undefined);
  assert.match(html, /<section id="decision"[^>]*border-2! border-accent!/);
  for (const text of [
    "How do you want to proceed?",
    "Pick a path: nothing has started yet.",
    "Classic mission",
    "A focused feature, reviewed at each step (spec, QA, review).",
    "Specified · tracked step by step",
    "Marathon",
    "A large new piece, built alone by an agent over long runs, validated by CI.",
    "Autonomous · long runs",
    "Select a card to show the next step.",
  ]) {
    assert.ok(html.includes(text), `${text} is shown`);
  }
  assert.match(html, /role="radiogroup"[^>]*grid-cols-1[^"]*sm:grid-cols-2/);
  const radios = html.match(/<input type="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, 2);
  assert.ok(radios.every((radio) => !/checked=""/.test(radio)), "no path is preselected");
  assert.ok(!html.includes("NEXT-STEP-PANEL") && !html.includes("MARATHON-PANEL"));
  assert.ok(!html.includes(">Change</button>"));
  assert.doesNotMatch(html, /[àâçéèêîôûù]/, "no French copy");
});

test("the chooser shows no French copy", () => {
  const html = chooser(undefined) + chooser("mission") + chooser("marathon");
  for (const text of ["Comment avancer", "Choisissez", "Mission classique", "Spécifiée", "Autonome", "Sélectionnez", "Chemin :", "Changer"]) {
    assert.ok(!html.includes(text), `${text} is gone`);
  }
});

test("the existing PathDecision with no draft, plan or brief opens on the full chooser", () => {
  const html = render(<PathDecision mission={missionPanel} marathon={marathonPanel} />);
  assert.ok(html.includes("How do you want to proceed?"));
  assert.ok(!html.includes("NEXT-STEP-PANEL") && !html.includes("MARATHON-PANEL"));
});

test("Classic mission: one line with Change, then the Next step panel only", () => {
  const html = chooser("mission");
  assert.ok(html.includes("Path: <span") && html.includes("Classic mission") && html.includes(">Change</button>"));
  assert.ok(html.includes("NEXT-STEP-PANEL") && !html.includes("MARATHON-PANEL"));
  assert.ok(!html.includes("How do you want to proceed?") && !html.includes('id="decision"'), "the Next step panel carries the anchor");
});

test("Marathon: one line with Change, then the Marathon panel only", () => {
  const html = chooser("marathon");
  assert.match(html, /<div id="decision"[^>]*>.*Marathon.*>Change<\/button>/);
  assert.ok(html.includes("MARATHON-PANEL") && !html.includes("NEXT-STEP-PANEL"));
  assert.ok(!html.includes("How do you want to proceed?"));
});

test("explorationPath lives outside a client module, so the server-rendered exploration page can call it", () => {
  const source = readFileSync(join(process.cwd(), "src/components/control/exploration-path.ts"), "utf8");
  assert.doesNotMatch(source, /^\s*["']use client["']/m);
});

test("an existing draft, plan or brief preselects its path, the most recent one winning", () => {
  assert.equal(explorationPath({}), undefined);
  assert.equal(explorationPath({ draft: { at: "2026-01-01" } }), "mission");
  assert.equal(explorationPath({ plan: { at: "2026-01-01" } }), "mission");
  assert.equal(explorationPath({ marathon: { at: "2026-01-01" } }), "marathon");
  assert.equal(explorationPath({ draft: { at: "2026-01-02" }, marathon: { at: "2026-01-01" } }), "mission");
  assert.equal(explorationPath({ plan: { at: "2026-01-01" }, marathon: { at: "2026-01-02" } }), "marathon");
  const preselected = render(<PathDecision path="marathon" mission={missionPanel} marathon={marathonPanel} />);
  assert.ok(preselected.includes("MARATHON-PANEL") && preselected.includes(">Change</button>") && !preselected.includes("How do you want to proceed?"));
});

test("selecting, then Change, reopens the chooser; a new pick replaces the existing path", () => {
  const start: PathChoice = { choosing: false };
  assert.equal(resolvedPath(undefined, start), undefined);
  const picked = choosePath(start, { type: "select", path: "mission" });
  assert.equal(resolvedPath(undefined, picked), "mission");
  const reopened = choosePath(picked, { type: "change" });
  assert.equal(resolvedPath(undefined, reopened), undefined, "Change shows the two cards again");
  assert.equal(resolvedPath(undefined, choosePath(reopened, { type: "select", path: "marathon" })), "marathon");
  assert.equal(resolvedPath("mission", start), "mission");
  assert.equal(resolvedPath("mission", choosePath(start, { type: "change" })), undefined);
  assert.equal(resolvedPath("mission", choosePath(choosePath(start, { type: "change" }), { type: "select", path: "marathon" })), "marathon");
});

test("Change and the cards call only the handlers they are given: no server action", () => {
  const html = chooser(undefined);
  assert.ok(!html.includes("<form"), "the chooser submits nothing");
  assert.ok(!chooser("mission").includes("<form") && !chooser("marathon").includes("<form"));
});

test("the Next step panel folds the MVP plan into a closed disclosure, open when a plan exists", () => {
  const closed = panel({ plan: <section>MVP-PLAN-PANEL</section> });
  assert.match(closed, /<details(?![^>]*\sopen)[^>]*><summary[^>]*>▸ Split into several missions \(MVP plan\)<\/summary><div class="mt-3"><section>MVP-PLAN-PANEL<\/section>/);
  assert.match(panel({ plan: <section>MVP-PLAN-PANEL</section>, planOpen: true }), /<details open=""[^>]*><summary[^>]*>▸ Split into several missions/);
  assert.ok(!panel().includes("Split into several missions"), "without a plan panel, the Next step panel is unchanged");
});
