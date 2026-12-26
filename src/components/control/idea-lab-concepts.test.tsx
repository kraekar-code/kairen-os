import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MISSING_REASON } from "@/lib/idea-lab/concepts";
import type { StoredConcept } from "@/lib/idea-lab/synthesis-store";
import type { ActionState } from "./action-state";
import { submitConceptDecision } from "./concept-decision-form";
import { IdeaLabConcepts } from "./idea-lab-concepts";

function stored(id: string, title: string, overrides: Partial<StoredConcept> = {}): StoredConcept {
  return {
    id,
    synthesisId: "s1",
    title,
    one_liner: `${title}: un agent qui répond aux clientes.`,
    problem: "Les vendeuses perdent du temps sur les questions simples.",
    target: "Les boutiques de luxe indépendantes.",
    value_prop: "Une réponse en dix secondes, dans le ton de la maison.",
    type: "service",
    mvp_scope: "Un agent WhatsApp branché sur le catalogue.",
    monetization: "Forfait mensuel par boutique.",
    competitors: ["Zendesk", "Gorgias"],
    scores: { personal_interest: 5, solo_feasibility: 4, time_to_first_euro: 3, market_size: 2, differentiation: 1, skills_synergy: 5 },
    source_inspiration_ids: ["insp-a", "insp-b"],
    status: "new",
    decisionReason: null,
    decidedAt: null,
    projectId: null,
    createdAt: "2026-10-11T18:30:00.000Z",
    ...overrides,
  };
}

const noop = async (): Promise<ActionState> => ({ ok: true });

test("each concept card shows title, one-liner, problem, target, value proposition, type, MVP, monetization, competitors, the six scores and its source inspirations, in the order given", () => {
  const concepts = [stored("c1", "Concierge IA"), stored("c2", "Audit Salesforce", { type: "saas", status: "rejected", decisionReason: "trop concurrentiel", decidedAt: "2026-10-12T08:00:00.000Z" })];
  const html = renderToStaticMarkup(<IdeaLabConcepts concepts={concepts} sourceLabels={{ "insp-a": "Un agent qui trie les emails" }} decide={() => noop} now={Date.parse("2026-10-12T09:00:00.000Z")} />);
  assert.ok(html.indexOf("Concierge IA") < html.indexOf("Audit Salesforce"));
  for (const text of [
    "Concierge IA: un agent qui répond aux clientes.",
    "Les vendeuses perdent du temps sur les questions simples.",
    "Les boutiques de luxe indépendantes.",
    "Une réponse en dix secondes, dans le ton de la maison.",
    "Un agent WhatsApp branché sur le catalogue.",
    "Forfait mensuel par boutique.",
    "Zendesk, Gorgias",
    ">Service<",
    ">SaaS<",
    ">Value proposition<",
    ">MVP<",
    ">Monetization<",
    ">Competitors<",
  ]) {
    assert.ok(html.includes(text), `missing ${text}`);
  }
  for (const label of ["Personal interest", "Solo feasibility", "Time to first euro", "Market size", "Differentiation", "Skills synergy"]) assert.ok(html.includes(label), `missing score ${label}`);
  assert.match(html, />Personal interest<\/span><span[^>]*>5\/5</);
  assert.match(html, />Differentiation<\/span><span[^>]*>1\/5</);
  assert.match(html, /href="\/idea-lab\/insp-a"[^>]*>Un agent qui trie les emails</);
  assert.match(html, /href="\/idea-lab\/insp-b"[^>]*>Inspiration 2</);
  // The decided one shows its decision and reason.
  assert.match(html, />Rejeté</);
  assert.match(html, /trop concurrentiel/);
  // Go, Plus tard and Rejeté under a reason field, on every card.
  assert.equal(html.match(/name="reason"/g)?.length, 2);
  assert.equal(html.match(/value="go"[^>]*name="status">Go</g)?.length, 2);
  assert.equal(html.match(/value="later"[^>]*name="status">Plus tard</g)?.length, 2);
  assert.equal(html.match(/value="rejected"[^>]*name="status">Rejeté</g)?.length, 2);
});

test("with launching on, only a Go concept not launched yet shows 'Lancer comme projet'; a launched one links to its project instead", () => {
  const concepts = [
    stored("c-new", "Nouveau"),
    stored("c-go", "Lançable", { status: "go", decidedAt: "2026-10-12T08:00:00.000Z", decisionReason: "oui" }),
    stored("c-later", "Plus tard", { status: "later", decidedAt: "2026-10-12T08:00:00.000Z", decisionReason: "pas maintenant" }),
    stored("c-rejected", "Rejeté", { status: "rejected", decidedAt: "2026-10-12T08:00:00.000Z", decisionReason: "non" }),
    stored("c-launched", "Lancé", { status: "go", decidedAt: "2026-10-12T08:00:00.000Z", decisionReason: "oui", projectId: "p1" }),
  ];
  const launched: string[] = [];
  const html = renderToStaticMarkup(
    <IdeaLabConcepts concepts={concepts} sourceLabels={{}} decide={() => noop} launch={(id) => async () => (launched.push(id), { ok: true })} projectHrefs={{ p1: "/projects/lance" }} now={0} />,
  );
  assert.equal(html.match(/Lancer comme projet/g)?.length, 1);
  const card = (id: string) => html.slice(html.indexOf(`id="concept-${id}"`), html.indexOf("</article>", html.indexOf(`id="concept-${id}"`)));
  assert.match(card("c-go"), /Lancer comme projet/);
  assert.doesNotMatch(card("c-launched"), /Lancer comme projet/);
  assert.match(card("c-launched"), /href="\/projects\/lance"[^>]*>Open project/);
  assert.deepEqual(launched, []);
});

test("with launching off (no launch action), no card shows 'Lancer comme projet'", () => {
  const html = renderToStaticMarkup(<IdeaLabConcepts concepts={[stored("c-go", "Lançable", { status: "go" })]} sourceLabels={{}} decide={() => noop} now={0} />);
  assert.doesNotMatch(html, /Lancer comme projet/);
});

test("without a concept, the screen says so", () => {
  assert.match(renderToStaticMarkup(<IdeaLabConcepts concepts={[]} sourceLabels={{}} decide={() => noop} now={0} />), /No concept yet/);
});

test("Go without a reason shows the error and does not call the action; with one, the action gets the decision and the reason", async () => {
  const calls: FormData[] = [];
  const action = async (_state: ActionState, form: FormData): Promise<ActionState> => {
    calls.push(form);
    return { ok: true, message: "Go: Concierge IA" };
  };
  const empty = new FormData();
  empty.set("status", "go");
  empty.set("reason", "  ");
  assert.deepEqual(await submitConceptDecision(action, {}, empty), { error: MISSING_REASON, field: "reason" });
  assert.equal(calls.length, 0);

  const filled = new FormData();
  filled.set("status", "go");
  filled.set("reason", "Je connais le marché");
  assert.deepEqual(await submitConceptDecision(action, {}, filled), { ok: true, message: "Go: Concierge IA" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].get("status"), "go");
  assert.equal(calls[0].get("reason"), "Je connais le marché");
});

test("the Concepts screen is reachable from /idea-lab and, like the other app pages, behind sign-in", () => {
  assert.ok(existsSync("src/app/(app)/idea-lab/concepts/page.tsx"));
  assert.match(readFileSync("src/app/(app)/idea-lab/page.tsx", "utf8"), /href="\/idea-lab\/concepts"/);
  // Under the (app) layout, which redirects a signed-out visitor to /login, and matched by the sign-in proxy.
  assert.match(readFileSync("src/app/(app)/layout.tsx", "utf8"), /if \(!user\) redirect\("\/login"\)/);
  const matcher = readFileSync("src/proxy.ts", "utf8").match(/matcher: \[([^\]]*)\]/)?.[1] ?? "";
  assert.match(matcher, /"\/idea-lab\/:path\*"/);
  // The decision action authenticates first: signed out, it redirects to /login and saves nothing.
  const impl = readFileSync("src/app/(app)/actions-impl/ideas.ts", "utf8");
  assert.match(impl, /export async function decideConceptAction\([^)]*\): Promise<ActionState> \{\n\s+await ownerId\(\);/);
});
