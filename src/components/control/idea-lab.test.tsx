import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IdeaLabAnalysis, IdeaLabTheme } from "@/lib/idea-lab/analyst";
import { filterLibrary, libraryThemes } from "@/lib/idea-lab/library";
import type { Inspiration, LibraryEntry } from "@/lib/idea-lab/store";
import { IdeaLabLibrary } from "./idea-lab";
import { IdeaLabDetailView } from "./idea-lab-detail";
import { MAIN_NAV } from "./nav-items";

function entry(id: string, receivedAt: string, analysis?: Partial<IdeaLabAnalysis> & { themes?: IdeaLabTheme[] }, inspiration: Partial<Inspiration> = {}): LibraryEntry {
  return {
    inspiration: {
      id,
      sourceUrl: `https://www.instagram.com/reel/${id}/`,
      platform: "instagram",
      userNote: null,
      caption: null,
      author: null,
      status: analysis ? "analyzed" : "received",
      attempts: 0,
      lastError: null,
      receivedAt,
      ...inspiration,
    },
    analysis: analysis
      ? {
          inspiration_id: id,
          transcript: "",
          on_screen_text: "",
          summary: "",
          core_idea: "",
          ai_tech: [],
          themes: [],
          hook_reason: "",
          uncertain: false,
          model: "claude.haiku-4-5",
          created_at: receivedAt,
          ...analysis,
        }
      : null,
  };
}

const ENTRIES = [
  entry("c", "2026-10-03T00:00:00.000Z", { core_idea: "A voice agent that books restaurant tables", themes: ["voice", "ai-agents"] }, { userNote: "pour le resto" }),
  entry("b", "2026-10-02T00:00:00.000Z", { core_idea: "Turn podcasts into short clips", summary: "Clips are cut by a model.", themes: ["video", "content-creation"] }),
  entry("a", "2026-10-01T00:00:00.000Z", undefined, { userNote: "Idée de génie pour les emails" }),
];

const ids = (entries: LibraryEntry[]) => entries.map((item) => item.inspiration.id);

test("a word present in one core idea keeps only that inspiration; summary and note are searched too, case and accents aside", () => {
  assert.deepEqual(ids(filterLibrary(ENTRIES, "restaurant", "")), ["c"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "PODCASTS", "")), ["b"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "model", "")), ["b"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "idee de genie", "")), ["a"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "  ", "")), ["c", "b", "a"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "nothing-like-this", "")), []);
});

test("a theme keeps only the inspirations carrying it, and combines with the search", () => {
  assert.deepEqual(ids(filterLibrary(ENTRIES, "", "video")), ["b"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "", "ai-agents")), ["c"]);
  assert.deepEqual(ids(filterLibrary(ENTRIES, "podcasts", "voice")), []);
  assert.deepEqual(libraryThemes(ENTRIES), ["ai-agents", "content-creation", "video", "voice"]);
});

test("the library lists the inspirations in the order given (newest first) with status, core idea, themes and note, each linking to its detail", () => {
  const html = renderToStaticMarkup(<IdeaLabLibrary entries={ENTRIES} now={Date.parse("2026-10-04T00:00:00.000Z")} />);
  const links = [...html.matchAll(/href="\/idea-lab\/([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, ["c", "b", "a"]);
  assert.match(html, /A voice agent that books restaurant tables/);
  assert.match(html, /pour le resto/);
  assert.match(html, />Analyzed</);
  assert.match(html, />Received</);
  assert.match(html, />Not analyzed yet</);
  assert.match(html, />content-creation</);
  assert.match(html, /type="search"/);
  assert.match(html, /<option value="video">video<\/option>/);
});

test("the library starts filtered by search or theme, and says when nothing matches", () => {
  const searched = renderToStaticMarkup(<IdeaLabLibrary entries={ENTRIES} now={0} initialSearch="restaurant" />);
  assert.deepEqual([...searched.matchAll(/href="\/idea-lab\/([^"]+)"/g)].map((match) => match[1]), ["c"]);
  const themed = renderToStaticMarkup(<IdeaLabLibrary entries={ENTRIES} now={0} initialTheme="video" />);
  assert.deepEqual([...themed.matchAll(/href="\/idea-lab\/([^"]+)"/g)].map((match) => match[1]), ["b"]);
  assert.match(renderToStaticMarkup(<IdeaLabLibrary entries={ENTRIES} now={0} initialSearch="zzz" />), /No inspiration matches these filters/);
  assert.match(renderToStaticMarkup(<IdeaLabLibrary entries={[]} now={0} />), /No inspiration yet/);
});

test("the detail shows the summary, transcript, AI tech, hook reason and the original link", () => {
  const detail = entry(
    "d",
    "2026-10-03T00:00:00.000Z",
    { core_idea: "Sort emails with an agent", summary: "An agent sorts the inbox.", transcript: "Voici comment mon agent trie mes emails.", ai_tech: ["GPT", "n8n"], hook_reason: "Shows the inbox emptying live.", themes: ["automation"] },
    { userNote: "à tester" },
  );
  const html = renderToStaticMarkup(<IdeaLabDetailView entry={detail} now={Date.parse("2026-10-04T00:00:00.000Z")} />);
  assert.match(html, /An agent sorts the inbox\./);
  assert.match(html, /Voici comment mon agent trie mes emails\./);
  assert.match(html, /<li>GPT<\/li><li>n8n<\/li>/);
  assert.match(html, /Shows the inbox emptying live\./);
  assert.match(html, /href="https:\/\/www.instagram.com\/reel\/d\/"[^>]*target="_blank"/);
  assert.match(html, /à tester/);
  assert.match(html, /href="\/idea-lab"/);
});

test("Idea Lab is in the main navigation and, like the other app pages, behind sign-in", () => {
  assert.ok(MAIN_NAV.some((item) => item.href === "/idea-lab" && item.label === "Idea Lab"));
  // Under the (app) layout, which redirects a signed-out visitor to /login, and matched by the sign-in proxy.
  assert.ok(existsSync("src/app/(app)/idea-lab/page.tsx"));
  assert.ok(existsSync("src/app/(app)/idea-lab/[id]/page.tsx"));
  assert.match(readFileSync("src/app/(app)/layout.tsx", "utf8"), /if \(!user\) redirect\("\/login"\)/);
  const matcher = readFileSync("src/proxy.ts", "utf8").match(/matcher: \[([^\]]*)\]/)?.[1] ?? "";
  assert.match(matcher, /"\/idea-lab"/);
  assert.match(matcher, /"\/idea-lab\/:path\*"/);
});
