import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runAssistantTool, type AssistantToolService } from "./assistant";
import type { GitHubFile, GitHubPort } from "./github/port";
import { readFileRange, REPOSITORY_FILE_CACHE_MS, REPOSITORY_FILE_LIMITS, repositoryFileCache, searchFile } from "./repository-file";

const LONG = Array.from({ length: 3000 }, (_, index) => `line ${index + 1}: const value${index} = "${"x".repeat(index % 50)}";`).join("\n");

/** A service whose repository holds `files` on `main`, counting the GitHub fetches. */
function repository(files: Record<string, string> | undefined) {
  const fetches: Array<{ path: string; ref: string }> = [];
  const github = {
    async getFile(path: string, ref: string): Promise<GitHubFile | undefined> {
      fetches.push({ path, ref });
      const content = ref === "main" ? files?.[path] : undefined;
      return content === undefined ? undefined : { content, sha: "abc" };
    },
  } as unknown as GitHubPort;
  const service = { repositoryReader: async () => (files ? { github, branch: "main", repository: "acme/snapnotes" } : undefined) } as unknown as AssistantToolService;
  return { service, fetches };
}

type Read = { status?: string; content: string; totalLines: number; truncated?: boolean; returnedRange?: { startLine: number; endLine: number }; nextRange?: { startLine: number; endLine: number }; message?: string };

async function read(service: AssistantToolService, args: Record<string, unknown>, files = repositoryFileCache()): Promise<Read> {
  return (await runAssistantTool(service, "owner", "snapnotes", "read_repository_file", args, undefined, undefined, undefined, files)) as Read;
}

test("a short file comes back whole, with no truncation marker", async () => {
  const { service } = repository({ "README.md": "# Snapnotes\n\nA voice app.\n" });
  const result = await read(service, { path: "README.md" });
  assert.deepEqual(result, { path: "README.md", ref: "main", totalLines: 3, content: "# Snapnotes\n\nA voice app.\n" });
});

test("a long file read with no range comes back from its start, truncated, with its total lines and the next range", async () => {
  const { service } = repository({ "src/long.ts": LONG });
  const result = await read(service, { path: "src/long.ts" });
  assert.equal(result.truncated, true);
  assert.equal(result.totalLines, 3000);
  assert.equal(result.returnedRange?.startLine, 1);
  assert.ok(result.content.startsWith("line 1: "));
  const end = result.returnedRange!.endLine;
  assert.equal(result.content, LONG.split("\n").slice(0, end).join("\n"));
  assert.deepEqual(result.nextRange, { startLine: end + 1, endLine: Math.min(3000, end + REPOSITORY_FILE_LIMITS.lines) });
});

test("a line range comes back exactly; a range outside the file is an out_of_range status", async () => {
  const { service } = repository({ "src/long.ts": LONG });
  const result = await read(service, { path: "src/long.ts", start_line: 10, end_line: 14 });
  assert.equal(result.content, LONG.split("\n").slice(9, 14).join("\n"));
  assert.deepEqual(result.returnedRange, { startLine: 10, endLine: 14 });
  assert.deepEqual(result.nextRange, { startLine: 15, endLine: 414 });
  // An end past the last line stops there, with nothing to read next.
  const tail = await read(service, { path: "src/long.ts", start_line: 2999, end_line: 5000 });
  assert.deepEqual([tail.content, tail.returnedRange, tail.nextRange, tail.truncated], [LONG.split("\n").slice(2998).join("\n"), { startLine: 2999, endLine: 3000 }, undefined, false]);
  for (const range of [{ start_line: 3001 }, { start_line: 0 }, { start_line: 20, end_line: 10 }]) {
    const outside = await read(service, { path: "src/long.ts", ...range });
    assert.equal(outside.status, "out_of_range", JSON.stringify(range));
    assert.equal(outside.totalLines, 3000);
    assert.match(outside.message ?? "", /lines 1 to 3000/);
  }
  await assert.rejects(read(service, { path: "src/long.ts", start_line: "ten" }), /'start_line' must be a line number/);
});

test("following nextRange rebuilds a multi-thousand-line file, each answer within the size bound", async () => {
  const real = readFileSync("src/lib/control-plane/store/memory-store.ts", "utf8");
  for (const content of [LONG, real, "a".repeat(20_000) + "\nshort"]) {
    const { service } = repository({ "file.tsx": content });
    const files = repositoryFileCache();
    const parts: string[] = [];
    let next: { startLine: number; endLine: number } | undefined = { startLine: 1, endLine: REPOSITORY_FILE_LIMITS.lines };
    let first = true;
    while (next) {
      const result: Read = await read(service, first ? { path: "file.tsx" } : { path: "file.tsx", start_line: next.startLine, end_line: next.endLine }, files);
      first = false;
      assert.ok(JSON.stringify(result).length <= REPOSITORY_FILE_LIMITS.chars + 500, `answer of ${JSON.stringify(result).length} characters`);
      parts.push(result.content);
      next = result.nextRange;
    }
    if (content.startsWith("aaa")) assert.deepEqual([parts.length, parts[1]], [2, "short"]);
    else assert.equal(parts.join("\n"), content.replace(/\n$/, ""));
  }
  // A whole range asked for at once still comes back bounded.
  const huge = readFileRange(LONG, { startLine: 1, endLine: 3000 });
  assert.ok("returnedRange" in huge && huge.truncated && JSON.stringify(huge.content).length <= REPOSITORY_FILE_LIMITS.chars + 2);
});

test("reads of the same file in a conversation fetch it from GitHub once; another ref, path or conversation fetches again", async () => {
  const { service, fetches } = repository({ "src/long.ts": LONG, "README.md": "hi" });
  const files = repositoryFileCache();
  await read(service, { path: "src/long.ts" }, files);
  await read(service, { path: "src/long.ts", start_line: 401, end_line: 800 }, files);
  await read(service, { path: "/src/long.ts", start_line: 801 }, files);
  assert.deepEqual(fetches, [{ path: "src/long.ts", ref: "main" }]);
  await read(service, { path: "src/long.ts", ref: "v1" }, files);
  await read(service, { path: "README.md" }, files);
  await read(service, { path: "README.md" });
  assert.equal(fetches.length, 4);

  let clock = 0;
  const timed = repositoryFileCache(() => clock);
  let calls = 0;
  const fetch = async () => ({ content: String(++calls), sha: "s" });
  const key = { repository: "acme/snapnotes", ref: "main", path: "a" };
  await timed.file(key, fetch);
  clock = REPOSITORY_FILE_CACHE_MS - 1;
  assert.equal((await timed.file(key, fetch))?.content, "1");
  clock = REPOSITORY_FILE_CACHE_MS;
  assert.equal((await timed.file(key, fetch))?.content, "2");
  // A failed fetch is not kept.
  await assert.rejects(timed.file({ ...key, path: "b" }, async () => Promise.reject(new Error("502"))));
  assert.equal((await timed.file({ ...key, path: "b" }, fetch))?.content, "3");
});

test("a missing file is still not_found and an unreadable repository still no_repository", async () => {
  const { service } = repository({});
  assert.deepEqual(await read(service, { path: "nope.ts", start_line: 5 }), { status: "not_found", path: "nope.ts", ref: "main" });
  const none = repository(undefined);
  assert.deepEqual(await read(none.service, { path: "README.md" }), { status: "no_repository" });
});

test("a pattern finds the lines holding it with a few lines around each, bounded", async () => {
  const css = [".a {", "  color: red;", "}", "", ".veqi-launcher {", "  display: flex;", "}", ".b {}"].join("\n");
  const { service } = repository({ "src/app/globals.css": css });
  const found = (await runAssistantTool(service, "owner", "snapnotes", "read_repository_file", { path: "src/app/globals.css", pattern: "VEQI-launcher" })) as ReturnType<typeof searchFile>;
  assert.deepEqual(found.matches, [{ line: 5, startLine: 3, content: "}\n\n.veqi-launcher {\n  display: flex;\n}" }]);
  assert.deepEqual([found.totalMatches, found.truncated, found.totalLines], [1, false, 8]);
  const many = searchFile(LONG, "const");
  assert.deepEqual([many.totalMatches, many.truncated, many.matches[0].line, many.matches[1].line], [3000, true, 1, 2]);
  assert.ok(many.matches.length <= REPOSITORY_FILE_LIMITS.matches && JSON.stringify(many).length <= REPOSITORY_FILE_LIMITS.chars + 500);
  const few = searchFile(Array.from({ length: 100 }, (_, index) => (index % 4 ? "" : "hit")).join("\n"), "hit");
  assert.deepEqual([few.totalMatches, few.matches.length, few.truncated], [25, REPOSITORY_FILE_LIMITS.matches, true]);
});
