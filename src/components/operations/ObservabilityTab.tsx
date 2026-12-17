'use client';

import type { ObservabilityOverview } from './types.ts';
import { formatMs, secondaryButton } from './ui.ts';

interface ObservabilityTabProps {
  loading: boolean;
  observability: ObservabilityOverview | null;
  onRefresh: () => Promise<void>;
}

export default function ObservabilityTab({
  loading,
  observability,
  onRefresh,
}: ObservabilityTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Observability &amp; Alerts</h3>
          <p className="text-[11px] text-slate-400">
            Structured logs, request/job IDs, latency and failure metrics, and alerts for
            repeated errors.
          </p>
        </div>
        <button type="button" className={secondaryButton} onClick={() => void onRefresh()}>
          Refresh metrics
        </button>
      </div>
      {!observability ? (
        <p className="text-xs text-slate-400">{loading ? 'Loading telemetry...' : 'No telemetry loaded.'}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Jobs</div>
              <div className="text-sm font-bold text-white font-mono">
                {observability.metrics.jobs.completed}/{observability.metrics.jobs.total} done
              </div>
              <div className="text-[10px] text-slate-400">
                {observability.metrics.jobs.failed} failed · {observability.metrics.jobs.failureRatePct}%
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Avg Job Latency</div>
              <div className="text-sm font-bold text-white font-mono">
                {formatMs(observability.metrics.jobs.averageLatencyMs)}
              </div>
              <div className="text-[10px] text-slate-400">
                {observability.metrics.jobs.stalledRunning} stalled running
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Provider Requests</div>
              <div className="text-sm font-bold text-white font-mono">
                {observability.metrics.providerRequests.failureRatePct}% failed
              </div>
              <div className="text-[10px] text-slate-400">
                avg {formatMs(observability.metrics.providerRequests.averageLatencyMs)}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Publishing / Renders</div>
              <div className="text-sm font-bold text-white font-mono">
                {observability.metrics.publishing.published} pub · {observability.metrics.publishing.failed} fail
              </div>
              <div className="text-[10px] text-slate-400">
                avg request {observability.metrics.averageRequestLatencyMs !== null ? formatMs(observability.metrics.averageRequestLatencyMs) : 'n/a'}
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-xs font-semibold text-slate-300">Alerts</div>
            {observability.alerts.length === 0 && (
              <div className="text-[11px] text-emerald-300">No active alerts.</div>
            )}
            {observability.alerts.map((alert, index) => (
              <div
                key={`${alert.code}-${index}`}
                className={`p-2 rounded border text-[11px] ${
                  alert.severity === 'critical'
                    ? 'border-rose-700 bg-rose-950/40 text-rose-200'
                    : 'border-amber-700 bg-amber-950/30 text-amber-200'
                }`}
              >
                <span className="font-semibold uppercase">{alert.severity}</span> · {alert.message}
              </div>
            ))}
          </div>
          <div className="space-y-1">
            <div className="text-xs font-semibold text-slate-300">Structured logs</div>
            <div className="max-h-64 overflow-auto space-y-1">
              {observability.logs.map((log) => (
                <div key={log.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[10px] font-mono text-slate-400">
                  <span className={log.level === 'error' ? 'text-rose-300' : log.level === 'warn' ? 'text-amber-300' : 'text-emerald-300'}>
                    {log.level.toUpperCase()}
                  </span>{' '}
                  [{log.category}] {log.message}
                  {log.requestId ? ` · req ${log.requestId.slice(0, 12)}` : ''}
                  {log.jobId ? ` · job ${log.jobId}` : ''}
                  {log.latencyMs !== null ? ` · ${log.latencyMs}ms` : ''} ·{' '}
                  {new Date(log.createdAt).toLocaleString()}
                </div>
              ))}
              {observability.logs.length === 0 && (
                <div className="text-[11px] text-slate-400">No logs recorded yet.</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
