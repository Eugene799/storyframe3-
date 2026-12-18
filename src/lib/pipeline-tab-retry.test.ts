import test from 'node:test';
import assert from 'node:assert/strict';
import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import PipelineTab from '../components/operations/PipelineTab.tsx';
import type { PipelineState, PipelineStage } from '../components/operations/types.ts';

(globalThis as { React?: typeof React }).React = React;

type ButtonElement = ReactElement<{
  children?: ReactNode;
  onClick?: () => void;
}>;

function collectText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (isValidElement(node)) {
    return collectText((node.props as { children?: ReactNode }).children);
  }
  return '';
}

function findButton(node: ReactNode, label: string): ButtonElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const children = (node.props as { children?: ReactNode }).children;
  if (node.type === 'button' && collectText(children).trim() === label) {
    return node as ButtonElement;
  }
  return findButton((node.props as { children?: ReactNode }).children, label);
}

function stage(overrides: Partial<PipelineStage>): PipelineStage {
  return {
    stage: 'creative_brief',
    jobId: 1,
    status: 'completed',
    progress: 100,
    attempt: 1,
    retryCount: 0,
    elapsedMs: 1200,
    providerName: 'storyframe_orchestrator',
    modelName: 'deterministic-storyboard-v2',
    errorInfo: null,
    actionableError: null,
    completedScenes: 0,
    totalScenes: 0,
    ...overrides,
  };
}

const failedPipeline: PipelineState = {
  project: {
    id: 11,
    title: 'Retry Test Project',
    status: 'failed',
    progress: 40,
    aspectRatio: '16:9',
    targetDurationSec: 60,
  },
  stages: [
    stage({}),
    stage({
      stage: 'asset_generation',
      jobId: 2,
      status: 'failed',
      progress: 30,
      providerName: 'cloudflare_workers_ai',
      errorInfo: 'Provider timeout',
      actionableError: 'Provider timeout',
      completedScenes: 1,
      totalScenes: 3,
    }),
  ],
  failedStage: 'asset_generation',
  totalProgress: 40,
  totalCostUsd: 0.12,
  totalEstimatedCostUsd: 0.45,
};

test('Production Ops pipeline tab retries the failed stage with the stage name', () => {
  const calls: Array<[string, string | undefined]> = [];
  const onAction = (action: 'resume' | 'retry' | 'cancel', targetStage?: string) => {
    calls.push([action, targetStage]);
    return Promise.resolve();
  };

  const tree = PipelineTab({
    activeProjectId: 11,
    loading: false,
    pipeline: failedPipeline,
    onAction,
  });

  const globalRetryButton = findButton(tree, 'Retry failed stage');
  const stageRetryButton = findButton(tree, 'Retry asset_generation only');
  assert.ok(globalRetryButton);
  assert.ok(stageRetryButton);

  globalRetryButton.props.onClick?.();
  stageRetryButton.props.onClick?.();

  assert.deepEqual(calls, [
    ['retry', 'asset_generation'],
    ['retry', 'asset_generation'],
  ]);
});
