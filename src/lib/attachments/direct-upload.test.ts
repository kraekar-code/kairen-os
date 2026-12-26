import assert from "node:assert/strict";
import test from "node:test";
import { DIRECT_UPLOAD_MAX_BYTES, directUploadResponse, isDirectUpload } from "./direct-upload";

function upload(body: BodyInit, contentType: string, query = ""): Request {
  return new Request(`http://kairen.test/api/attachments${query}`, { method: "POST", headers: { "content-type": contentType }, body });
}

test("a JSON body is the client-token flow, anything else a direct upload", () => {
  assert.equal(isDirectUpload(upload("{}", "application/json; charset=utf-8")), false);
  assert.equal(isDirectUpload(upload("x", "image/jpeg")), true);
});

test("a direct upload stores the image under missions/ and answers its reference", async () => {
  const stored: { pathname: string; size: number; contentType: string }[] = [];
  const response = await directUploadResponse(upload(new Uint8Array([1, 2, 3]), "image/jpeg", "?name=Tab%20shot"), async (pathname, body, contentType) => {
    stored.push({ pathname, size: body.byteLength, contentType });
    return { url: "https://store.public.blob.vercel-storage.com/missions/tab-shot-x.jpg" };
  });
  assert.equal(response.status, 201);
  assert.deepEqual(stored, [{ pathname: "missions/tab-shot.jpg", size: 3, contentType: "image/jpeg" }]);
  assert.deepEqual(await response.json(), { url: "https://store.public.blob.vercel-storage.com/missions/tab-shot-x.jpg", name: "Tab shot.jpg", contentType: "image/jpeg", size: 3 });
});

test("a direct upload refuses other types, empty and oversized bodies without storing anything", async () => {
  let calls = 0;
  const put = async () => {
    calls += 1;
    return { url: "https://store.public.blob.vercel-storage.com/missions/x.png" };
  };
  assert.equal((await directUploadResponse(upload("<p>", "text/html"), put)).status, 415);
  assert.equal((await directUploadResponse(upload(new Uint8Array(0), "image/png"), put)).status, 400);
  assert.equal((await directUploadResponse(upload(new Uint8Array(DIRECT_UPLOAD_MAX_BYTES + 1), "image/png"), put)).status, 413);
  assert.equal(calls, 0);
});
