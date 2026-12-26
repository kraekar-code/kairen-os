import { attachmentPathname, sanitizeAttachmentName } from "@/lib/control-plane/domain/attachments";

/**
 * `POST /api/attachments` with an image body, for API callers only (the
 * browser extension's tab screenshot): the extension has no Blob client SDK,
 * so it sends the bytes and Kairen stores them itself. The body must fit
 * within the function's request limit (4.5 MB), hence the smaller cap. The
 * file is re-checked like any other when a mission references it.
 * `?name=` names the file; 201 `{ url, name, contentType, size }`.
 */
export const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const DIRECT_UPLOAD_CONTENT_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export function isDirectUpload(request: Request): boolean {
  return mediaType(request) !== "application/json";
}

function mediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

export async function directUploadResponse(
  request: Request,
  put: (pathname: string, body: ArrayBuffer, contentType: string) => Promise<{ url: string }>,
): Promise<Response> {
  const contentType = mediaType(request);
  if (!DIRECT_UPLOAD_CONTENT_TYPES.includes(contentType)) return Response.json({ error: "Send a PNG, JPEG or WebP image" }, { status: 415 });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > DIRECT_UPLOAD_MAX_BYTES) return Response.json({ error: "The image is larger than 4 MB" }, { status: 413 });
  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return Response.json({ error: "The image is empty" }, { status: 400 });
  if (body.byteLength > DIRECT_UPLOAD_MAX_BYTES) return Response.json({ error: "The image is larger than 4 MB" }, { status: 413 });

  const extension = EXTENSIONS[contentType];
  const requested = new URL(request.url).searchParams.get("name")?.trim();
  let name = sanitizeAttachmentName(requested || `screenshot.${extension}`);
  if (!name.toLowerCase().endsWith(`.${extension}`)) name = `${name}.${extension}`;
  const blob = await put(attachmentPathname(name), body, contentType);
  return Response.json({ url: blob.url, name, contentType, size: body.byteLength }, { status: 201 });
}
