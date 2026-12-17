'use client';

import type { ContinuityReport, CreativeControlsData } from './types.ts';
import { inputClass, primaryButton, secondaryButton } from './ui.ts';

interface CreativeTabProps {
  creative: CreativeControlsData | null;
  continuity: ContinuityReport | null;
  brandKitName: string;
  onBrandKitNameChange: (value: string) => void;
  brandName: string;
  onBrandNameChange: (value: string) => void;
  watermarkText: string;
  onWatermarkTextChange: (value: string) => void;
  styleName: string;
  onStyleNameChange: (value: string) => void;
  stylePrompt: string;
  onStylePromptChange: (value: string) => void;
  voicePresetName: string;
  onVoicePresetNameChange: (value: string) => void;
  voiceName: string;
  onVoiceNameChange: (value: string) => void;
  voiceStylePrompt: string;
  onVoiceStylePromptChange: (value: string) => void;
  onSaveBrandKit: () => Promise<void>;
  onSaveStyle: () => Promise<void>;
  onSaveVoice: () => Promise<void>;
  onContinuity: () => Promise<void>;
  onDeleteItem: (
    action: 'delete_brand_kit' | 'delete_style_reference' | 'delete_voice_preset',
    id: number
  ) => Promise<void>;
}

export default function CreativeTab({
  creative,
  continuity,
  brandKitName,
  onBrandKitNameChange,
  brandName,
  onBrandNameChange,
  watermarkText,
  onWatermarkTextChange,
  styleName,
  onStyleNameChange,
  stylePrompt,
  onStylePromptChange,
  voicePresetName,
  onVoicePresetNameChange,
  voiceName,
  onVoiceNameChange,
  voiceStylePrompt,
  onVoiceStylePromptChange,
  onSaveBrandKit,
  onSaveStyle,
  onSaveVoice,
  onContinuity,
  onDeleteItem,
}: CreativeTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-white">Creative Controls</h3>
      <p className="text-[11px] text-slate-400">
        Reusable brand kits, style references, voice presets, and cross-scene continuity checks.
      </p>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
          <div className="text-xs font-semibold text-white">Brand Kit</div>
          <input className={inputClass} placeholder="Kit name" value={brandKitName} onChange={(e) => onBrandKitNameChange(e.target.value)} />
          <input className={inputClass} placeholder="Brand name" value={brandName} onChange={(e) => onBrandNameChange(e.target.value)} />
          <input className={inputClass} placeholder="Watermark text" value={watermarkText} onChange={(e) => onWatermarkTextChange(e.target.value)} />
          <button type="button" className={primaryButton} onClick={() => void onSaveBrandKit()}>
            Save brand kit
          </button>
          <div className="space-y-1">
            {(creative?.brandKits || []).map((kit) => (
              <div key={kit.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                <span>{kit.name}{kit.isDefault ? ' (default)' : ''}</span>
                <button
                  type="button"
                  className="text-rose-300 underline"
                  onClick={() => void onDeleteItem('delete_brand_kit', kit.id)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
          <div className="text-xs font-semibold text-white">Style Reference</div>
          <input className={inputClass} placeholder="Style name" value={styleName} onChange={(e) => onStyleNameChange(e.target.value)} />
          <textarea className={`${inputClass} h-20`} placeholder="Visual style prompt" value={stylePrompt} onChange={(e) => onStylePromptChange(e.target.value)} />
          <button type="button" className={primaryButton} onClick={() => void onSaveStyle()}>
            Save style reference
          </button>
          <div className="space-y-1">
            {(creative?.styleReferences || []).map((ref) => (
              <div key={ref.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                <span>{ref.name}{ref.isDefault ? ' (default)' : ''}</span>
                <button
                  type="button"
                  className="text-rose-300 underline"
                  onClick={() => void onDeleteItem('delete_style_reference', ref.id)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
          <div className="text-xs font-semibold text-white">Voice Preset</div>
          <input className={inputClass} placeholder="Preset name" value={voicePresetName} onChange={(e) => onVoicePresetNameChange(e.target.value)} />
          <input className={inputClass} placeholder="Voice name" value={voiceName} onChange={(e) => onVoiceNameChange(e.target.value)} />
          <textarea className={`${inputClass} h-20`} placeholder="Voice style prompt" value={voiceStylePrompt} onChange={(e) => onVoiceStylePromptChange(e.target.value)} />
          <button type="button" className={primaryButton} onClick={() => void onSaveVoice()}>
            Save voice preset
          </button>
          <div className="space-y-1">
            {(creative?.voicePresets || []).map((preset) => (
              <div key={preset.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                <span>{preset.name} · {preset.voiceName}</span>
                <button
                  type="button"
                  className="text-rose-300 underline"
                  onClick={() => void onDeleteItem('delete_voice_preset', preset.id)}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="pt-2 border-t border-slate-800 space-y-2">
        <button type="button" className={secondaryButton} onClick={() => void onContinuity()}>
          Run continuity check
        </button>
        {continuity && (
          <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-1">
            <div className="text-xs font-semibold text-white">
              Continuity score {continuity.score}/100 · {continuity.passed ? 'passed' : 'needs fixes'}
            </div>
            {continuity.issues.map((issue, index) => (
              <div key={`${issue.code}-${index}`} className={`text-[11px] ${issue.severity === 'error' ? 'text-rose-300' : 'text-amber-300'}`}>
                {issue.message}
              </div>
            ))}
            {continuity.issues.length === 0 && (
              <div className="text-[11px] text-emerald-300">No continuity issues found.</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
