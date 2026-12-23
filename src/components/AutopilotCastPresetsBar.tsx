'use client';

import React, { useRef, useState } from 'react';
import {
  Users,
  Bookmark,
  Layers,
  Plus,
  Trash2,
  Upload,
  X,
  CheckCircle2,
  Loader2,
  Play,
  AlertTriangle,
} from 'lucide-react';
import type {
  ChannelPresetBundle,
  CharacterCastCard,
} from '@/src/lib/studio-cast-and-presets.ts';

export interface BatchQueueItem {
  id: string;
  prompt: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  projectId?: number;
  title?: string;
  videoUrl?: string;
  error?: string;
}

interface AutopilotCastPresetsBarProps {
  characterCards: CharacterCastCard[];
  selectedCastId: string | null;
  onSelectCastId: (id: string | null) => void;
  onSaveCastCard: (card: Partial<CharacterCastCard>) => Promise<void>;
  onDeleteCastCard: (cardId: string) => Promise<void>;
  channelPresets: ChannelPresetBundle[];
  selectedPresetId: string | null;
  onApplyPreset: (preset: ChannelPresetBundle) => void;
  onSaveCurrentAsPreset: (name: string, description: string) => Promise<void>;
  onDeletePreset: (presetId: string) => Promise<void>;
  pinnedReferenceImageUrl: string | null;
  onChangePinnedReferenceImage: (url: string | null) => void;
  batchMode: boolean;
  onToggleBatchMode: (next: boolean) => void;
  batchItems: BatchQueueItem[];
  onChangeBatchItems: (items: BatchQueueItem[]) => void;
  isBatchRunning: boolean;
  onRunBatchQueue: () => Promise<void>;
  onSelectProject: (projectId: number) => void;
  disabled?: boolean;
}

export default function AutopilotCastPresetsBar({
  characterCards,
  selectedCastId,
  onSelectCastId,
  onSaveCastCard,
  onDeleteCastCard,
  channelPresets,
  selectedPresetId,
  onApplyPreset,
  onSaveCurrentAsPreset,
  onDeletePreset,
  pinnedReferenceImageUrl,
  onChangePinnedReferenceImage,
  batchMode,
  onToggleBatchMode,
  batchItems,
  onChangeBatchItems,
  isBatchRunning,
  onRunBatchQueue,
  onSelectProject,
  disabled = false,
}: AutopilotCastPresetsBarProps) {
  const [showCastEditor, setShowCastEditor] = useState(false);
  const [showPresetModal, setShowPresetModal] = useState(false);
  const [savingCast, setSavingCast] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);

  // Cast card form state
  const [castName, setCastName] = useState('');
  const [castRole, setCastRole] = useState('Lead Protagonist');
  const [castOutfit, setCastOutfit] = useState('');
  const [castTraits, setCastTraits] = useState('');
  const [castWorld, setCastWorld] = useState('');
  const [castColorGrade, setCastColorGrade] = useState('');
  const [castRefImg, setCastRefImg] = useState<string | null>(null);

  // Preset form state
  const [presetName, setPresetName] = useState('');
  const [presetDesc, setPresetDesc] = useState('');

  // Batch draft textarea
  const [batchDraftInput, setBatchDraftInput] = useState('');

  const refInputRef = useRef<HTMLInputElement | null>(null);
  const castRefInputRef = useRef<HTMLInputElement | null>(null);

  const selectedCast = characterCards.find((c) => c.id === selectedCastId) || null;

  const handleFileToDataUrl = (file: File, onDone: (dataUrl: string) => void) => {
    if (!file.type.startsWith('image/')) return;
    if (file.size > 4 * 1024 * 1024) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onDone(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitCast = async () => {
    if (!castName.trim() || !castOutfit.trim()) return;
    setSavingCast(true);
    try {
      await onSaveCastCard({
        name: castName.trim(),
        role: castRole.trim() || 'Lead Protagonist',
        outfitLock: castOutfit.trim(),
        visualTraits: castTraits.trim(),
        worldSetting: castWorld.trim(),
        colorGrade: castColorGrade.trim(),
        referenceImageUrl: castRefImg,
      });
      setCastName('');
      setCastOutfit('');
      setCastTraits('');
      setCastWorld('');
      setCastColorGrade('');
      setCastRefImg(null);
      setShowCastEditor(false);
    } finally {
      setSavingCast(false);
    }
  };

  const handleSubmitPreset = async () => {
    if (!presetName.trim()) return;
    setSavingPreset(true);
    try {
      await onSaveCurrentAsPreset(presetName.trim(), presetDesc.trim());
      setPresetName('');
      setPresetDesc('');
      setShowPresetModal(false);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleAddBatchPrompt = () => {
    const lines = batchDraftInput
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 6);
    if (lines.length === 0) return;
    const availableSlots = Math.max(0, 7 - batchItems.length);
    const additions: BatchQueueItem[] = lines.slice(0, availableSlots).map((p, i) => ({
      id: `batch_${Date.now()}_${i}`,
      prompt: p,
      status: 'queued',
    }));
    onChangeBatchItems([...batchItems, ...additions]);
    setBatchDraftInput('');
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3.5">
      {/* Top compact bar: Character Cast + Channel Presets + Ref Image Pin + Batch Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Character Cast Dropdown */}
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
            <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <select
              value={selectedCastId || ''}
              disabled={disabled}
              onChange={(e) => onSelectCastId(e.target.value || null)}
              className="bg-transparent text-xs font-medium text-slate-200 focus:outline-none max-w-[200px]"
              aria-label="Character & World Cast Card"
            >
              <option value="" className="bg-slate-950 text-slate-300">
                Standalone (No Cast Lock)
              </option>
              {characterCards.map((card) => (
                <option key={card.id} value={card.id} className="bg-slate-950 text-slate-100">
                  {card.name} (Ep {card.episodeCount})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowCastEditor((v) => !v)}
              disabled={disabled}
              title="Create reusable Character & World Cast Card"
              className="ml-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              Cast
            </button>
          </div>

          {/* Channel Preset Dropdown */}
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5">
            <Bookmark className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <select
              value={selectedPresetId || ''}
              disabled={disabled}
              onChange={(e) => {
                const found = channelPresets.find((p) => p.id === e.target.value);
                if (found) onApplyPreset(found);
              }}
              className="bg-transparent text-xs font-medium text-slate-200 focus:outline-none max-w-[180px]"
              aria-label="Channel Preset Bundle"
            >
              <option value="" className="bg-slate-950 text-slate-300">
                Channel Presets ({channelPresets.length})
              </option>
              {channelPresets.map((preset) => (
                <option key={preset.id} value={preset.id} className="bg-slate-950 text-slate-100">
                  {preset.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowPresetModal((v) => !v)}
              disabled={disabled}
              title="Save current Autopilot settings as a reusable Channel Preset"
              className="ml-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/15 transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              Save
            </button>
          </div>

          {/* Reference Image Pin */}
          <input
            ref={refInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFileToDataUrl(file, onChangePinnedReferenceImage);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => refInputRef.current?.click()}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              pinnedReferenceImageUrl
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-800 bg-slate-900/80 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            {pinnedReferenceImageUrl ? 'Ref Image Pinned' : 'Pin Ref Image'}
          </button>
          {pinnedReferenceImageUrl && (
            <button
              type="button"
              onClick={() => onChangePinnedReferenceImage(null)}
              title="Clear pinned reference image"
              className="text-slate-400 hover:text-rose-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Batch Autopilot Queue Toggle */}
        <button
          type="button"
          disabled={disabled && !batchMode}
          onClick={() => onToggleBatchMode(!batchMode)}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
            batchMode
              ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
              : 'border-slate-800 bg-slate-900/80 text-slate-300 hover:border-slate-700 hover:text-white'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          Batch Queue ({batchItems.length}/7)
        </button>
      </div>

      {/* Active Selected Cast Card Preview Strip */}
      {selectedCast && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            {(selectedCast.referenceImageUrl || pinnedReferenceImageUrl) && (
              <img
                src={selectedCast.referenceImageUrl || pinnedReferenceImageUrl || ''}
                alt={selectedCast.name}
                className="w-9 h-9 rounded object-cover border border-amber-500/40 shrink-0"
              />
            )}
            <div className="min-w-0">
              <div className="font-semibold text-amber-200 truncate">
                Cast Lock Active: {selectedCast.name} · {selectedCast.role}
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                Outfit: {selectedCast.outfitLock}
                {selectedCast.worldSetting ? ` · World: ${selectedCast.worldSetting}` : ''}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSelectCastId(null)}
              className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
            >
              Standalone
            </button>
            <button
              type="button"
              onClick={() => void onDeleteCastCard(selectedCast.id)}
              title="Delete Cast Card"
              className="text-slate-500 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pinned Ref Image Preview (when no cast card is active) */}
      {!selectedCast && pinnedReferenceImageUrl && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs">
          <div className="flex items-center gap-2.5">
            <img
              src={pinnedReferenceImageUrl}
              alt="Pinned reference"
              className="w-9 h-9 rounded object-cover border border-emerald-500/40"
            />
            <div>
              <div className="font-semibold text-emerald-300">Visual Reference Image Pinned</div>
              <div className="text-[11px] text-slate-400">
                Visual look and palette cues will stay anchored across generated scenes.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onChangePinnedReferenceImage(null)}
            className="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
          >
            Remove
          </button>
        </div>
      )}

      {/* New Character & World Cast Drawer */}
      {showCastEditor && (
        <div className="rounded-lg border border-amber-500/30 bg-slate-900/95 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
              Create Reusable Character & World Cast Card
            </h4>
            <button
              type="button"
              onClick={() => setShowCastEditor(false)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={castName}
              onChange={(e) => setCastName(e.target.value)}
              placeholder="Character Name (e.g., Mara)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <input
              type="text"
              value={castRole}
              onChange={(e) => setCastRole(e.target.value)}
              placeholder="Role (e.g., Deep-Space Explorer)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </div>
          <input
            type="text"
            value={castOutfit}
            onChange={(e) => setCastOutfit(e.target.value)}
            placeholder="Exact Outfit Lock (injected verbatim in every scene, e.g., weathered ochre-yellow spacesuit with black chest harness and round matte-dark visor helmet)"
            className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={castWorld}
              onChange={(e) => setCastWorld(e.target.value)}
              placeholder="World / Setting (e.g., misty basalt crater & glowing cyan beacon towers)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <input
              type="text"
              value={castColorGrade}
              onChange={(e) => setCastColorGrade(e.target.value)}
              placeholder="Color Grade Lock (e.g., cinematic teal dusk & warm amber rim light)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <input
                ref={castRefInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileToDataUrl(file, setCastRefImg);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => castRefInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-amber-500/40 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-amber-400" />
                {castRefImg ? 'Reference Photo Attached' : 'Attach Character Reference Photo'}
              </button>
              {castRefImg && (
                <img
                  src={castRefImg}
                  alt="Character reference"
                  className="w-8 h-8 rounded object-cover border border-amber-500/40"
                />
              )}
            </div>
            <button
              type="button"
              disabled={savingCast || !castName.trim() || !castOutfit.trim()}
              onClick={() => void handleSubmitCast()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
            >
              {savingCast ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Save Cast Card
            </button>
          </div>
        </div>
      )}

      {/* Save Channel Preset Drawer */}
      {showPresetModal && (
        <div className="rounded-lg border border-sky-500/30 bg-slate-900/95 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-sky-300">
              Save Current Autopilot Settings as Channel Preset
            </h4>
            <button
              type="button"
              onClick={() => setShowPresetModal(false)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            Bundles your current format, aspect ratio, motion mode, caption style, music/SFX bed, visual style, and selected Cast Card into 1 click.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Preset Name (e.g., Sci-Fi Shorts Master)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <input
              type="text"
              value={presetDesc}
              onChange={(e) => setPresetDesc(e.target.value)}
              placeholder="Short note (optional)"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </div>
          <div className="flex items-center justify-between pt-1">
            {selectedPresetId ? (
              <button
                type="button"
                onClick={() => void onDeletePreset(selectedPresetId)}
                className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Active Preset
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              disabled={savingPreset || !presetName.trim()}
              onClick={() => void handleSubmitPreset()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
            >
              {savingPreset ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bookmark className="w-3.5 h-3.5" />}
              Save Channel Preset
            </button>
          </div>
        </div>
      )}

      {/* Batch Autopilot Queue Drawer (up to 7 prompts back-to-back) */}
      {batchMode && (
        <div className="rounded-lg border border-amber-500/30 bg-slate-900/95 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                Batch Autopilot Queue (Render 2–7 Videos Back-to-Back)
              </h4>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Paste one prompt per line. Every video uses your active Cast Lock, motion engine, caption style, and audio bed.
              </p>
            </div>
            {batchItems.length > 0 && !isBatchRunning && (
              <button
                type="button"
                onClick={() => onChangeBatchItems([])}
                className="text-[11px] text-slate-400 hover:text-rose-300 cursor-pointer"
              >
                Clear Queue
              </button>
            )}
          </div>

          <div className="flex gap-2">
            <textarea
              value={batchDraftInput}
              onChange={(e) => setBatchDraftInput(e.target.value)}
              rows={2}
              disabled={isBatchRunning || batchItems.length >= 7}
              placeholder="Line 1: Episode 1 — Mara enters the basalt crater...&#10;Line 2: Episode 2 — Mara decodes the cyan beacon signal..."
              className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-amber-500/50 focus:outline-none"
            />
            <button
              type="button"
              disabled={isBatchRunning || batchItems.length >= 7 || !batchDraftInput.trim()}
              onClick={handleAddBatchPrompt}
              className="self-end rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              + Add
            </button>
          </div>

          {batchItems.length > 0 && (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {batchItems.map((item, idx) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/90 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[10px] text-slate-500">#{idx + 1}</span>
                    {item.status === 'running' && (
                      <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                    )}
                    {item.status === 'completed' && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                    {item.status === 'failed' && (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    )}
                    <span className="text-slate-200 truncate">{item.title || item.prompt}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.status === 'completed' && item.projectId && (
                      <button
                        type="button"
                        onClick={() => onSelectProject(item.projectId!)}
                        className="text-[11px] font-semibold text-amber-300 hover:underline cursor-pointer"
                      >
                        Open
                      </button>
                    )}
                    {item.status === 'failed' && item.error && (
                      <span className="text-[10px] text-rose-400 max-w-[140px] truncate" title={item.error}>
                        {item.error}
                      </span>
                    )}
                    {!isBatchRunning && item.status !== 'running' && (
                      <button
                        type="button"
                        onClick={() => onChangeBatchItems(batchItems.filter((b) => b.id !== item.id))}
                        className="text-slate-500 hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isBatchRunning || batchItems.filter((b) => b.status === 'queued' || b.status === 'failed').length === 0}
              onClick={() => void onRunBatchQueue()}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
            >
              {isBatchRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Rendering Batch Queue...
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  Run Batch Autopilot ({batchItems.filter((b) => b.status === 'queued' || b.status === 'failed').length} queued)
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
