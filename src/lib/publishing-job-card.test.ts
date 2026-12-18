import test from 'node:test';
import assert from 'node:assert/strict';
import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import PublishingJobCard from '../components/PublishingJobCard.tsx';

(globalThis as { React?: typeof React }).React = React;

type ButtonElement = ReactElement<{
  children?: ReactNode;
  onClick?: () => void;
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
  return findButton((node.props as { children?: ReactNode }).children);
}

test('publishing Requeue button calls the requeue handler on click', () => {
  let requeueCalls = 0;
  const card = PublishingJobCard({
    job: {
      id: 42,
      platform: 'YouTube',
      title: 'Failed YouTube upload',
      privacyStatus: 'unlisted',
      publishedUrl: null,
      status: 'failed',
    },
    requeuing: false,
    onRequeue: () => {
      requeueCalls += 1;
    },
  });

  const button = findButton(card);
  assert.ok(button);
  assert.equal(button.props.children, 'Requeue');
  button.props.onClick?.();
  assert.equal(requeueCalls, 1);
});
