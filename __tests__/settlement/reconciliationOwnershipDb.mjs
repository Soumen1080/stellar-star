import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const db = new PGlite({ extensions: { pgcrypto } });
const expense = "11111111-1111-4111-8111-111111111111";
const intent = "22222222-2222-4222-8222-222222222222";
const hash = "a".repeat(64);
const claim = async (worker, limit, wallet) => {
  const { rows } = await db.query(
    "SELECT id, expense_id, lease_token FROM public.claim_reconciliation_jobs($1, $2, 15, $3)",
    [worker, limit, wallet],
  );
  return rows;
};
const finish = async (job, ledger) => {
  const { rows } = await db.query("SELECT public.finish_reconciliation_job($1, $2, $3, false) AS finished",
    [job.id, job.lease_token, ledger]);
  return rows[0].finished;
};
const expire = async id => db.query(
  "UPDATE public.reconciliation_queue SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [id]
);

try {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  await db.exec(fs.readFileSync(new URL("../../supabase-setup.sql", import.meta.url), "utf8"));
  await db.query(
    `INSERT INTO public.expenses (id, title, split_mode, total_amount, paid_by_member_id, created_by_wallet, shares)
     VALUES ($1, 'Payment fixture', 'equal', '1', 'payer', 'PAYER',
       '[{"memberId":"member","amount":"1","paid":false}]')`, [expense]
  );
  await db.query(
    `INSERT INTO public.settlement_intents
       (id, idempotency_key, trip_id, expense_id, member_id, payer_wallet, member_wallet,
        amount, status, tx_hash, created_by_wallet)
     VALUES ($1, 'payment-fixture', 'trip', $2, 'member', 'PAYER', 'MEMBER', '1', 'submitted', $3, 'MEMBER')`,
    [intent, expense, hash]
  );
  await db.query(
    `INSERT INTO public.reconciliation_queue
       (expense_id, intent_id, trip_id, member_id, payer_wallet, member_wallet, amount, amount_stroops,
        status, attempts, tx_hash, next_attempt_at)
     VALUES
       ('other-expense', NULL, 'trip', 'other', 'OUTSIDE', 'ANOTHER', '1', 10000000, 'not_submitted', 0, NULL, '2024-01-01'),
       ($1, $2, 'trip', 'member', 'PAYER', 'MEMBER', '1', 10000000, 'confirmed_not_recorded', 2, $3, '2024-01-02'),
       ('payer-fixture', NULL, 'trip', 'other', 'MEMBER', 'ANOTHER', '1', 10000000, 'not_submitted', 0, NULL, '2024-01-03')`,
    [expense, intent, hash]
  );
  await db.exec("SET ROLE authenticated");
  await assert.rejects(claim("unauthorized", 1, "MEMBER"), /permission denied/);
  await db.exec("RESET ROLE; SET ROLE service_role");
  const originalClaims = await claim("original", 1, "MEMBER");
  assert.equal(originalClaims.length, 1);
  const [original] = originalClaims;
  assert.equal(original.expense_id, expense);
  assert.deepEqual((await claim("scoped-next", 5, "MEMBER")).map(job => job.expense_id), ["payer-fixture"]);

  await db.exec("RESET ROLE");
  await expire(original.id);
  await db.exec("SET ROLE service_role");
  assert.equal((await db.query("SELECT public.heartbeat_reconciliation_job($1, $2, 15) AS held",
    [original.id, original.lease_token])).rows[0].held, false);
  assert.equal(await finish(original, 111), false);

  const replacementClaims = await claim("replacement", 1, "MEMBER");
  assert.equal(replacementClaims.length, 1);
  const [replacement] = replacementClaims;
  assert.equal(replacement.id, original.id);
  assert.notEqual(replacement.lease_token, original.lease_token);
  assert.equal(await finish(replacement, 222), true);
  assert.equal(await finish(original, 111), false);
  assert.equal(await finish(replacement, 222), false);
  await db.exec("RESET ROLE");

  const { rows: [state] } = await db.query(`
    SELECT q.status, q.ledger::int AS ledger, q.attempts, q.lease_owner, q.lease_recoveries,
           e.shares->0->>'txHash' AS hash, e.settled, i.status AS intent_status,
           (SELECT count(*)::int FROM public.financial_transition_events f WHERE f.expense_id = e.id) AS payments
    FROM public.reconciliation_queue q JOIN public.expenses e ON e.id::text = q.expense_id
    JOIN public.settlement_intents i ON i.id = q.intent_id
    WHERE q.id = $1`, [original.id]);
  assert.deepEqual(state, {
    status: "recorded", ledger: 222, attempts: 2, lease_owner: null, lease_recoveries: 1,
    hash, settled: true, intent_status: "recorded", payments: 1,
  });
  assert.equal((await db.query(`SELECT claim_count FROM public.reconciliation_queue WHERE expense_id = 'other-expense'`))
    .rows[0].claim_count, 0);
} finally {
  await db.close();
}
