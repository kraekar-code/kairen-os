import assert from "node:assert/strict";
import test from "node:test";
import { developmentInstructions } from "../agents/github-coding-agent";
import { issueBody } from "../orchestrator";
import { createHarness, OWNER } from "../test-harness";
import {
  ATTACHMENT_CONTENT_TYPES,
  AttachmentError,
  attachmentPathname,
  attachmentProblem,
  attachmentsMarkdown,
  attachmentBadge,
  attachmentContentType,
  EXPLORATION_ATTACHMENT_LIMITS,
  FOCUS_ATTACHMENT_LIMITS,
  isAttachmentPathname,
  isBlobUrl,
  MISSION_ATTACHMENT_LIMITS,
  parseAttachmentReferences,
  sanitizeAttachmentName,
  UPLOAD_CONTENT_TYPES,
  verifyAttachments,
  type StoredBlob,
} from "./attachments";

test("Veqi Focus takes documents a mission does not, the upload route signs both, and each form keeps checking its own", async () => {
  const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  assert.equal(attachmentProblem({ name: "brief.docx", type: docx, size: 10 }, FOCUS_ATTACHMENT_LIMITS), undefined);
  assert.equal(attachmentProblem({ name: "notes.md", type: "", size: 10 }, FOCUS_ATTACHMENT_LIMITS), undefined);
  assert.match(attachmentProblem({ name: "page.html", type: "text/html", size: 10 }, FOCUS_ATTACHMENT_LIMITS) ?? "", /only$/);
  assert.match(attachmentProblem({ name: "brief.docx", type: docx, size: 10 }) ?? "", /only$/);
  for (const type of [...ATTACHMENT_CONTENT_TYPES, ...FOCUS_ATTACHMENT_LIMITS.contentTypes]) assert.ok(UPLOAD_CONTENT_TYPES.includes(type), type);
  assert.equal(attachmentContentType({ name: "data.CSV", type: "" }), "text/csv");
  assert.equal(attachmentContentType({ name: "shot.png", type: "image/png" }), "image/png");
  assert.deepEqual([docx, "application/pdf", "text/html", "application/zip"].map((contentType) => attachmentBadge({ contentType })), ["Word", "PDF", "HTML", "File"]);
  const head = async (url: string): Promise<StoredBlob> => ({ url, pathname: "missions/brief.docx", contentType: docx, size: 10 });
  const url = "https://store.public.blob.vercel-storage.com/missions/brief.docx";
  assert.deepEqual(await verifyAttachments([{ url, name: "brief.docx" }], head, FOCUS_ATTACHMENT_LIMITS), [{ url, name: "brief.docx", contentType: docx, size: 10 }]);
  await assert.rejects(verifyAttachments([{ url, name: "brief.docx" }], head), AttachmentError);
});
import type { Mission, MissionAttachment } from "./types";

const STORE = "https://abc123.public.blob.vercel-storage.com";
const MOCKUP: MissionAttachment = { url: `${STORE}/missions/home-mockup-Xy12.png`, name: "home mockup.png", contentType: "image/png", size: 250_000 };
const GUIDE: MissionAttachment = { url: `${STORE}/missions/brand-guide-Ab34.pdf`, name: "brand guide.pdf", contentType: "application/pdf", size: 3 * 1024 * 1024 };

test("upload pathnames stay flat under missions/ and the route refuses anything else", () => {
  assert.equal(attachmentPathname("Maquette Accueil (v2).PNG"), "missions/maquette-accueil-v2.png");
  assert.equal(attachmentPathname("../../etc/passwd"), "missions/passwd");
  assert.equal(attachmentPathname(".png"), "missions/png");
  assert.equal(attachmentPathname("élan.pdf"), "missions/elan.pdf");
  assert.ok(isAttachmentPathname("missions/home-mockup-Xy12.png"));
  assert.ok(!isAttachmentPathname("missions/../secrets.png"));
  assert.ok(!isAttachmentPathname("missions/a/b.png"));
  assert.ok(!isAttachmentPathname("other/b.png"));
});

test("only public Vercel Blob URLs are accepted from the form", () => {
  assert.ok(isBlobUrl(MOCKUP.url));
  assert.ok(!isBlobUrl("http://abc123.public.blob.vercel-storage.com/missions/a.png"));
  assert.ok(!isBlobUrl("https://evil.example/missions/a.png"));
  assert.ok(!isBlobUrl("https://public.blob.vercel-storage.com.evil.example/a.png"));
  assert.ok(!isBlobUrl("not a url"));
});

test("the hidden field parses to deduplicated references with safe names", () => {
  assert.deepEqual(parseAttachmentReferences(""), []);
  const refs = parseAttachmentReferences(JSON.stringify([{ url: MOCKUP.url, name: "![x](javascript:1)" }, { url: MOCKUP.url, name: "again" }]));
  assert.deepEqual(refs, [{ url: MOCKUP.url, name: "x javascript:1" }]);
  assert.equal(sanitizeAttachmentName(""), "attachment");
  assert.throws(() => parseAttachmentReferences("{"), AttachmentError);
  assert.throws(() => parseAttachmentReferences(JSON.stringify([{ url: "https://evil.example/a.png", name: "a" }])), /not a file uploaded to Kairen/);
  assert.throws(() => parseAttachmentReferences(JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ url: `${STORE}/missions/${i}.png`, name: "a" })))), /at most 10/);
});

test("verification trusts the store's metadata, not the browser's", async () => {
  const blobs: Record<string, StoredBlob> = {
    [MOCKUP.url]: { url: MOCKUP.url, pathname: "missions/home-mockup-Xy12.png", contentType: "image/png", size: 250_000 },
    [`${STORE}/missions/page.html`]: { url: `${STORE}/missions/page.html`, pathname: "missions/page.html", contentType: "text/html; charset=utf-8", size: 10 },
    [`${STORE}/avatars/me.png`]: { url: `${STORE}/avatars/me.png`, pathname: "avatars/me.png", contentType: "image/png", size: 10 },
    [`${STORE}/missions/huge.pdf`]: { url: `${STORE}/missions/huge.pdf`, pathname: "missions/huge.pdf", contentType: "application/pdf", size: 26 * 1024 * 1024 },
  };
  const head = async (url: string) => {
    const blob = blobs[url];
    if (!blob) throw new Error("BlobNotFoundError");
    return blob;
  };
  assert.deepEqual(await verifyAttachments([{ url: MOCKUP.url, name: MOCKUP.name }], head), [MOCKUP]);
  await assert.rejects(verifyAttachments([{ url: `${STORE}/missions/notes.zip`, name: "notes" }], async () => ({ url: `${STORE}/missions/notes.zip`, pathname: "missions/notes.zip", contentType: "application/zip", size: 10 })), /not an image, a PDF or an HTML file/);
  await assert.rejects(verifyAttachments([{ url: `${STORE}/avatars/me.png`, name: "me" }], head), /not a mission attachment/);
  await assert.rejects(verifyAttachments([{ url: `${STORE}/missions/huge.pdf`, name: "huge" }], head), /larger than 25\.0 MB/);
  await assert.rejects(verifyAttachments([{ url: `${STORE}/missions/gone.png`, name: "gone" }], head), /no longer available/);
});

test("an exploration question takes up to 4 PNG, JPEG, GIF or WebP images of 5 MB, in the browser and on the server", async () => {
  const limits = EXPLORATION_ATTACHMENT_LIMITS;
  // The browser's check before uploading.
  assert.equal(attachmentProblem({ type: "image/png", size: 5 * 1024 * 1024 }, limits), undefined);
  assert.equal(attachmentProblem({ type: "image/webp", size: 10 }, limits), undefined);
  assert.equal(attachmentProblem({ type: "application/pdf", size: 10 }, limits), "Images (PNG, JPEG, GIF, WebP) only");
  assert.equal(attachmentProblem({ type: "image/svg+xml", size: 10 }, limits), "Images (PNG, JPEG, GIF, WebP) only");
  assert.equal(attachmentProblem({ type: "image/jpeg", size: 5 * 1024 * 1024 + 1 }, limits), "Larger than 5.0 MB");
  // The mission form keeps its own, larger limits.
  assert.equal(attachmentProblem({ type: "application/pdf", size: 20 * 1024 * 1024 }), undefined);
  assert.equal(attachmentProblem({ type: "text/html", size: 10 }), undefined);
  assert.equal(attachmentProblem({ type: "text/html", size: 10 }, limits), "Images (PNG, JPEG, GIF, WebP) only");

  // The server's re-verification.
  const refs = (count: number) => JSON.stringify(Array.from({ length: count }, (_, i) => ({ url: `${STORE}/missions/${i}.png`, name: `${i}.png` })));
  assert.equal(parseAttachmentReferences(refs(4), limits).length, 4);
  assert.throws(() => parseAttachmentReferences(refs(5), limits), /at most 4/);
  assert.equal(parseAttachmentReferences(refs(5)).length, 5, "a mission still takes up to 10");

  const blobs: Record<string, StoredBlob> = {
    [MOCKUP.url]: { url: MOCKUP.url, pathname: "missions/home-mockup-Xy12.png", contentType: "image/png", size: 250_000 },
    [GUIDE.url]: { url: GUIDE.url, pathname: "missions/brand-guide-Ab34.pdf", contentType: "application/pdf", size: GUIDE.size },
    [`${STORE}/missions/big.png`]: { url: `${STORE}/missions/big.png`, pathname: "missions/big.png", contentType: "image/png", size: 6 * 1024 * 1024 },
  };
  const head = async (url: string) => blobs[url];
  assert.deepEqual(await verifyAttachments([{ url: MOCKUP.url, name: MOCKUP.name }], head, limits), [MOCKUP]);
  await assert.rejects(verifyAttachments([{ url: GUIDE.url, name: GUIDE.name }], head, limits), /not a PNG, JPEG, GIF or WebP image/);
  await assert.rejects(verifyAttachments([{ url: `${STORE}/missions/big.png`, name: "big" }], head, limits), /larger than 5\.0 MB/);
  await assert.rejects(verifyAttachments(Array.from({ length: 5 }, () => ({ url: MOCKUP.url, name: "m" })), head, limits), /at most 4/);
  assert.equal((await verifyAttachments([{ url: GUIDE.url, name: GUIDE.name }], head)).length, 1, "a mission still takes PDFs");
});

test("images render inline in markdown, PDFs are links", () => {
  const markdown = attachmentsMarkdown([MOCKUP, GUIDE]);
  assert.match(markdown, /- \[home mockup\.png\]\(https:\/\/abc123\.public\.blob\.vercel-storage\.com\/missions\/home-mockup-Xy12\.png\) \(244 KB\)/);
  assert.match(markdown, /!\[home mockup\.png\]\(https:\/\/abc123/);
  assert.match(markdown, /- \[brand guide\.pdf\]\(.+\) \(PDF, 3\.0 MB\)/);
  assert.doesNotMatch(markdown, /!\[brand guide/);
});

test("the issue and the coding agent's instructions carry the attached files", () => {
  const spec = { summary: "Redesign the home page.", acceptanceCriteria: ["Matches the mockup"], impactedAreas: [], designRequired: true, strategy: "", outOfScope: [] };
  const mission = { id: "m-1", number: 1, title: "Home redesign", request: "Follow the attached direction", attachments: [MOCKUP, GUIDE], type: "feature", corrections: 0, spec } as unknown as Mission;
  const body = issueBody(mission);
  assert.match(body, /## Attached files\n- \[home mockup\.png\]/);
  assert.ok(body.indexOf("## Attached files") > body.indexOf("## Original request"));

  const comment = developmentInstructions("@claude", { mission, spec, branch: "b", feedback: [], issueNumber: 3 }, "main");
  assert.match(comment, /\*\*Attached files\*\* — open each one before you start/);
  assert.match(comment, /brand guide\.pdf/);

  assert.doesNotMatch(issueBody({ ...mission, attachments: undefined }), /Attached files/);
  assert.doesNotMatch(comment, /UI reference files/, "no HTML file, no UI reference line");
});

const SETTINGS_HTML: MissionAttachment = { url: `${STORE}/missions/settings-redesign-Cd56.html`, name: "settings redesign.html", contentType: "text/html", size: 12_000 };

test("Mission #356: a mission takes .html files as UI references, and refuses other types before upload", async () => {
  // The browser's check before uploading, and the picker's accept list.
  assert.equal(attachmentProblem({ type: "text/html", size: 10 }), undefined);
  assert.equal(attachmentProblem({ type: "image/png", size: 10 }), undefined);
  assert.equal(attachmentProblem({ type: "text/plain", size: 10 }), "Images (PNG, JPEG, GIF, WebP), PDF or HTML only");
  assert.equal(attachmentProblem({ type: "application/zip", size: 10 }), "Images (PNG, JPEG, GIF, WebP), PDF or HTML only");
  assert.ok(MISSION_ATTACHMENT_LIMITS.accept.split(",").includes(".html"));
  assert.ok(ATTACHMENT_CONTENT_TYPES.includes("text/html"), "the upload route signs tokens for HTML");
  assert.ok(!EXPLORATION_ATTACHMENT_LIMITS.contentTypes.includes("text/html"), "an exploration question still takes images only");

  // The server's re-verification keeps the store's type, without its charset.
  const head = async (url: string): Promise<StoredBlob> => ({ url, pathname: "missions/settings-redesign-Cd56.html", contentType: "text/html; charset=utf-8", size: 12_000 });
  const verified = await verifyAttachments([{ url: SETTINGS_HTML.url, name: SETTINGS_HTML.name }], head);
  assert.deepEqual(verified, [SETTINGS_HTML]);

  // The created mission keeps it next to an image.
  const harness = createHarness();
  const project = await harness.createProject();
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Redesign the settings page like the attached HTML", [SETTINGS_HTML, MOCKUP]);
  assert.equal(result.kind, "mission");
  if (result.kind !== "mission") return;
  assert.deepEqual((await harness.store.getMission(result.mission.id))?.attachments, [SETTINGS_HTML, MOCKUP]);

  // A link, not an inline render, in the issue.
  assert.match(attachmentsMarkdown([SETTINGS_HTML]), /- \[settings redesign\.html\]\(.+settings-redesign-Cd56\.html\) \(HTML mockup, 12 KB\)/);
  assert.doesNotMatch(attachmentsMarkdown([SETTINGS_HTML]), /!\[settings redesign/);
});

test("Mission #356: the developer brief names the attached HTML files as UI references to read before building the UI", () => {
  const spec = { summary: "Redesign settings.", acceptanceCriteria: ["Matches the reference"], impactedAreas: [], designRequired: true, strategy: "", outOfScope: [] };
  const other: MissionAttachment = { ...SETTINGS_HTML, url: `${STORE}/missions/tabs-Ef78.html`, name: "tabs.html" };
  const mission = { id: "m-2", number: 2, title: "Settings", request: "Like the attached", attachments: [SETTINGS_HTML, other, MOCKUP], type: "feature", corrections: 0, spec } as unknown as Mission;
  const comment = developmentInstructions("@claude", { mission, spec, branch: "b", feedback: [], issueNumber: 4 }, "main");
  assert.match(comment, /UI reference files — read “settings redesign\.html”, “tabs\.html” before implementing the UI\./);
  assert.doesNotMatch(comment, /read [^\n]*home mockup\.png/, "images are not listed as HTML references");
});

test("a request keeps its attachments, and a release request with files becomes a mission", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Redesign the landing page following this direction", [MOCKUP, GUIDE]);
  assert.equal(result.kind, "mission");
  if (result.kind !== "mission") return;
  assert.deepEqual((await harness.store.getMission(result.mission.id))?.attachments, [MOCKUP, GUIDE]);

  const release = await harness.service.submitRequest(OWNER, project.slug, "Prepare a release", [MOCKUP]);
  assert.equal(release.result.kind, "mission");

  const plain = await harness.service.submitRequest(OWNER, project.slug, "Add a dark mode toggle");
  assert.equal(plain.result.kind === "mission" && "attachments" in plain.result.mission, false);

  await assert.rejects(
    harness.service.submitRequest(OWNER, project.slug, "Too many", Array.from({ length: 11 }, () => MOCKUP)),
    /Attach at most 10 files/,
  );
});
