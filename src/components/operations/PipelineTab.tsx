'use client';

import type { PipelineState } from './types.ts';
import { formatMs, primaryButton, secondaryButton, statusTone } from './ui.ts';

interface PipelineTabProps {
  activeProjectId: number | null;
  loading: boolean;
  pipeline: PipelineState | null;
  onAction: (action: 'resume' | 'retry' | 'cancel', stage?: string) => Promise<void>;
}

export default function PipelineTab({
  activeProjectId,
  loading,
  pipeline,
  onAction,
}: PipelineTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Pipeline Job Dashboard</h3>
          <p className="text-[11px] text-slate-400">
            Stage status, progress, provider, elapsed time, and actionable errors. Retry one
            failed stage without restarting completed stages.
          </p>
        </div>
        {pipeline && (
          <div className="flex gap-2">
            {pipeline.failedStage && (
              <button
                type="button"
                className={primaryButton}
                onClick={() => void onAction('retry', pipeline.failedStage || undefined)}
              >
                Retry failed stage
              </button>
            )}
            {(pipeline.project.status === 'failed' ||
              pipeline.project.status === 'cancelled') &&
              !pipeline.failedStage && (
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => void onAction('resume')}
                >
                  Resume pipeline
                </button>
              )}
            {pipeline.project.status !== 'completed' && pipeline.project.status !== 'cancelled' && (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => void onAction('cancel')}
              >
                Cancel pipeline
              </button>
            )}
          </div>
        )}
      </div>
      {!activeProjectId ? (
        <p className="text-xs text-slate-400">Select a project to inspect its pipeline jobs.</p>
      ) : !pipeline ? (
        <p className="text-xs text-slate-400">{loading ? 'Loading pipeline...' : 'No pipeline loaded.'}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Status</div>
              <div className="text-sm font-bold text-white">{pipeline.project.status}</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Progress</div>
              <div className="text-sm font-bold text-white font-mono">{pipeline.totalProgress}%</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Actual / Estimated</div>
              <div className="text-sm font-bold text-white font-mono">
                ${pipeline.totalCostUsd.toFixed(2)} / ${pipeline.totalEstimatedCostUsd.toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Stages</div>
              <div className="text-sm font-bold text-white font-mono">{pipeline.stages.length}/12</div>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pipeline.stages.map((stage) => (
              <div
                key={stage.stage}
                className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white">
                    {stage.stage} <span className="text-slate-500 font-mono">#{stage.jobId}</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusTone(stage.status)}`}>
                    {stage.status}
                  </span>
                </div>
                <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-amber-500"
                    style={{ width: `${Math.max(0, Math.min(100, stage.progress))}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-1 text-[10px] font-mono text-slate-400">
                  <span>Provider: {stage.providerName}</span>
                  <span>Model: {stage.modelName}</span>
                  <span>Elapsed: {formatMs(stage.elapsedMs)}</span>
                  <span>Retries: {stage.retryCount}</span>
                  <span>Progress: {stage.progress}%</span>
                  <span>
                    Scenes: {stage.totalScenes > 0 ? `${stage.completedScenes}/${stage.totalScenes}` : 'n/a'}
                  </span>
                </div>
                {stage.actionableError && (
                  <div className="p-2 rounded border border-rose-800/60 bg-rose-950/30 text-[11px] text-rose-200">
                    {stage.actionableError}
                  </div>
                )}
                {stage.status === 'failed' && (
                  <button
                    type="button"
                    className={primaryButton}
                    onClick={() => void onAction('retry', stage.stage)}
                  >
                    Retry {stage.stage} only
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
