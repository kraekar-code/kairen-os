import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { filterExplorations, type ExplorationRow } from "./exploration-filters";
import { ExplorationList } from "./exploration-list";

const row = (number: number, overrides: Partial<ExplorationRow> = {}): ExplorationRow => ({
  id: `e${number}`,
  number,
  title: `Question ${number}`,
  status: "open",
  updatedAt: new Date(0).toISOString(),
  questions: 1,
  href: `/projects/snapnotes/explore/${number}`,
  ...overrides,
});

const ROWS = [
  row(1, { nextAction: "À vous", title: "Étendre l'API" }),
  row(2, { nextAction: "Brouillon prêt" }),
  row(3, { status: "converted", title: "Pricing page" }),
  row(4, { status: "archived", nextAction: "Gardée en idée" }),
];

const numbers = (rows: ExplorationRow[]) => rows.map((item) => item.number);

test("each tab keeps only its explorations", () => {
  assert.deepEqual(numbers(filterExplorations(ROWS, "open", "")), [1, 2]);
  assert.deepEqual(numbers(filterExplorations(ROWS, "yours", "")), [1]);
  assert.deepEqual(numbers(filterExplorations(ROWS, "converted", "")), [3]);
  assert.deepEqual(numbers(filterExplorations(ROWS, "archived", "")), [4]);
});

test("the search narrows by title, ignoring case and accents, inside the tab", () => {
  assert.deepEqual(numbers(filterExplorations(ROWS, "open", "etendre")), [1]);
  assert.deepEqual(numbers(filterExplorations(ROWS, "converted", "PRICING")), [3]);
  assert.deepEqual(numbers(filterExplorations(ROWS, "converted", "api")), []);
});

test("the list shows the open ones first, with tabs for the others and no hidden <details>", () => {
  const html = renderToStaticMarkup(<ExplorationList rows={ROWS} now={Date.now()} />);
  assert.doesNotMatch(html, /<details/);
  const tabs = [...html.matchAll(/role="tab"[^>]*>([^<]+) <span/g)].map((match) => match[1]);
  assert.deepEqual(tabs, ["Open", "Mine", "Converted", "Set aside"]);
  for (const label of ["Ouvertes", "À vous", "Converties", "Mises de côté", "Brouillon prêt"]) assert.doesNotMatch(html, new RegExp(label));
  assert.match(html, /Your turn/);
  assert.match(html, /Draft ready/);
  assert.match(html, /Étendre l&#x27;API/);
  assert.doesNotMatch(html, /Pricing page/);
  assert.match(html, /type="search"/);
});
