import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";
import { sql, eq, and, gte, lte, or, ilike, desc } from "drizzle-orm";
import { getAdminUser, unauthorizedResponse } from "@/app/api/admin/middleware";
import { beforeLogCursor, csvDateLabel, csvRow, logCsvResponse, LOG_CSV_BATCH_SIZE } from "@/lib/utils/log-csv";

const CSV_HEADER = [
  "id",
  "time",
  "admin",
  "action",
  "resource_type",
  "resource_id",
  "resource_label",
  "status",
  "changes",
  "metadata",
  "client_ip",
  "user_agent",
].join(",");

export async function GET(req: NextRequest) {
  const admin = await getAdminUser(req);
  if (!admin) return unauthorizedResponse();

  const { searchParams } = new URL(req.url);
  const pageRaw = parseInt(searchParams.get("page") || "1", 10);
  const limitRaw = parseInt(searchParams.get("limit") || "50", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 50;
  const startDate = searchParams.get("startDate");
  const endDate = searchParams.get("endDate");
  const adminId = searchParams.get("adminId");
  const action = searchParams.get("action");
  const resourceType = searchParams.get("resourceType");
  const resourceId = searchParams.get("resourceId");
  const status = searchParams.get("status");
  const q = searchParams.get("q");
  const format = searchParams.get("format");
  const offset = (page - 1) * limit;

  const parseDate = (value: string | null, suffix: string): Date | null => {
    if (!value) return null;
    const d = new Date(value + suffix);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const start = parseDate(startDate, "T00:00:00Z");
  const end = parseDate(endDate, "T23:59:59Z");

  const conditions = [];
  if (start) conditions.push(gte(auditLogs.createdAt, start));
  if (end) conditions.push(lte(auditLogs.createdAt, end));
  if (adminId) conditions.push(eq(auditLogs.adminId, adminId));
  if (action) conditions.push(eq(auditLogs.action, action));
  if (resourceType) conditions.push(eq(auditLogs.resourceType, resourceType));
  if (resourceId) conditions.push(eq(auditLogs.resourceId, resourceId));
  if (status) conditions.push(eq(auditLogs.status, status));
  if (q)
    conditions.push(
      or(
        ilike(auditLogs.adminEmail, `%${q}%`),
        ilike(auditLogs.resourceLabel, `%${q}%`)
      )
    );

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const columns = {
    id: auditLogs.id,
    createdAt: auditLogs.createdAt,
    adminId: auditLogs.adminId,
    adminEmail: auditLogs.adminEmail,
    action: auditLogs.action,
    resourceType: auditLogs.resourceType,
    resourceId: auditLogs.resourceId,
    resourceLabel: auditLogs.resourceLabel,
    status: auditLogs.status,
    changes: auditLogs.changes,
    metadata: auditLogs.metadata,
    clientIp: auditLogs.clientIp,
    userAgent: auditLogs.userAgent,
  };

  if (format === "csv") {
    return logCsvResponse({
      filename: `audit-logs-${csvDateLabel(startDate)}-${csvDateLabel(endDate)}.csv`,
      header: CSV_HEADER,
      loadBatch: async (cursor) => db
        .select({ ...columns, cursorTime: sql<string | null>`${auditLogs.createdAt}::text` })
        .from(auditLogs)
        .where(and(whereClause, beforeLogCursor(auditLogs.createdAt, auditLogs.id, cursor)))
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(LOG_CSV_BATCH_SIZE),
      formatRow: (log) => csvRow([
        log.id,
        log.createdAt?.toISOString(),
        log.adminEmail,
        log.action,
        log.resourceType,
        log.resourceId,
        log.resourceLabel,
        log.status,
        log.changes == null ? "" : JSON.stringify(log.changes),
        log.metadata == null ? "" : JSON.stringify(log.metadata),
        log.clientIp,
        log.userAgent,
      ]),
    });
  }

  const [totalResult, logs] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(auditLogs)
      .where(whereClause),
    db
      .select(columns)
      .from(auditLogs)
      .where(whereClause)
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return Response.json({
    data: logs,
    total: Number(totalResult[0].count),
    page,
    limit,
  });
}
