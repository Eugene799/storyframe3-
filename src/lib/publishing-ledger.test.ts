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

function findButtons(node: ReactNode, buttons: ButtonElement[] = []): ButtonElement[] {
  if (Array.isArray(node)) {
    for (const child of node) findButtons(child, buttons);
    return buttons;
  }
  if (!isValidElement(node)) return buttons;
  if (node.type === 'button') {
    buttons.push(node as ButtonElement);
    return buttons;
  }
  if (typeof node.type === 'function') {
    return findButtons((node.type as (props: unknown) => ReactNode)(node.props), buttons);
  }
  return findButtons((node.props as { children?: ReactNode }).children, buttons);
}

function findButton(node: ReactNode, label?: string): ButtonElement | null {
  const buttons = findButtons(node);
  return label ? buttons.find((button) => button.props.children === label) || null : buttons[0] || null;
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

test('publishing ledger opens YouTube reconnect from blocked OAuth job', () => {
  let reconnectCalls = 0;
  const tree = PublishingLedger({
    jobs: [
      {
        ...failedJob,
        id: 43,
        status: 'blocked_oauth',
      },
    ],
    idToken: 'req-token',
    requeuingJobId: null,
    setRequeuingJobId: () => {},
    setBanner: () => {},
    refreshWorkspace: async () => {},
    onReconnect: () => {
      reconnectCalls += 1;
    },
  });

  const button = findButton(tree, 'Reconnect YouTube & Refresh Token');
  assert.ok(button);
  button.props.onClick?.();
  assert.equal(reconnectCalls, 1);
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

test('publishing ledger requeues only blocked YouTube jobs from the Requeue all button', async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const refreshCalls: string[] = [];
  const banners: PublishingActionBanner[] = [];
  let requeuingJobId: number | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const tree = PublishingLedger({
      jobs: [
        { ...failedJob, id: 201, status: 'blocked_oauth' },
        { ...failedJob, id: 202, platform: 'YouTube Shorts', status: 'blocked_oauth' },
        { ...failedJob, id: 203, platform: 'TikTok', status: 'blocked_oauth' },
        { ...failedJob, id: 204, status: 'failed' },
        { ...failedJob, id: 205, status: 'published' },
      ],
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
      },
    });

    const button = findButton(tree, 'Requeue all blocked YouTube jobs');
    assert.ok(button);
    await button.props.onClick?.();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(
    requests.map((request) => JSON.parse(String(request.init?.body))),
    [
      { action: 'requeue_publishing_job', jobId: 201 },
      { action: 'requeue_publishing_job', jobId: 202 },
    ]
  );
  assert.ok(requests.every((request) => request.url === '/api/auto-publisher'));
  assert.equal(
    (requests[0].init?.headers as Record<string, string>).Authorization,
    'Bearer req-token'
  );
  assert.deepEqual(refreshCalls, ['req-token']);
  assert.equal(requeuingJobId, null);
  assert.deepEqual(banners, [
    {
      type: 'success',
      message: 'Requeued 2 blocked YouTube jobs. They will publish on the next worker pass.',
    },
  ]);
});

test('Requeue all button locks in-flight clicks and requeues duplicate rows once', async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const refreshCalls: string[] = [];
  const banners: PublishingActionBanner[] = [];
  let requeuingJobId: number | null = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    await new Promise((resolve) => setTimeout(resolve, 10));
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const tree = PublishingLedger({
      jobs: [
        { ...failedJob, id: 301, status: 'blocked_oauth' },
        { ...failedJob, id: 301, status: 'blocked_oauth' },
        { ...failedJob, id: 302, platform: 'YouTube Shorts', status: 'blocked_oauth' },
      ],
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
      },
    });

    const button = findButton(tree, 'Requeue all blocked YouTube jobs');
    assert.ok(button);
    const firstClick = button.props.onClick?.();
    const secondClick = button.props.onClick?.();
    await Promise.all([firstClick, secondClick]);

    assert.deepEqual(
      requests.map((request) => JSON.parse(String(request.init?.body))),
      [
        { action: 'requeue_publishing_job', jobId: 301 },
        { action: 'requeue_publishing_job', jobId: 302 },
      ]
    );
    assert.deepEqual(refreshCalls, ['req-token']);
    assert.equal(banners.length, 1);
    assert.equal(requeuingJobId, null);

    await button.props.onClick?.();
    assert.equal(requests.length, 4);
    assert.deepEqual(refreshCalls, ['req-token', 'req-token']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('single Requeue and Requeue all share a lock across overlapping clicks', async () => {
  const originalFetch = globalThis.fetch;

  const runOverlap = async (firstLabel: string, secondLabel: string) => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const refreshCalls: string[] = [];
    const banners: PublishingActionBanner[] = [];
    let requeuingJobId: number | null = null;
    globalThis.fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const tree = PublishingLedger({
      jobs: [{ ...failedJob, id: 401, status: 'blocked_oauth' }],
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
      },
    });

    const firstButton = findButton(tree, firstLabel);
    const secondButton = findButton(tree, secondLabel);
    assert.ok(firstButton);
    assert.ok(secondButton);
    const firstClick = firstButton.props.onClick?.();
    const secondClick = secondButton.props.onClick?.();
    await Promise.all([firstClick, secondClick]);
    return { requests, refreshCalls, banners, requeuingJobId };
  };

  try {
    for (const [firstLabel, secondLabel] of [
      ['Requeue & Retry Now', 'Requeue all blocked YouTube jobs'],
      ['Requeue all blocked YouTube jobs', 'Requeue & Retry Now'],
    ]) {
      const result = await runOverlap(firstLabel, secondLabel);
      assert.deepEqual(
        result.requests.map((request) => JSON.parse(String(request.init?.body))),
        [{ action: 'requeue_publishing_job', jobId: 401 }]
      );
      assert.deepEqual(result.refreshCalls, ['req-token']);
      assert.equal(result.banners.length, 1);
      assert.equal(result.requeuingJobId, null);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
