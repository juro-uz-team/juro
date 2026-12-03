import { requireApiUser, withApiErrors } from "../../../../../../../lib/document-builder/auth/api";
import { requireDatabase, requireObjectStore } from "../../../../../../../lib/document-builder/storage/runtime";
import { AnalysisExportError, exportForDownload, recordAnalysisExportDownload, verifyExportObject } from "../../../../../../../lib/document-analysis/exporter";
import { recordAnalysisReportDownload, reportExportForDownload, verifyReportObject } from "../../../../../../../lib/document-analysis/report-exporter";
import { workspaceForUser } from "../../../../../../../lib/platform/workspace";

export const GET = withApiErrors(async function GET(_request: Request, context: { params: Promise<{ exportId: string }> }) {
  const user = await requireApiUser();
  const workspace = await workspaceForUser(user);
  const { exportId } = await context.params;
  try {
    const db = requireDatabase();
    const report = await db.prepare(
      `SELECT 1 AS found FROM analysis_report_exports
       WHERE id=? AND workspace_id=? AND owner_user_id=? LIMIT 1`,
    ).bind(exportId, workspace.id, user.id).first<{ found: number }>();
    const record = report?.found
      ? await reportExportForDownload(db, { exportId, workspaceId: workspace.id, userId: user.id })
      : await exportForDownload(db, { exportId, workspaceId: workspace.id, userId: user.id });
    const object = report?.found
      ? await verifyReportObject(requireObjectStore(), record as Awaited<ReturnType<typeof reportExportForDownload>>)
      : await verifyExportObject(requireObjectStore(), record as Awaited<ReturnType<typeof exportForDownload>>);
    if (report?.found) {
      await recordAnalysisReportDownload(db, record as Awaited<ReturnType<typeof reportExportForDownload>>, user.id);
    } else {
      await recordAnalysisExportDownload(db, record as Awaited<ReturnType<typeof exportForDownload>>, user.id);
    }
    return new Response(object.body, { headers: {
      "content-type": record.mimeType,
      "content-length": String(record.sizeBytes),
      "content-disposition": `attachment; filename="${record.fileName.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow, noarchive",
    } });
  } catch (error) {
    if (error instanceof AnalysisExportError) {
      return Response.json({ code: error.code, error: "Экспорт недоступен." }, { status: error.status, headers: { "cache-control": "private, no-store" } });
    }
    throw error;
  }
});
