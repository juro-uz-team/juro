import { assertSafeWrite, requireApiUser } from "../../../../../../lib/document-builder/auth/api";
import { apiError, badRequest, forbidden, jsonResponse, notFound } from "../../../../../../lib/document-builder/auth/responses";
import { requireOwner } from "../../../../../../lib/document-builder/permissions";
import { isoNow } from "../../../../../../lib/document-builder/storage/db";
import { deletePrivateObject, MAX_FILE_SIZE, sanitizeFileName, validateUploadBytes } from "../../../../../../lib/document-builder/storage/files";
import { QuarantinedUploadError, quarantineScanAndStorePrivateObject } from "../../../../../../lib/document-builder/storage/quarantined-upload";
import { requireDatabase } from "../../../../../../lib/document-builder/storage/runtime";
import { ArchiveInspectionError } from "../../../../../../lib/document-analysis/archive-inspector";
import { MULTIPART_OVERHEAD_BYTES, requiredContentLength } from "../../../../../../lib/request-body";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  try {
    assertSafeWrite(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    const access = await requireOwner(id, user.id);
    if (!access?.workspaceId) return forbidden();
    const bodyLength = requiredContentLength(request, MAX_FILE_SIZE + MULTIPART_OVERHEAD_BYTES);
    if (!bodyLength.ok) {
      return jsonResponse({
        error: bodyLength.reason === "too_large" ? "Размер файла превышает 10 МБ." : "Для загрузки требуется точный размер запроса.",
        code: bodyLength.reason === "too_large" ? "UPLOAD_PAYLOAD_TOO_LARGE" : "CONTENT_LENGTH_REQUIRED",
      }, { status: bodyLength.reason === "too_large" ? 413 : 411 });
    }
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return badRequest("Файл не выбран.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const inspection = await validateUploadBytes(file, bytes);
    if (inspection) return badRequest(inspection.message, inspection.code);
    const fileId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const safeName = sanitizeFileName(file.name);
    const extension = safeName.split(".").pop()?.toLocaleLowerCase() ?? "bin";
    const key = `users/${user.id}/documents/${id}/attachments/${fileId}.${extension}`;
    const evidence = await quarantineScanAndStorePrivateObject({
      key,
      bytes,
      mimeType: file.type,
      metadata: { documentId: id, originalName: safeName, kind: "attachment" },
    });
    const now = isoNow();
    const visible = form.get("visibleToCollaborator") === "true";
    const db = requireDatabase();
    try {
      await db.batch([
        db.prepare("INSERT INTO document_files (id, workspace_id, document_id, owner_user_id, kind, r2_key, file_name, mime_type, size_bytes, sha256, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'attachment', ?, ?, ?, ?, ?, NULL, ?, ?)")
          .bind(fileId, access.workspaceId, id, user.id, key, safeName, file.type, file.size, evidence.sha256, now, now),
        db.prepare("INSERT INTO document_attachments (id, document_id, file_id, visible_to_collaborator, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(attachmentId, id, fileId, visible ? 1 : 0, now),
      ]);
    } catch (error) {
      await deletePrivateObject(key).catch(() => undefined);
      throw error;
    }
    return jsonResponse({ attachment: { id: attachmentId, fileId, fileName: safeName, mimeType: file.type, sizeBytes: file.size, visibleToCollaborator: visible, createdAt: now } }, { status: 201 });
  } catch (error) {
    if (error instanceof ArchiveInspectionError) {
      return badRequest("DOCX не прошёл безопасную проверку структуры и распаковки.", error.code);
    }
    if (error instanceof QuarantinedUploadError) {
      const status = error.code === "FILE_UNSAFE" ? 422 : 503;
      return jsonResponse({
        code: error.code,
        error: error.code === "FILE_UNSAFE"
          ? "Файл не прошёл проверку безопасности."
          : "Проверка безопасности файла временно недоступна.",
      }, { status });
    }
    return apiError(error);
  }
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  try {
    assertSafeWrite(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    if (!(await requireOwner(id, user.id))) return forbidden();
    const body = await request.json() as { attachmentId?: string; visibleToCollaborator?: boolean };
    if (!body.attachmentId) return badRequest("Не указано вложение.");
    const result = await requireDatabase().prepare("UPDATE document_attachments SET visible_to_collaborator = ? WHERE id = ? AND document_id = ?")
      .bind(body.visibleToCollaborator ? 1 : 0, body.attachmentId, id).run();
    if (!result.meta.changes) return notFound("Вложение не найдено.");
    return jsonResponse({ updated: true, visibleToCollaborator: Boolean(body.visibleToCollaborator) });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
  try {
    assertSafeWrite(request);
    const user = await requireApiUser();
    const { id } = await context.params;
    if (!(await requireOwner(id, user.id))) return forbidden();
    const body = await request.json() as { attachmentId?: string };
    if (!body.attachmentId) return badRequest("Не указано вложение.");
    const db = requireDatabase();
    const attachment = await db.prepare(
      "SELECT f.id AS fileId, f.r2_key AS r2Key FROM document_attachments a JOIN document_files f ON f.id = a.file_id WHERE a.id = ? AND a.document_id = ? LIMIT 1",
    ).bind(body.attachmentId, id).first<{ fileId: string; r2Key: string }>();
    if (!attachment) return notFound("Вложение не найдено.");
    await db.prepare("DELETE FROM document_files WHERE id = ? AND document_id = ?").bind(attachment.fileId, id).run();
    await deletePrivateObject(attachment.r2Key);
    return jsonResponse({ deleted: true });
  } catch (error) {
    return apiError(error);
  }
}
