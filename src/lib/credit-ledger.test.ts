import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let ledger: typeof import('./credit-ledger.ts');

const USER_UID = 'credit-ledger-transaction-test';

before(async () => {
  harness = await startPostgresTestHarness();
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  ledger = await import('./credit-ledger.ts');
});

beforeEach(async () => {
  await harness.reset();
  await db.insert(schema.profiles).values({
    uid: USER_UID,
    email: 'credit-ledger@example.com',
    planTier: 'draft_starter',
    creditsRemaining: 10,
  });
  await db.insert(schema.userSettings).values({ userUid: USER_UID });
});

after(async () => {
  await createPool().end().catch(() => undefined);
  await harness.stop();
});

test('credit deduction rolls back the balance when its ledger insert fails', async () => {
  await assert.rejects(
    ledger.checkAndDeductCredits({
      userUid: USER_UID,
      creditsRequired: 4,
      operationType: 'generate_image',
      metadata: { unsupported: BigInt(1) },
    })
  );

  const [profile] = await db.select().from(schema.profiles).where(eq(schema.profiles.uid, USER_UID));
  const transactions = await db.select().from(schema.creditTransactions).where(eq(schema.creditTransactions.userUid, USER_UID));
  assert.equal(profile.creditsRemaining, 10);
  assert.equal(transactions.length, 0);
});

test('concurrent deductions cannot overspend the same balance', async () => {
  const attempts = await Promise.allSettled([
    ledger.checkAndDeductCredits({
      userUid: USER_UID,
      creditsRequired: 7,
      operationType: 'generate_video',
    }),
    ledger.checkAndDeductCredits({
      userUid: USER_UID,
      creditsRequired: 7,
      operationType: 'generate_video',
    }),
  ]);

  assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((item) => item.status === 'rejected').length, 1);
  const [profile] = await db.select().from(schema.profiles).where(eq(schema.profiles.uid, USER_UID));
  const transactions = await db.select().from(schema.creditTransactions).where(eq(schema.creditTransactions.userUid, USER_UID));
  assert.equal(profile.creditsRemaining, 3);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].creditsDelta, -7);
});

test('failed Stripe entitlement writes roll back the event claim and allow retry', async () => {
  await harness.pglite.exec(`
    CREATE FUNCTION reject_credit_ledger_insert() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'injected credit ledger failure';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER reject_credit_ledger_insert
      BEFORE INSERT ON credit_transactions
      FOR EACH ROW EXECUTE FUNCTION reject_credit_ledger_insert();
  `);

  await assert.rejects(
    ledger.processVerifiedStripeWebhookEvent({
      eventId: 'evt_transaction_rollback',
      eventType: 'invoice.paid',
      targetUid: USER_UID,
      targetPlanId: 'studio_pro',
    })
  );

  let [profile] = await db.select().from(schema.profiles).where(eq(schema.profiles.uid, USER_UID));
  let events = await db.select().from(schema.stripeWebhookEvents).where(eq(schema.stripeWebhookEvents.eventId, 'evt_transaction_rollback'));
  assert.equal(profile.planTier, 'draft_starter');
  assert.equal(profile.creditsRemaining, 10);
  assert.equal(events.length, 0);

  await harness.pglite.exec(`
    DROP TRIGGER reject_credit_ledger_insert ON credit_transactions;
    DROP FUNCTION reject_credit_ledger_insert();
  `);

  const retried = await ledger.processVerifiedStripeWebhookEvent({
    eventId: 'evt_transaction_rollback',
    eventType: 'invoice.paid',
    targetUid: USER_UID,
    targetPlanId: 'studio_pro',
  });
  assert.equal(retried.duplicate, false);
  [profile] = await db.select().from(schema.profiles).where(eq(schema.profiles.uid, USER_UID));
  events = await db.select().from(schema.stripeWebhookEvents).where(eq(schema.stripeWebhookEvents.eventId, 'evt_transaction_rollback'));
  assert.equal(profile.planTier, 'draft_pro');
  assert.equal(events.length, 1);
});
