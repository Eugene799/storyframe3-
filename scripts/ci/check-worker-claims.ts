/**
 * CI check for the temporary PostgreSQL job. It proves that the release
 * migrations created the queue columns and that both workers claim a job
 * exactly once.
 */
import assert from 'node:assert/strict';
import { createPool } from '../../src/db/index.ts';
import { claimNextRenderJob } from '../../src/lib/render-worker.ts';
import { claimDuePublishingJobs } from '../../src/lib/auto-publisher.ts';

const pool = createPool();
const uid = `ci_claims_${Date.now()}`;
const srt = '1\n00:00:00,000 --> 00:00:02,000\nCI subtitle line';

async function main() {
  const columns = await pool.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'render_jobs' AND column_name IN ('lease_expires_at', 'attempts', 'input_json'))
          OR (table_name = 'publishing_jobs' AND column_name IN ('subtitles_srt', 'updated_at'))
        )`
  );
  const found = new Set(columns.rows.map((row) => `${row.table_name}.${row.column_name}`));
  for (const required of [
    'render_jobs.lease_expires_at',
    'render_jobs.attempts',
    'render_jobs.input_json',
    'publishing_jobs.subtitles_srt',
    'publishing_jobs.updated_at',
  ]) {
    assert.ok(found.has(required), `Migration column is missing: ${required}`);
  }

  await pool.query('INSERT INTO profiles (uid, email) VALUES ($1, $2)', [
    uid,
    `${uid}@ci.test`,
  ]);
  const project = await pool.query<{ id: number }>(
    'INSERT INTO projects (user_uid, title) VALUES ($1, $2) RETURNING id',
    [uid, 'CI worker claim project']
  );
  const projectId = project.rows[0].id;

  const renderJob = await pool.query<{ id: number }>(
    `INSERT INTO render_jobs (user_uid, project_id, status, progress)
     VALUES ($1, $2, 'queued', 0)
     RETURNING id`,
    [uid, projectId]
  );
  const renderJobId = renderJob.rows[0].id;

  const dueJob = await pool.query<{ id: number }>(
    `INSERT INTO publishing_jobs
       (user_uid, project_id, platform, title, description, tags_json,
        subtitles_srt, status, scheduled_at, idempotency_key)
     VALUES ($1, $2, 'TikTok', 'CI due post', 'CI description', $3::jsonb,
             $4, 'scheduled', now() - interval '1 minute', $5)
     RETURNING id`,
    [
      uid,
      projectId,
      JSON.stringify({ platform_id: 'tiktok', skip_live_apis: false }),
      srt,
      `${uid}:due`,
    ]
  );
  const dueJobId = dueJob.rows[0].id;

  const simulatedJob = await pool.query<{ id: number }>(
    `INSERT INTO publishing_jobs
       (user_uid, project_id, platform, title, description, tags_json,
        subtitles_srt, status, scheduled_at, idempotency_key)
     VALUES ($1, $2, 'YouTube', 'CI simulated post', 'CI description',
             '{"platform_id":"youtube","skip_live_apis":true}'::jsonb,
             '', 'scheduled', now() - interval '2 minutes', $3)
     RETURNING id`,
    [uid, projectId, `${uid}:simulated`]
  );
  const simulatedJobId = simulatedJob.rows[0].id;

  const futureJob = await pool.query<{ id: number }>(
    `INSERT INTO publishing_jobs
       (user_uid, project_id, platform, title, description, tags_json,
        subtitles_srt, status, scheduled_at, idempotency_key)
     VALUES ($1, $2, 'Instagram Reels', 'CI future post', 'CI description',
             '{"platform_id":"instagram_reels","skip_live_apis":false}'::jsonb,
             '', 'scheduled', now() + interval '1 hour', $3)
     RETURNING id`,
    [uid, projectId, `${uid}:future`]
  );
  const futureJobId = futureJob.rows[0].id;

  const firstRenderClaim = await claimNextRenderJob();
  assert.ok(firstRenderClaim, 'The render worker did not claim the queued render job.');
  assert.equal(firstRenderClaim.id, renderJobId);
  assert.equal(firstRenderClaim.status, 'rendering');
  assert.equal(firstRenderClaim.attempts, 1);
  assert.ok(firstRenderClaim.leaseExpiresAt, 'The claimed render job has no lease.');
  assert.equal(await claimNextRenderJob(), null, 'The render job was claimed twice.');

  const firstPublishingClaim = await claimDuePublishingJobs({ maxJobs: 10 });
  assert.equal(firstPublishingClaim.length, 1, 'The publishing worker must claim one due job.');
  assert.equal(firstPublishingClaim[0].id, dueJobId);
  assert.equal(firstPublishingClaim[0].status, 'uploading');
  assert.equal(firstPublishingClaim[0].subtitlesSrt, srt);
  assert.equal(
    (await claimDuePublishingJobs({ maxJobs: 10 })).length,
    0,
    'The publishing job was claimed twice.'
  );

  const statuses = await pool.query<{ id: number; status: string }>(
    'SELECT id, status FROM publishing_jobs WHERE user_uid = $1',
    [uid]
  );
  const statusById = new Map(statuses.rows.map((row) => [row.id, row.status]));
  assert.equal(statusById.get(simulatedJobId), 'scheduled', 'Simulated jobs must stay scheduled.');
  assert.equal(statusById.get(futureJobId), 'scheduled', 'Future jobs must stay scheduled.');

  console.log('Worker claim checks passed: render queue and due publishing jobs.');
}

try {
  await main();
} catch (error) {
  console.error('Worker claim check failed:', error);
  process.exitCode = 1;
} finally {
  await pool.query('DELETE FROM profiles WHERE uid = $1', [uid]).catch(() => {});
  await pool.end().catch(() => {});
}
