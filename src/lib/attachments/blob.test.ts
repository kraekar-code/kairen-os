import assert from "node:assert/strict";
import test from "node:test";
import { deleteAttachments } from "./blob";

test("deleteAttachments is a no-op when there are no urls, even without a Blob token", async () => {
  const original = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  try {
    await assert.doesNotReject(() => deleteAttachments([]));
  } finally {
    if (original === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = original;
  }
});

test("deleteAttachments fails instead of orphaning historical attachments when the Blob token is missing", async () => {
  const original = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  try {
    await assert.rejects(() => deleteAttachments(["https://abc123.public.blob.vercel-storage.com/missions/old.png"]));
  } finally {
    if (original === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = original;
  }
});
