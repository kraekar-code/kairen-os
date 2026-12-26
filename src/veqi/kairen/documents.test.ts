import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ANTHROPIC_MESSAGES_URL } from "@/veqi/core/anthropic-model";
import { anthropicDocumentReader, documentExtractText, documentFormat, DocumentError, DOCUMENT_LIMITS, extractDocument, markdownTable, openZip, pdfSections, PDF_PROMPT, resolvePart, SLIDE_IMAGES_PROMPT, type DocumentReader } from "./documents";
import { docxFixture, PIXEL_PNG, pptxFixture, xlsxFixture, zipOf } from "./documents-testing";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** A store serving the bytes given, recording what it was asked for. */
function store(bytes: Uint8Array) {
  const fetched: string[] = [];
  const fetchFile = (async (url: string | URL | Request) => {
    fetched.push(String(url));
    return new Response(Buffer.from(bytes));
  }) as typeof fetch;
  return { fetched, fetchFile };
}

/** A reader answering as scripted, recording each request. */
function scriptedReader(answer: string) {
  const requests: Array<Parameters<DocumentReader>[0]> = [];
  const reader: DocumentReader = async (request) => {
    requests.push(request);
    return answer;
  };
  return { requests, reader };
}

test("documentFormat names the PDF and Office Open XML types, and nothing else", () => {
  assert.equal(documentFormat("application/pdf"), "pdf");
  assert.equal(documentFormat(`${DOCX}; charset=binary`), "word");
  assert.equal(documentFormat(XLSX.toUpperCase()), "excel");
  assert.equal(documentFormat(PPTX), "powerpoint");
  assert.equal(documentFormat("image/png"), undefined);
  assert.equal(documentFormat("text/plain"), undefined);
  assert.equal(documentFormat("application/zip"), undefined);
});

test("a Word document becomes sections under its headings, with lists and a Markdown table", async () => {
  const { fetchFile, fetched } = store(docxFixture());
  const extract = await extractDocument({ url: "https://blob/plan.docx", name: "plan.docx", contentType: DOCX }, { fetch: fetchFile });
  assert.deepEqual(fetched, ["https://blob/plan.docx"]);
  assert.deepEqual(extract, {
    format: "word",
    sections: [
      { title: "Document", text: "Intro line & more" },
      { title: "Launch plan", text: "Ship on Friday.\n- Tell support\n| Owner | Task |\n| --- | --- |\n| Ana | QA |" },
    ],
  });
});

test("a workbook becomes one table per sheet, cells as rows and as a Markdown table", async () => {
  const { fetchFile } = store(xlsxFixture());
  const extract = await extractDocument({ url: "https://blob/sales.xlsx", name: "sales.xlsx", contentType: XLSX }, { fetch: fetchFile });
  const rows = [
    ["Region", "Total", "Open"],
    ["North", "1250.5", "TRUE"],
    ["South | West", "", "FALSE"],
  ];
  assert.deepEqual(extract, {
    format: "excel",
    sections: [
      { title: "Sales", text: "| Region | Total | Open |\n| --- | --- | --- |\n| North | 1250.5 | TRUE |\n| South \\| West |  | FALSE |", rows },
      { title: "Empty", text: "(empty sheet)", rows: [] },
    ],
  });
});

test("a sheet longer than the row limit is cut and says so", async () => {
  const sheet = Array.from({ length: DOCUMENT_LIMITS.rows + 5 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index}</v></c></row>`).join("");
  const bytes = zipOf({
    "xl/workbook.xml": '<workbook><sheets><sheet name="Long" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
  });
  const extract = await extractDocument({ url: "https://blob/long.xlsx", name: "long.xlsx", contentType: XLSX }, { fetch: store(bytes).fetchFile });
  assert.equal(extract?.truncated, true);
  assert.equal(extract?.sections[0].rows?.length, DOCUMENT_LIMITS.rows);
  assert.match(documentExtractText(extract!), /\(The document was cut to fit\.\)$/);
});

test("a presentation becomes one section per slide in the deck's order, its pictures read by Anthropic as images", async () => {
  const { reader, requests } = scriptedReader("Slide 1: A chart of signups rising.\nSlide 9: nothing");
  const extract = await extractDocument({ url: "https://blob/deck.pptx", name: "deck.pptx", contentType: PPTX }, { fetch: store(pptxFixture()).fetchFile, reader });
  assert.deepEqual(extract, {
    format: "powerpoint",
    sections: [
      { title: "Slide 1", text: "Roadmap 2027\nQ1: search\nNotes: Mention the beta\nPicture: A chart of signups rising." },
      { title: "Slide 2", text: "Thanks" },
    ],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].prompt, SLIDE_IMAGES_PROMPT);
  assert.deepEqual(requests[0].blocks, [
    { type: "text", text: "Picture on slide 1:" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(PIXEL_PNG).toString("base64") } },
  ]);
});

test("without a reader, or when it fails, a presentation keeps its slides' text", async () => {
  const bytes = pptxFixture();
  const alone = await extractDocument({ url: "https://blob/deck.pptx", name: "deck.pptx", contentType: PPTX }, { fetch: store(bytes).fetchFile });
  const failing = await extractDocument({ url: "https://blob/deck.pptx", name: "deck.pptx", contentType: PPTX }, { fetch: store(bytes).fetchFile, reader: async () => Promise.reject(new Error("down")) });
  for (const extract of [alone, failing]) assert.equal(extract?.sections[0].text, "Roadmap 2027\nQ1: search\nNotes: Mention the beta");
});

test("a PDF is read by Anthropic from its URL as a document block, its transcript split into pages", async () => {
  const { reader, requests } = scriptedReader("=== Page 1 ===\nQuarterly report\n\n=== Page 2 ===\n| A | B |\n| --- | --- |\n| 1 | 2 |");
  const { fetchFile, fetched } = store(new Uint8Array());
  const extract = await extractDocument({ url: "https://blob/report.pdf", name: "report.pdf", contentType: "application/pdf" }, { fetch: fetchFile, reader });
  assert.deepEqual(extract, { format: "pdf", sections: [{ title: "Page 1", text: "Quarterly report" }, { title: "Page 2", text: "| A | B |\n| --- | --- |\n| 1 | 2 |" }] });
  assert.deepEqual(requests, [{ blocks: [{ type: "document", source: { type: "url", url: "https://blob/report.pdf" }, title: "report.pdf" }], prompt: PDF_PROMPT }]);
  // Anthropic fetches the PDF itself.
  assert.deepEqual(fetched, []);
  // Without a reader, nothing reads it.
  assert.equal(await extractDocument({ url: "https://blob/report.pdf", name: "report.pdf", contentType: "application/pdf" }, { fetch: fetchFile }), undefined);
});

test("pdfSections keeps an unmarked transcript whole", () => {
  assert.deepEqual(pdfSections("Just text"), [{ title: "Document", text: "Just text" }]);
  assert.deepEqual(pdfSections(""), []);
});

test("an image is not a document, and a file that is not a zip is refused", async () => {
  const { fetchFile, fetched } = store(new TextEncoder().encode("not a zip"));
  assert.equal(await extractDocument({ url: "https://blob/a.png", name: "a.png", contentType: "image/png" }, { fetch: fetchFile }), undefined);
  assert.deepEqual(fetched, []);
  await assert.rejects(extractDocument({ url: "https://blob/a.docx", name: "a.docx", contentType: DOCX }, { fetch: fetchFile }), DocumentError);
  await assert.rejects(extractDocument({ url: "https://blob/a.docx", name: "a.docx", contentType: DOCX }, { fetch: (async () => new Response("gone", { status: 404 })) as typeof fetch }), /HTTP 404/);
});

test("the zip reader reads stored and deflated parts", () => {
  const zip = openZip(zipOf({ "a.txt": "deflated", "b.bin": new Uint8Array([1, 2, 3]) }));
  assert.deepEqual(zip.names, ["a.txt", "b.bin"]);
  assert.equal(zip.text("a.txt"), "deflated");
  assert.deepEqual([...zip.read("b.bin")!], [1, 2, 3]);
  assert.equal(zip.read("missing"), undefined);
});

test("relative and absolute part targets resolve from the part naming them", () => {
  assert.equal(resolvePart("ppt/slides/slide1.xml", "../media/image1.png"), "ppt/media/image1.png");
  assert.equal(resolvePart("xl/workbook.xml", "worksheets/sheet1.xml"), "xl/worksheets/sheet1.xml");
  assert.equal(resolvePart("xl/workbook.xml", "/xl/worksheets/sheet2.xml"), "xl/worksheets/sheet2.xml");
  assert.equal(markdownTable([["a"], ["b", "c"]]), "| a |  |\n| --- | --- |\n| b | c |");
});

test("the Anthropic reader posts one Messages API request with the blocks, then the prompt, and returns its text", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const reader = anthropicDocumentReader({
    apiKey: "sk-test",
    model: "claude-sonnet-5-5",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return Response.json({ content: [{ type: "text", text: "Hello " }, { type: "thinking" }, { type: "text", text: "world" }] });
    }) as typeof fetch,
  });
  assert.equal(await reader({ blocks: [{ type: "document", source: { type: "url", url: "https://blob/x.pdf" } }], prompt: "Read it" }), "Hello world");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ANTHROPIC_MESSAGES_URL);
  assert.equal((calls[0].init.headers as Record<string, string>)["x-api-key"], "sk-test");
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "document", source: { type: "url", url: "https://blob/x.pdf" } }, { type: "text", text: "Read it" }] }]);

  const failing = anthropicDocumentReader({ apiKey: "k", model: "m", fetch: (async () => new Response("no", { status: 529 })) as typeof fetch });
  await assert.rejects(failing({ blocks: [], prompt: "x" }), /HTTP 529/);
});

test("the parsing code calls Anthropic only: no third-party document service or parsing library", () => {
  const source = readFileSync(join(process.cwd(), "src/veqi/kairen/documents.ts"), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map(([, module]) => module);
  // The cost journal's recorder type is the one other import: a type, no code.
  assert.deepEqual(imports, ["@/lib/control-plane/service-calls", "node:zlib", "@/veqi/core/anthropic-model", "@/veqi/core/types"]);
  // The only URL it calls is Anthropic's Messages API (imported); no other host appears.
  assert.deepEqual(source.match(/https?:\/\/[^\s"'`)]+/g) ?? [], []);
  assert.doesNotMatch(source, /apify|pdf\.co|cloudconvert|convertapi|ilovepdf|unstructured|mammoth|sheetjs|pdf-parse|pdfjs|libreoffice|soffice/i);
  assert.equal(ANTHROPIC_MESSAGES_URL, "https://api.anthropic.com/v1/messages");
});
