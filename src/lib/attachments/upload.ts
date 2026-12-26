import { upload } from "@vercel/blob/client";
import { attachmentPathname, UPLOAD_FOLDER_META } from "@/lib/control-plane/domain/attachments";

type UploadOptions = Omit<Parameters<typeof upload>[2], "access" | "handleUploadUrl">;

/** Sends a file from the browser straight to the store, in the account's own folder when the page names one (`uploadFolder`). */
export function uploadAttachment(file: File, options: UploadOptions): ReturnType<typeof upload> {
  const folder = document.querySelector<HTMLMetaElement>(`meta[name="${UPLOAD_FOLDER_META}"]`)?.content;
  return upload(attachmentPathname(file.name, folder), file, { ...options, access: "public", handleUploadUrl: "/api/attachments" });
}
