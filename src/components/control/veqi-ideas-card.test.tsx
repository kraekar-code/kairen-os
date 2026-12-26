import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IdeaSession, IdeaSessionMessage } from "@/lib/control-plane/domain/types";
import { ideaSessionHref, launchedSessionRows, LATEST_VEQI_CHARS, NEW_IDEA_WITH_VEQI_HREF, veqiExcerpt } from "@/lib/control-plane/idea-sessions";
import { VeqiIdeasCard } from "./veqi-ideas-card";

const NOW = Date.parse("2026-10-16T12:00:00.000Z");

function message(author: IdeaSessionMessage["author"], content: string, createdAt: string): IdeaSessionMessage {
  return { id: `${author}-${createdAt}`, author, content, createdAt };
}

function session(id: string, status: IdeaSession["status"], messages: IdeaSessionMessage[], updatedAt = "2026-10-16T11:00:00.000Z"): IdeaSession {
  return { id, ownerId: "owner-1", title: `Idea ${id}`, messages, status, createdAt: "2026-10-15T09:00:00.000Z", updatedAt };
}

test("the dashboard shows the 'New idea with Veqi' card above the project list", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/(dashboard)/page.tsx"), "utf8");
  const card = page.indexOf("<VeqiIdeasCard");
  const projects = page.indexOf('title="Projects"');
  assert.ok(card > 0, "the card is on the dashboard");
  assert.ok(projects > card, "above the projects");
  assert.ok(page.indexOf("<AiFactory") > card, "and above the AI Factory: it is the way in");
});

test("a launched session shows Veqi's latest message, as plain text, and links to its thread", () => {
  const rows = launchedSessionRows([
    session("open", "en_cours", [message("ren", "Une question ?", "2026-10-16T10:00:00.000Z")]),
    session("launched", "lancée", [
      message("ren", "Launching.", "2026-10-16T09:00:00.000Z"),
      message("human", "Où en est le login ?", "2026-10-16T10:00:00.000Z"),
      message("ren", "Milestone merged: **Login** (Mission #3), in [PR #42](https://github.com/acme/notes/pull/42).", "2026-10-16T11:30:00.000Z"),
    ]),
    session("silent", "lancée", [], "2026-10-16T08:00:00.000Z"),
  ]);
  assert.deepEqual(rows.map((row) => row.id), ["launched", "silent"], "launched sessions only, most recent first");
  assert.deepEqual(rows[0].latestVeqi, { text: "Milestone merged: Login (Mission #3), in PR #42.", createdAt: "2026-10-16T11:30:00.000Z" });
  assert.equal(rows[0].href, ideaSessionHref("launched"));

  const html = renderToStaticMarkup(<VeqiIdeasCard sessions={rows} now={NOW} />);
  assert.match(html, /New idea with Veqi/);
  assert.ok(html.includes(`href="${NEW_IDEA_WITH_VEQI_HREF}"`), "the button opens a new conversation");
  assert.ok(html.includes("Milestone merged: Login (Mission #3), in PR #42."));
  assert.ok(html.includes(`href="${ideaSessionHref("launched")}"`), "the row opens the session's thread");
  assert.match(html, /No message from Veqi yet\./);
});

test("Veqi's excerpt is cut to its length", () => {
  const excerpt = veqiExcerpt("x".repeat(LATEST_VEQI_CHARS + 20));
  assert.equal(excerpt.length, LATEST_VEQI_CHARS);
  assert.ok(excerpt.endsWith("…"));
});

test("with no launched session the card still offers a new conversation", () => {
  const html = renderToStaticMarkup(<VeqiIdeasCard sessions={[]} now={NOW} />);
  assert.ok(html.includes(`href="${NEW_IDEA_WITH_VEQI_HREF}"`));
  assert.ok(!html.includes("Launched with Veqi"));
});
