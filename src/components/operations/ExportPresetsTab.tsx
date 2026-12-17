'use client';

import type { ExportPackage, ExportPreset } from './types.ts';
import { inputClass, primaryButton, secondaryButton, statusTone } from './ui.ts';

interface ExportPresetsTabProps {
  presets: ExportPreset[];
  selectedPresetId: string;
  onSelectedPresetChange: (value: string) => void;
  exportPackage: ExportPackage | null;
  onBuild: (saveToPublishingJob: boolean) => Promise<void>;
}

export default function ExportPresetsTab({
  presets,
  selectedPresetId,
  onSelectedPresetChange,
  exportPackage,
  onBuild,
}: ExportPresetsTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-white">Export &amp; Publishing Presets</h3>
      <p className="text-[11px] text-slate-400">
        Platform-specific format, captions, thumbnails, metadata, and a final compliance
        checklist before publishing.
      </p>
      <div className="flex flex-col md:flex-row gap-2">
        <select
          className={inputClass}
          value={selectedPresetId}
          onChange={(e) => onSelectedPresetChange(e.target.value)}
        >
          {presets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.name} · {preset.aspectRatio} · {preset.resolution}
            </option>
          ))}
        </select>
        <button type="button" className={secondaryButton} onClick={() => void onBuild(false)}>
          Build package
        </button>
        <button type="button" className={primaryButton} onClick={() => void onBuild(true)}>
          Save package to publishing job
        </button>
      </div>
      {exportPackage && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Platform</div>
              <div className="text-sm font-bold text-white">{exportPackage.metadata.platform}</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Format</div>
              <div className="text-sm font-mono text-white">
                {exportPackage.format.aspectRatio} · {exportPackage.format.resolution}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Captions</div>
              <div className="text-sm font-mono text-white">{exportPackage.captions.cueCount} cues</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Compliance</div>
              <div className={`text-sm font-bold ${exportPackage.compliance.passed ? 'text-emerald-300' : 'text-rose-300'}`}>
                {exportPackage.compliance.passed ? 'READY' : `${exportPackage.compliance.failedCount} blockers`}
              </div>
            </div>
          </div>
          <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-1">
            <div className="text-xs font-semibold text-white">Metadata</div>
            <div className="text-[11px] text-slate-300">Title: {exportPackage.metadata.title}</div>
            <div className="text-[11px] text-slate-400 line-clamp-3">{exportPackage.metadata.description}</div>
            <div className="text-[10px] font-mono text-slate-500">
              {exportPackage.metadata.tags.map((tag) => `#${tag}`).join(' ')} · privacy {exportPackage.metadata.privacyStatus}
            </div>
          </div>
          <div className="space-y-1">
            {exportPackage.compliance.checks.map((check) => (
              <div key={check.id} className="p-2 rounded border border-slate-800 bg-slate-950 flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-white">{check.label}</div>
                  <div className="text-[10px] text-slate-400">{check.detail}</div>
                </div>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${statusTone(check.status)}`}>
                  {check.status}
                </span>
              </div>
            ))}
          </div>
          {exportPackage.savedPublishingJobId && (
            <div className="text-[11px] text-emerald-300">
              Saved to publishing job #{exportPackage.savedPublishingJobId}.
            </div>
          )}
          {exportPackage.captions.subtitlesSrt && (
            <details className="p-3 rounded border border-slate-800 bg-slate-950">
              <summary className="text-xs font-semibold text-slate-300 cursor-pointer">SRT preview</summary>
              <pre className="mt-2 text-[10px] text-slate-400 overflow-auto max-h-40 whitespace-pre-wrap">
                {exportPackage.captions.subtitlesSrt}
              </pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
