import test from 'node:test';
import assert from 'node:assert/strict';
import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import PublishingLedger from '../components/PublishingLedger.tsx';
import type { PublishingActionBanner } from './publishing-requeue.ts';

(globalThis as { React?: typeof React }).React = React;

type ButtonElement = ReactElement<{
  children?: ReactNode;
  onClick?: () => void | Promise<void>;
}>;

function findButton(node: ReactNode): ButtonElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === 'button') return node as ButtonElement;
  if (typeof node.type === 'function') {
    return findButton((node.type as (props: unknown) => ReactNode)(node.props));
  }
  return findButton((node.props as { children?: ReactNode }).children);
}

const failedJob = {
  id: 42,
  platform: 'YouTube',
  title: 'Failed YouTube upload',
  privacyStatus: 'unlisted',
  publishedUrl: null,
  status: 'failed',
};

async function clickRequeue(respond: () => Response) {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const refreshCalls: string[] = [];
  const banners: PublishingActionBanner[] = [];
  let requeuingJobId: number | null = null;
  let requeuingDuringRefresh: number | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return respond();
  };

  try {
    const tree = PublishingLedger({
      jobs: [failedJob],
      idToken: 'req-token',
      requeuingJobId,
      setRequeuingJobId: (jobId) => {
        requeuingJobId = jobId;
      },
      setBanner: (banner) => {
        banners.push(banner);
      },
      refreshWorkspace: async (token) => {
        refreshCalls.push(token);
        requeuingDuringRefresh = requeuingJobId;
      },
    });
    const button = findButton(tree);
    assert.ok(button);
    await button.props.onClick?.();
  } finally {
    globalThis.fetch = originalFetch;
  }

  return { requests, refreshCalls, banners, requeuingDuringRefresh, requeuingJobId };
}

test('publishing card Requeue click posts, refreshes workspace, and sets success banner', async () => {
  const { requests, refreshCalls, banners, requeuingDuringRefresh, requeuingJobId } =
    await clickRequeue(
      () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/auto-publisher');
  assert.equal(requests[0].init?.method, 'POST');
  assert.equal(
    (requests[0].init?.headers as Record<string, string>).Authorization,
    'Bearer req-token'
  );
  assert.deepEqual(JSON.parse(String(requests[0].init?.body)), {
    action: 'requeue_publishing_job',
    jobId: 42,
  });
  assert.deepEqual(refreshCalls, ['req-token']);
  assert.equal(requeuingDuringRefresh, 42);
  assert.equal(requeuingJobId, null);
  assert.deepEqual(banners, [
    {
      type: 'success',
      message: 'Requeued YouTube post. It will publish on the next worker pass.',
    },
  ]);
});

test('publishing card Requeue click shows API error banner without refreshing', async () => {
  const { refreshCalls, banners, requeuingJobId } = await clickRequeue(
    () =>
      new Response(JSON.stringify({ error: 'Job cannot be requeued right now.' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      })
  );

  assert.deepEqual(refreshCalls, []);
  assert.equal(requeuingJobId, null);
  assert.deepEqual(banners, [
    { type: 'error', message: 'Job cannot be requeued right now.' },
  ]);
});
