'use client';

import type { PreflightReport } from './types.ts';
import { primaryButton, statusTone } from './ui.ts';

interface PreflightTabProps {
  loading: boolean;
  preflight: PreflightReport | null;
  onRun: () => Promise<void>;
}

export default function PreflightTab({ loading, preflight, onRun }: PreflightTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Preflight Checks</h3>
          <p className="text-[11px] text-slate-400">
            Validates missing assets, audio levels, aspect ratio, duration, captions, and
            publishing requirements before rendering or export.
          </p>
        </div>
        <button type="button" className={primaryButton} onClick={() => void onRun()}>
          Run preflight
        </button>
      </div>
      {!preflight ? (
        <p className="text-xs text-slate-400">
          {loading ? 'Running checks...' : 'Run preflight to see blockers and warnings.'}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Result</div>
              <div className={`text-sm font-bold ${preflight.passed ? 'text-emerald-300' : 'text-rose-300'}`}>
                {preflight.passed ? 'READY' : 'BLOCKED'}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Pass / Warn / Fail</div>
              <div className="text-sm font-mono text-white">
                {preflight.summary.pass} / {preflight.summary.warn} / {preflight.summary.fail}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Scene Duration</div>
              <div className="text-sm font-mono text-white">
                {preflight.summary.totalDurationSec}s / {preflight.summary.targetDurationSec}s
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Scenes</div>
              <div className="text-sm font-mono text-white">{preflight.summary.sceneCount}</div>
            </div>
          </div>
          <div className="space-y-2">
            {preflight.checks.map((check) => (
              <div
                key={check.id}
                className="p-3 rounded border border-slate-800 bg-slate-950 flex items-start justify-between gap-3"
              >
                <div>
                  <div className="text-xs font-semibold text-white">{check.label}</div>
                  <div className="text-[11px] text-slate-400">{check.detail}</div>
                </div>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${statusTone(check.status)}`}>
                  {check.status}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
