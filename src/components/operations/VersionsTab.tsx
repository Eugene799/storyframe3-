'use client';

import type { VersionSummary } from './types.ts';
import { inputClass, primaryButton, secondaryButton } from './ui.ts';

interface VersionsTabProps {
  versions: VersionSummary[];
  versionLabel: string;
  onVersionLabelChange: (value: string) => void;
  baseVersionId: number | null;
  onBaseVersionChange: (value: number | null) => void;
  targetVersionId: number | null;
  onTargetVersionChange: (value: number | null) => void;
  comparison: Record<string, unknown> | null;
  onCreate: () => Promise<void>;
  onCompare: () => Promise<void>;
  onRestore: (versionId: number) => Promise<void>;
}

export default function VersionsTab({
  versions,
  versionLabel,
  onVersionLabelChange,
  baseVersionId,
  onBaseVersionChange,
  targetVersionId,
  onTargetVersionChange,
  comparison,
  onCreate,
  onCompare,
  onRestore,
}: VersionsTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-white">Project Versioning &amp; Restore</h3>
      <p className="text-[11px] text-slate-400">
        Snapshots include project settings, scripts, storyboards, scene settings, captions, and
        timeline state. Restore saves a safety snapshot first.
      </p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          className={inputClass}
          placeholder="Snapshot label (optional)"
          value={versionLabel}
          onChange={(e) => onVersionLabelChange(e.target.value)}
        />
        <button type="button" className={primaryButton} onClick={() => void onCreate()}>
          Create snapshot
        </button>
      </div>
      {versions.length >= 2 && (
        <div className="flex flex-col md:flex-row gap-2 items-stretch md:items-center">
          <select
            className={inputClass}
            value={baseVersionId ?? ''}
            onChange={(e) => onBaseVersionChange(Number(e.target.value))}
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                Base: v{v.versionNumber} — {v.label}
              </option>
            ))}
          </select>
          <select
            className={inputClass}
            value={targetVersionId ?? ''}
            onChange={(e) => onTargetVersionChange(Number(e.target.value))}
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                Target: v{v.versionNumber} — {v.label}
              </option>
            ))}
          </select>
          <button type="button" className={secondaryButton} onClick={() => void onCompare()}>
            Compare
          </button>
        </div>
      )}
      {comparison && (
        <pre className="p-3 rounded border border-slate-800 bg-slate-950 text-[10px] text-slate-300 overflow-auto max-h-56">
          {JSON.stringify(comparison, null, 2)}
        </pre>
      )}
      <div className="space-y-2">
        {versions.length === 0 && (
          <p className="text-xs text-slate-400">No snapshots yet. Create one before editing scenes.</p>
        )}
        {versions.map((version) => (
          <div
            key={version.id}
            className="p-3 rounded border border-slate-800 bg-slate-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          >
            <div className="space-y-1">
              <div className="text-xs font-semibold text-white">
                v{version.versionNumber} — {version.label}
              </div>
              <div className="text-[10px] font-mono text-slate-400">
                {new Date(version.createdAt).toLocaleString()} · {version.summary.sceneCount} scenes ·{' '}
                {version.summary.scriptCount} scripts · {version.summary.storyboardCount} storyboards ·{' '}
                {version.summary.aspectRatio || 'n/a'} · {version.summary.targetDurationSec || 0}s
              </div>
            </div>
            <button
              type="button"
              disabled={!version.summary.restorable}
              className={secondaryButton}
              onClick={() => void onRestore(version.id)}
            >
              {version.summary.restorable ? 'Restore' : 'Legacy snapshot'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
