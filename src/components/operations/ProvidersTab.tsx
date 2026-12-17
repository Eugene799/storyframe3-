'use client';

import type { ProviderTransparency } from './types.ts';
import { formatMs, statusTone } from './ui.ts';

interface ProvidersTabProps {
  transparency: ProviderTransparency | null;
}

export default function ProvidersTab({ transparency }: ProvidersTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-white">Provider Transparency</h3>
      <p className="text-[11px] text-slate-400">
        Shows why each provider was selected, when a fallback was used, and the estimated cost
        and quality tradeoffs.
      </p>
      {!transparency ? (
        <p className="text-xs text-slate-400">Select a project to inspect provider decisions.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Routing Mode</div>
              <div className="text-sm font-bold text-white">{transparency.routingMode}</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Quality Tier</div>
              <div className="text-sm font-bold text-white">{transparency.qualityTier}</div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Cost Actual / Est.</div>
              <div className="text-sm font-mono text-white">
                ${transparency.totals.actualCostUsd.toFixed(2)} / ${transparency.totals.estimatedCostUsd.toFixed(2)}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950">
              <div className="text-[10px] uppercase text-slate-500">Fallback Stages</div>
              <div className="text-sm font-mono text-white">{transparency.totals.fallbackStageCount}</div>
            </div>
          </div>
          <div className="space-y-2">
            {transparency.stages.map((stage) => (
              <div key={stage.stage} className="p-3 rounded border border-slate-800 bg-slate-950 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{stage.stage}</span>
                  <span className="text-[10px] font-mono text-slate-300">
                    {stage.providerName} · {stage.modelName} · {formatMs(stage.latencyMs)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-300">{stage.selectedReason}</div>
                <div className="text-[11px] text-slate-400">
                  {stage.qualityTradeoff} Cost: ${stage.actualCostUsd.toFixed(3)} actual / ${stage.estimatedCostUsd.toFixed(3)} estimated.
                </div>
                {stage.fallbackUsed && (
                  <span className="inline-block px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-300">
                    Fallback used
                  </span>
                )}
              </div>
            ))}
          </div>
          <div className="text-xs font-semibold text-slate-300 pt-1">Configured providers</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {transparency.configuredProviders.map((provider) => (
              <div key={provider.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[11px] text-slate-400 flex items-center justify-between gap-2">
                <span>{provider.name} ({provider.category})</span>
                <span className={statusTone(provider.configured ? 'pass' : 'warn') + ' px-2 py-0.5 rounded border text-[10px] font-mono'}>
                  {provider.status}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
