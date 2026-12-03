import { requireObjectStore } from "./runtime";
export {
  ALLOWED_ATTACHMENT_TYPES,
  MAX_FILE_SIZE,
  sanitizeFileName,
  sha256Hex,
  validateUpload,
  validateUploadBytes,
} from "./file-validation";
export type { UploadInspection, UploadInspectionCode } from "./file-validation";

export async function putPrivateObject(
  key: string,
  bytes: ArrayBuffer | Uint8Array,
  mimeType: string,
  metadata: Record<string, string> = {},
): Promise<void> {
  const bucket = requireObjectStore();
  await bucket.put(key, bytes, {
    httpMetadata: { contentType: mimeType, cacheControl: "private, no-store" },
    customMetadata: metadata,
  });
}

export async function deletePrivateObject(key: string): Promise<void> {
  await requireObjectStore().delete(key);
}

export async function getPrivateObject(key: string): Promise<StoredObjectBody | null> {
  return requireObjectStore().get(key);
}
