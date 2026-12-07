import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { usageLogs, users, models } from "@/lib/db/schema";
import { sql, eq, and, gte, lte, desc } from "drizzle-orm";
import { getAdminUser, unauthorizedResponse } from "@/app/api/admin/middleware";
import { beforeLogCursor, csvDateLabel, csvRow, logCsvResponse, LOG_CSV_BATCH_SIZE } from "@/lib/utils/log-csv";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CSV_HEADER = [
  "id",
  "time",
  "user",
  "model",
  "type",
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "stream",
  "duration_ms",
  "status",
  "backend_id",
  "backend_url",
  "prompt_preview",
  "client_ip",
].join(",");

export async function GET(req: NextRequest) {
  const admin = await getAdminUser(req);
  if (!admin) return unauthorizedResponse();

  const { searchParams } = new URL(req.url);
  const pageRaw = parseInt(searchParams.get("page") || "1", 10);
  const limitRaw = parseInt(searchParams.get("limit") || "50", 10);
  const page = Number.isSafeInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 50;
  const startDate = searchParams.get("startDate");
  const endDate = searchParams.get("endDate");
  const userId = searchParams.get("userId");
  const modelId = searchParams.get("modelId");
  const backendId = searchParams.get("backendId");
  const ip = searchParams.get("ip");
  const format = searchParams.get("format");
  const offset = Math.min((page - 1) * limit, Number.MAX_SAFE_INTEGER);

  if (backendId && !UUID_PATTERN.test(backendId)) {
    return Response.json({ error: "Invalid backendId" }, { status: 400 });
  }

  const conditions = [];
  if (startDate)
    conditions.push(
      gte(usageLogs.createdAt, new Date(startDate + "T00:00:00Z"))
    );
  if (endDate)
    conditions.push(
      lte(usageLogs.createdAt, new Date(endDate + "T23:59:59Z"))
    );
  if (userId) conditions.push(eq(usageLogs.userId, userId));
  if (modelId) conditions.push(eq(usageLogs.modelId, modelId));
  if (backendId) conditions.push(eq(usageLogs.backendId, backendId));
  if (ip) conditions.push(eq(usageLogs.clientIp, ip));

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const columns = {
    id: usageLogs.id,
    userName: users.name,
    modelAlias: models.alias,
    requestType: usageLogs.requestType,
    promptTokens: usageLogs.promptTokens,
    completionTokens: usageLogs.completionTokens,
    totalTokens: usageLogs.totalTokens,
    isStream: usageLogs.isStream,
    durationMs: usageLogs.durationMs,
    status: usageLogs.status,
    backendId: usageLogs.backendId,
    backendUrl: usageLogs.backendUrl,
    promptPreview: usageLogs.promptPreview,
    clientIp: usageLogs.clientIp,
    createdAt: usageLogs.createdAt,
  };

  if (format === "csv") {
    return logCsvResponse({
      filename: `usage-logs-${csvDateLabel(startDate)}-${csvDateLabel(endDate)}.csv`,
      header: CSV_HEADER,
      loadBatch: async (cursor) => db
        .select({ ...columns, cursorTime: sql<string | null>`${usageLogs.createdAt}::text` })
        .from(usageLogs)
        .leftJoin(users, eq(usageLogs.userId, users.id))
        .leftJoin(models, eq(usageLogs.modelId, models.id))
        .where(and(whereClause, beforeLogCursor(usageLogs.createdAt, usageLogs.id, cursor)))
        .orderBy(desc(usageLogs.createdAt), desc(usageLogs.id))
        .limit(LOG_CSV_BATCH_SIZE),
      formatRow: (log) => csvRow([
        log.id,
        log.createdAt?.toISOString(),
        log.userName,
        log.modelAlias,
        log.requestType,
        log.promptTokens ?? 0,
        log.completionTokens ?? 0,
        log.totalTokens ?? 0,
        log.isStream ?? false,
        log.durationMs,
        log.status,
        log.backendId,
        log.backendUrl,
        log.promptPreview,
        log.clientIp,
      ]),
    });
  }

  const [totalResult, logs] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(usageLogs)
      .where(whereClause),
    db
      .select({
        userId: usageLogs.userId,
        modelId: usageLogs.modelId,
        ...columns,
      })
      .from(usageLogs)
      .leftJoin(users, eq(usageLogs.userId, users.id))
      .leftJoin(models, eq(usageLogs.modelId, models.id))
      .where(whereClause)
      .orderBy(desc(usageLogs.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  return Response.json({
    data: logs,
    total: totalResult[0].count,
    page,
    limit,
  });
}
