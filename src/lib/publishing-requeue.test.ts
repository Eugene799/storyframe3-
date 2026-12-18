import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeReconnectBanner,
  countBlockedYouTubeJobs,
} from './publishing-requeue.ts';

test('countBlockedYouTubeJobs counts only blocked YouTube jobs', () => {
  assert.equal(
    countBlockedYouTubeJobs([
      { status: 'blocked_oauth', platform: 'YouTube' },
      { status: 'blocked_oauth', platform: 'YouTube Shorts' },
      { status: 'failed', platform: 'YouTube' },
      { status: 'blocked_oauth', platform: 'TikTok' },
    ]),
    2
  );
});

test('YouTube reconnect banner guides users to requeue blocked jobs', () => {
  assert.deepEqual(buildYouTubeReconnectBanner(1), {
    type: 'success',
    message: 'YouTube channel reconnected. Requeue your 1 blocked YouTube job below.',
  });
  assert.deepEqual(buildYouTubeReconnectBanner(2), {
    type: 'success',
    message: 'YouTube channel reconnected. Requeue your 2 blocked YouTube jobs below.',
  });
});

test('YouTube reconnect banner keeps the connection message when no jobs are blocked', () => {
  assert.deepEqual(buildYouTubeReconnectBanner(0), {
    type: 'success',
    message:
      'YouTube Channel OAuth 2.0 connected and encrypted (AES-256-GCM) in Cloud SQL user_settings.',
  });
});
