import test from 'node:test';
import assert from 'node:assert/strict';
import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PublishingJobCard from '../components/PublishingJobCard.tsx';

(globalThis as { React?: typeof React }).React = React;

type ButtonElement = ReactElement<{
  children?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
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
  return findButtons((node.props as { children?: ReactNode }).children, buttons);
}

function findButton(node: ReactNode, label?: string): ButtonElement | null {
  const buttons = findButtons(node);
  return label ? buttons.find((button) => button.props.children === label) || null : buttons[0] || null;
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
  assert.equal(button.props.children, 'Requeue & Retry Now');
  button.props.onClick?.();
  assert.equal(requeueCalls, 1);
});

test('blocked YouTube OAuth card shows Reconnect YouTube action', () => {
  let reconnectCalls = 0;
  const blockedJob = {
    id: 43,
    platform: 'YouTube',
    title: 'Blocked YouTube upload',
    privacyStatus: 'unlisted',
    publishedUrl: null,
    status: 'blocked_oauth',
    errorMessage: 'YouTube authorization is no longer valid. Reconnect your YouTube channel.',
  };
  const onReconnect = () => {
    reconnectCalls += 1;
  };

  const busyCard = PublishingJobCard({
    job: blockedJob,
    requeuing: false,
    onRequeue: () => {},
    reconnecting: true,
    onReconnect,
  });
  assert.match(
    renderToStaticMarkup(busyCard),
    /YouTube authorization is no longer valid\. Reconnect your YouTube channel\./
  );
  const reconnectButton = findButton(busyCard, 'Opening YouTube...');
  assert.ok(reconnectButton);
  assert.equal(reconnectButton.props.disabled, true);
  assert.ok(findButton(busyCard, 'Requeue & Retry Now'));

  const readyCard = PublishingJobCard({
    job: blockedJob,
    requeuing: false,
    onRequeue: () => {},
    onReconnect,
  });
  const readyButton = findButton(readyCard, 'Reconnect YouTube & Refresh Token');
  assert.ok(readyButton);
  readyButton.props.onClick?.();
  assert.equal(reconnectCalls, 1);
});
