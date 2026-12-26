import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { MobileNav, SidebarNav } from "./navigation";
import { SettingsPanel, SettingsShell } from "./settings-sidebar";
import { CardHeader, PageHeader } from "./ui";
import { ideaLabEnabled, ideaLabLaunchEnabled, isFeatureBeta, isFeatureEnabled } from "@/lib/feature-flags";
import { processIdeaLabResponse } from "@/lib/idea-lab/processor";
import { synthesizeIdeaLabResponse } from "@/lib/idea-lab/synthesis";
import { readFileSync } from "node:fs";
import { PathChooserView } from "./explore";
import { LaunchedMessage, launchStepViews, LaunchStepMessage } from "./project-launch-flow";

const BADGE = />Beta<\/span>/;

test("a feature is in beta only when its flag's own file says so with true", () => {
  assert.equal(isFeatureBeta("x", () => ({ beta: true })), true);
  for (const file of [{ beta: "true" }, { beta: false }, {}, null]) assert.equal(isFeatureBeta("x", () => file), false);
  assert.equal(isFeatureBeta("no-such-flag"), false);
});

test("the environment turns a beta feature on without taking its badge away", () => {
  const file = () => ({ enabled: false, beta: true });
  assert.equal(isFeatureEnabled("saas-launch", {}, file), false);
  assert.equal(isFeatureEnabled("saas-launch", { FEATURE_FLAG_SAAS_LAUNCH: "true" }, file), true);
  assert.equal(isFeatureBeta("saas-launch", file), true);
});

test("Idea Lab's launch is off wherever Idea Lab is off", () => {
  assert.equal(ideaLabEnabled({ FEATURE_FLAG_IDEA_LAB: "false" }), false);
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB: "false", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), false);
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), true);
});

for (const [name, respond] of [["analysis", processIdeaLabResponse], ["synthesis", synthesizeIdeaLabResponse]] as const) {
  test(`Idea Lab's scheduled ${name}, while it is off, resolves nothing and still asks for the secret`, async () => {
    const deps = () => assert.fail("nothing is resolved");
    assert.equal((await respond(deps, "secret", null, undefined, false)).status, 401);
    const response = await respond(deps, "secret", "Bearer secret", undefined, false);
    assert.deepEqual([response.status, await response.json()], [200, { status: "disabled" }]);
  });
}

test("every Idea Lab page checks the flag before it reads anything, and marks the beta", () => {
  for (const page of ["page.tsx", "concepts/page.tsx", "settings/page.tsx", "[id]/page.tsx"]) {
    const source = readFileSync(`src/app/(app)/idea-lab/${page}`, "utf8");
    assert.match(source, /export default async function [^\n]*\{\n  if \(!ideaLabEnabled\(\)\) notFound\(\);/, page);
    assert.match(source, /beta=\{isFeatureBeta\(IDEA_LAB_FLAG\)\}/, page);
  }
});

test("the path chooser marks only the marathon, only in beta", () => {
  const html = (beta?: boolean) => renderToStaticMarkup(<PathChooserView onSelect={() => {}} onChange={() => {}} mission={null} marathon={null} marathonBeta={beta} />);
  assert.doesNotMatch(html(), BADGE);
  assert.match(html(true), /Marathon<span[^>]*>Beta<\/span>/);
  assert.equal(html(true).match(new RegExp(BADGE, "g"))?.length, 1);
});

test("without marathons, a project's launch names none and links to the MVP's exploration", () => {
  const launch = { status: "launched" as const, repository: "acme/notes", updatedAt: "2026-12-24T10:00:00.000Z", state: { completed: [], project: { id: "p", slug: "notes" }, exploration: { number: 1 }, withoutMarathon: true as const } };
  const views = launchStepViews(launch);
  assert.deepEqual(views.map((view) => view.step), ["create_project", "create_repo", "provision", "write_marathon_brief", "add_ideas"]);
  const html = renderToStaticMarkup(<>{views.map((view) => <LaunchStepMessage key={view.step} view={view} />)}<LaunchedMessage name="Notes" slug="notes" mvpExploration={1} /></>);
  assert.doesNotMatch(html, /marathon(?!_brief)/i);
  assert.match(html, /href="\/projects\/notes\/explore\/1"/);
});

for (const [name, Nav] of [["sidebar", SidebarNav], ["mobile navigation", MobileNav]] as const) {
  test(`the ${name} leaves a hidden feature out, and marks one in beta`, () => {
    const render = (features?: { hidden?: string[]; beta?: string[] }) => renderToStaticMarkup(<PathnameContext.Provider value="/"><Nav projects={[]} features={features} /></PathnameContext.Provider>);
    assert.match(render(), /href="\/idea-lab"/);
    assert.doesNotMatch(render(), BADGE);
    const hidden = render({ hidden: ["/idea-lab"], beta: ["/idea-lab"] });
    assert.doesNotMatch(hidden, /idea-lab/);
    assert.doesNotMatch(hidden, BADGE);
    assert.match(hidden, /href="\/agents"/);
    assert.equal(render({ beta: ["/idea-lab"] }).match(new RegExp(BADGE, "g"))?.length, 1);
  });
}

test("page and card headers show the badge only in beta", () => {
  assert.match(renderToStaticMarkup(<PageHeader title="Concepts" beta />), BADGE);
  assert.match(renderToStaticMarkup(<CardHeader title="SaaS launch" beta />), BADGE);
  assert.doesNotMatch(renderToStaticMarkup(<><PageHeader title="Concepts" /><CardHeader title="SaaS launch" /></>), BADGE);
});

test("without the SaaS launch, the project settings call its category Business and keep its fields", () => {
  const shell = (saasLaunch?: boolean) => renderToStaticMarkup(<SettingsShell saasLaunch={saasLaunch} initialCategory="saas"><SettingsPanel category="saas">Stage</SettingsPanel></SettingsShell>);
  assert.match(shell(), /SaaS &amp; business/);
  assert.doesNotMatch(shell(false), /SaaS/);
  assert.match(shell(false), />Business</);
  assert.match(shell(false), /Stage/);
});
