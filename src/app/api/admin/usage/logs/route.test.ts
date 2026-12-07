import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetAdminUser,
  mockSelect,
  mockFrom,
  mockLeftJoin,
  mockWhere,
  mockOrderBy,
  mockLimit,
  mockOffset,
} = vi.hoisted(() => {
  const offset = vi.fn();
  const limit = vi.fn();
  const orderBy = vi.fn(() => ({ limit }));
  const where = vi.fn<(condition: unknown) => { orderBy: typeof orderBy }>(() => ({ orderBy }));
  const leftJoin = vi.fn(() => ({ leftJoin, where }));
  const from = vi.fn(() => ({ leftJoin }));
  const select = vi.fn(() => ({ from }));

  return {
    mockGetAdminUser: vi.fn(),
    mockSelect: select,
    mockFrom: from,
    mockLeftJoin: leftJoin,
    mockWhere: where,
    mockOrderBy: orderBy,
    mockLimit: limit,
    mockOffset: offset,
  };
});

vi.mock("@/app/api/admin/middleware", () => ({
  getAdminUser: mockGetAdminUser,
  unauthorizedResponse: () => Response.json({ error: "Unauthorized" }, { status: 401 }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    select: mockSelect,
  },
}));

import { GET } from "./route";
import { LOG_CSV_BATCH_SIZE } from "@/lib/utils/log-csv";

describe("GET /api/admin/usage/logs?format=csv", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAdminUser.mockResolvedValue({ userId: "admin-1" });
    mockLimit.mockResolvedValue([
      {
        id: "log-1",
        cursorTime: "2026-01-02 03:04:05+00",
        userName: "=sum(1,2)",
        modelAlias: "gpt-4.1",
        requestType: "chat.completions",
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
        isStream: true,
        durationMs: 100,
        status: "success",
        backendId: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef",
        backendUrl: "http://gpu-1.internal:8000/v1",
        createdAt: new Date("2026-01-02T03:04:05.000Z"),
      },
    ]);
  });

  it("returns csv attachment with escaped values", async () => {
    const req = {
      url: "http://localhost/api/admin/usage/logs?startDate=2026-01-01&endDate=2026-01-31&format=csv",
    };
    const res = await GET(req as never);
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(
      'attachment; filename="usage-logs-2026-01-01-2026-01-31.csv"'
    );
    expect(body.split("\n")).toEqual([
      "id,time,user,model,type,prompt_tokens,completion_tokens,total_tokens,stream,duration_ms,status,backend_id,backend_url,prompt_preview,client_ip",
      '"log-1","2026-01-02T03:04:05.000Z","\'=sum(1,2)","gpt-4.1","chat.completions","10","20","30","true","100","success","a0b1c2d3-e4f5-4678-9012-abcdefabcdef","http://gpu-1.internal:8000/v1","",""',
    ]);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockFrom).toHaveBeenCalledTimes(1);
    expect(mockLeftJoin).toHaveBeenCalledTimes(2);
    expect(mockWhere).toHaveBeenCalledTimes(1);
    expect(mockOrderBy).toHaveBeenCalledTimes(1);
    expect(mockLimit).toHaveBeenCalledWith(LOG_CSV_BATCH_SIZE);
    expect(res.headers.get("x-accel-buffering")).toBe("no");
  });

  it("loads the next batch only as the download is consumed", async () => {
    mockLimit.mockResolvedValueOnce(Array.from({ length: LOG_CSV_BATCH_SIZE }, (_, i) => ({
      id: `first-batch-${i}`,
      cursorTime: "2026-01-02 03:04:05.010001+00",
    })));
    const res = await GET({ url: "http://localhost/api/admin/usage/logs?format=csv" } as never);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    expect(decoder.decode((await reader.read()).value)).toMatch(/^id,time,/);
    expect(decoder.decode((await reader.read()).value)).toContain(`"first-batch-${LOG_CSV_BATCH_SIZE - 1}"`);
    expect(mockLimit).toHaveBeenCalledTimes(1);

    expect(decoder.decode((await reader.read()).value)).toContain('"log-1"');
    expect(mockLimit).toHaveBeenCalledTimes(2);
    expect(await reader.read()).toEqual({ value: undefined, done: true });
  });

  it("does not query more rows after the download is cancelled", async () => {
    mockLimit.mockResolvedValueOnce(Array.from({ length: LOG_CSV_BATCH_SIZE }, (_, i) => ({
      id: `log-${i}`,
      cursorTime: null,
    })));
    const res = await GET({ url: "http://localhost/api/admin/usage/logs?format=csv" } as never);
    const reader = res.body!.getReader();

    await reader.read();
    await reader.read();
    await reader.cancel();

    expect(mockLimit).toHaveBeenCalledTimes(1);
  });

  it("applies ip filter when provided", async () => {
    const req = {
      url: "http://localhost/api/admin/usage/logs?ip=127.0.0.1&format=csv",
    };
    const res = await GET(req as never);

    expect(res.status).toBe(200);
    expect(mockWhere).toHaveBeenCalledTimes(1);
  });

  it("applies backend filter when provided", async () => {
    const req = {
      url: "http://localhost/api/admin/usage/logs?backendId=a0b1c2d3-e4f5-4678-9012-abcdefabcdef&format=csv",
    };
    const res = await GET(req as never);

    expect(res.status).toBe(200);
    expect(mockWhere).toHaveBeenCalledTimes(1);
    expect(mockWhere.mock.calls[0][0]).toBeDefined();
  });

  it("rejects an invalid backend UUID before querying", async () => {
    const req = {
      url: "http://localhost/api/admin/usage/logs?backendId=not-a-uuid&format=csv",
    };
    const res = await GET(req as never);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid backendId" });
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

it("caps the JSON usage-log page size", async () => {
  mockGetAdminUser.mockResolvedValue({ userId: "admin-1" });
  mockFrom.mockReturnValueOnce({ where: vi.fn().mockResolvedValue([{ count: 0 }]) } as never);
  mockLimit.mockReturnValueOnce({ offset: mockOffset });
  mockOffset.mockResolvedValueOnce([]);

  const res = await GET({ url: "http://localhost/api/admin/usage/logs?page=2&limit=10000" } as never);

  expect(mockLimit).toHaveBeenLastCalledWith(500);
  expect(mockOffset).toHaveBeenCalledWith(500);
  expect(await res.json()).toEqual({ data: [], total: 0, page: 2, limit: 500 });
});
