import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { createServiceRoleClient, type ServerClient } from "@/lib/supabase/server";
import * as cleanup from "@/app/api/idempotency/cleanup/route";
import * as reconciliation from "@/app/api/settlement/reconciliation-worker/cron/route";

jest.mock("@/lib/supabase/server", () => ({ createServiceRoleClient: jest.fn() }));

const secret = "test-scheduler-secret";
const root = path.resolve(__dirname, "../..");
const config = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")) as {
  crons?: { path: string; schedule: string }[];
};
const jobs = [
  {
    name: "Idempotency retention cleanup",
    path: "/api/idempotency/cleanup",
    schedule: "15 4 * * *",
    methods: ["GET", "POST"],
    handlers: cleanup,
  },
  {
    name: "Settlement reconciliation",
    path: "/api/settlement/reconciliation-worker/cron",
    schedule: "0 6 * * *",
    methods: ["GET"],
    handlers: reconciliation,
  },
];

it("keeps all Vercel jobs within the Hobby daily limit", () => {
  expect(config.crons).toContainEqual({ path: "/api/webhooks/dispatch", schedule: "0 7 * * *" });
  for (const cron of config.crons ?? []) {
    expect(cron.schedule).toMatch(/^([0-9]|[1-5][0-9]) ([0-9]|1[0-9]|2[0-3]) \* \* \*$/);
  }
});

let previousSecret: string | undefined;
beforeEach(() => {
  previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = secret;
  jest.mocked(createServiceRoleClient).mockReset();
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  if (previousSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = previousSecret;
  jest.restoreAllMocks();
});

function schedulerRequest(jobPath: string, credential?: string) {
  const headers = new Headers({ "user-agent": "vercel-cron/1.0" });
  if (credential) headers.set("authorization", `Bearer ${credential}`);
  return new NextRequest(`https://scheduler.example${jobPath}`, { method: "GET", headers });
}

describe.each(jobs)("$name", (job) => {
  it("has one schedule at the required cadence and the expected HTTP methods", () => {
    const scheduled = (config.crons ?? []).filter(cron => cron.path === job.path);
    expect(scheduled).toEqual([{ path: job.path, schedule: job.schedule }]);
    expect(fs.existsSync(path.join(root, "app", job.path.slice(1), "route.ts"))).toBe(true);
    const methods = Object.entries(job.handlers)
      .filter(([name, handler]) => /^[A-Z]+$/.test(name) && typeof handler === "function")
      .map(([name]) => name).sort();
    expect(methods).toEqual(job.methods);
    expect(methods).toContain("GET");
  });

  it.each([
    ["a missing bearer", undefined],
    ["an invalid bearer", "wrong-scheduler-secret"],
  ])("rejects %s without touching the database", async (_description, credential) => {
    expect((await job.handlers.GET(schedulerRequest(job.path, credential))).status).toBe(401);
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });

  it("rejects even an otherwise valid request if CRON_SECRET is absent", async () => {
    delete process.env.CRON_SECRET;
    expect((await job.handlers.GET(schedulerRequest(job.path, secret))).status).toBe(401);
    expect(createServiceRoleClient).not.toHaveBeenCalled();
  });
});

it("cleans up disposable expired data and logs a separate successful no-work run", async () => {
  const records = [{ key: "abandoned", expired: true }, { key: "current", expired: false }];
  const rpc = jest.fn(async (_name: string, _args: unknown) => {
    const stalePendingDeleted = records.filter(row => row.expired).length;
    records.splice(0, records.length, ...records.filter(row => !row.expired));
    return { data: { redacted: 0, deleted: 0, stale_pending_deleted: stalePendingDeleted }, error: null };
  });
  jest.mocked(createServiceRoleClient).mockReturnValue({ rpc } as unknown as ServerClient);
  const invoke = () => cleanup.GET(schedulerRequest(jobs[0].path, secret));

  const first = await invoke();
  expect(first.status).toBe(200);
  expect((await first.json()).data.stalePendingDeleted).toBe(1);
  expect(rpc.mock.calls[0][0]).toBe("purge_idempotency_records");
  expect(records).toEqual([{ key: "current", expired: false }]);

  const repeat = await invoke();
  expect(repeat.status).toBe(200);
  expect((await repeat.json()).data.stalePendingDeleted).toBe(0);
  expect(console.info).toHaveBeenCalledWith(expect.stringContaining('"event":"run-started"'));
  expect(console.info).toHaveBeenCalledWith(expect.stringMatching(/"event":"run-succeeded".*"stalePendingDeleted":0/));
});

it("does not report cleanup success if the database client is unavailable", async () => {
  jest.mocked(createServiceRoleClient).mockReturnValue(null);
  const response = await cleanup.GET(schedulerRequest(jobs[0].path, secret));
  expect(response.status).toBe(503);
  expect(console.info).not.toHaveBeenCalledWith(expect.stringContaining('"event":"run-succeeded"'));
});

it("claims a disposable reconciliation job and persists scheduled completion, including an empty run", async () => {
  const job = {
    id: "job-1", amount_stroops: "10000000", backoff_ms: 5000, attempts: 0,
    tx_hash: "a".repeat(64), status: "not_submitted", lease_token: "fixture-lease",
  };
  const claim = jest.fn(async () => ({ data: job.status === "not_submitted" ? [{ ...job }] : [], error: null }));
  const insert = jest.fn(async (_record: unknown) => ({ error: null }));
  jest.mocked(createServiceRoleClient).mockReturnValue({
    rpc: claim,
    from: (table: string) => {
      if (table === "reconciliation_worker_runs") return { insert };
      if (table === "settlement_intents") {
        return { select: () => ({ in: () => ({ order: () => ({
          limit: async () => ({ data: [], error: null }),
        }) }) }) };
      }
      expect(table).toBe("reconciliation_queue");
      return {
        update: (updates: Partial<typeof job>) => ({
          eq: (_idColumn: string, id: string) => ({
            eq: (_leaseColumn: string, token: string) => ({
              select: async () => {
                expect({ id, token }).toEqual({ id: job.id, token: job.lease_token });
                Object.assign(job, updates);
                return { data: [{ id }], error: null };
              },
            }),
          }),
        }),
      };
    },
  } as unknown as ServerClient);
  const invoke = () => reconciliation.GET(schedulerRequest(jobs[1].path, secret));

  const first = await invoke();
  expect(first.status).toBe(200);
  expect((await first.json()).run).toMatchObject({ trigger: "schedule", processed: 1, outcome: "succeeded" });
  expect(claim).toHaveBeenCalledWith("claim_reconciliation_jobs", expect.objectContaining({ p_batch_size: 15 }));
  expect(job).toMatchObject({ status: "submitted_not_confirmed", lease_token: null });

  const second = await invoke();
  expect(second.status).toBe(200);
  expect((await second.json()).run).toMatchObject({ trigger: "schedule", processed: 0, outcome: "succeeded" });
  expect(insert).toHaveBeenNthCalledWith(1, expect.objectContaining({ trigger: "schedule", processed: 1, outcome: "succeeded" }));
  expect(insert).toHaveBeenNthCalledWith(2, expect.objectContaining({ trigger: "schedule", processed: 0, outcome: "succeeded" }));
});
