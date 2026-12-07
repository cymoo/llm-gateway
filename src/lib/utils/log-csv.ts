import { and, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

export const LOG_CSV_BATCH_SIZE = 100;

type LogCursor = { id: string; cursorTime: string | null };

export function beforeLogCursor(createdAt: PgColumn, id: PgColumn, cursor?: LogCursor) {
  if (!cursor) return undefined;

  // A descending PostgreSQL sort puts null timestamps before dated rows.
  if (cursor.cursorTime === null) {
    return or(and(isNull(createdAt), lt(id, cursor.id)), isNotNull(createdAt));
  }

  return sql`(${createdAt}, ${id}) < (${cursor.cursorTime}::timestamptz, ${cursor.id}::uuid)`;
}

export function csvRow(values: unknown[]): string {
  return values.map((value) => {
    const text = value == null ? "" : String(value);
    const protectedText = /^[=+\-@]/.test(text.trimStart()) ? `'${text}` : text;
    return `"${protectedText.replace(/"/g, '""')}"`;
  }).join(",");
}

export function csvDateLabel(value: string | null): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "all";
}

export async function logCsvResponse<Row extends LogCursor>({
  filename,
  header,
  loadBatch,
  formatRow,
}: {
  filename: string;
  header: string;
  loadBatch: (cursor?: LogCursor) => Promise<Row[]>;
  formatRow: (row: Row) => string;
}): Promise<Response> {
  // Run the first query before sending attachment headers so query errors
  // still get the normal HTTP error response.
  let firstBatch: Row[] | undefined = await loadBatch();
  let cursor: LogCursor | undefined;
  let cancelled = false;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(header));
    },
    async pull(controller) {
      const rows = firstBatch ?? await loadBatch(cursor);
      firstBatch = undefined;
      if (cancelled) return;

      const last = rows.at(-1);
      if (last) {
        cursor = { id: last.id, cursorTime: last.cursorTime };
        controller.enqueue(encoder.encode(`\n${rows.map(formatRow).join("\n")}`));
      }

      if (rows.length < LOG_CSV_BATCH_SIZE) controller.close();
    },
    cancel() {
      cancelled = true;
      firstBatch = undefined;
    },
  }, { highWaterMark: 0 });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
