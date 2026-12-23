'use client';

import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  Flame,
  Archive,
  ArrowRightCircle,
  Maximize2,
  Send,
  Loader2,
  CheckCircle2,
  Image as ImageIcon,
  Wand2,
  AlertTriangle,
} from 'lucide-react';
import type { SceneItem } from './VideoEditorCanvas.tsx';
import {
  analyzeScriptRetention,
  type RetentionHookVariant,
} from '@/src/lib/retention-and-publish-diagnostics.ts';

interface VisualVariantOption {
  id: string;
  label: string;
  imageUrl: string;
  providerUsed: string;
  seed: number;
}

interface AutopilotFinishToolkitProps {
  idToken: string;
  projectId: number;
  projectTitle: string;
  projectDescription: string;
  aspectRatio: string;
  targetDurationSec: number;
  signedVideoUrl: string;
  thumbnailUrl?: string | null;
  primaryTitle: string;
  abTitle: string;
  selectedTitleVariant: 'A' | 'B';
  thumbnailText: string;
  subtitlesSrt: string;
  scenes: SceneItem[];
  onThumbnailUpdated: (nextThumbUrl: string) => void;
  onVideoRepurposed: (nextVideoUrl: string, nextAspect: string) => void;
  onContinueNextEpisode: () => void;
  onRefreshWorkspace: () => Promise<void>;
  onNavigateTab: (tab: 'guide' | 'production' | 'publish' | 'discover') => void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
}

export default function AutopilotFinishToolkit({
  idToken,
  projectId,
  projectTitle,
  projectDescription,
  aspectRatio,
  targetDurationSec,
  signedVideoUrl,
  thumbnailUrl,
  primaryTitle,
  abTitle,
  selectedTitleVariant,
  thumbnailText,
  subtitlesSrt,
  scenes,
  onThumbnailUpdated,
  onVideoRepurposed,
  onContinueNextEpisode,
  onRefreshWorkspace,
  onNavigateTab,
  onShowBanner,
}: AutopilotFinishToolkitProps) {
  const [coverHeadline, setCoverHeadline] = useState(thumbnailText || primaryTitle);
  const [coverBadge, setCoverBadge] = useState('');
  const [burningCover, setBurningCover] = useState(false);

  const [generatingVariants, setGeneratingVariants] = useState(false);
  const [heroVariants, setHeroVariants] = useState<VisualVariantOption[]>([]);
  const [lockingVariantId, setLockingVariantId] = useState<string | null>(null);

  const [swappingHookId, setSwappingHookId] = useState<string | null>(null);
  const [repurposingRatio, setRepurposingRatio] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);

  // 1-Click Publish & Schedule state
  const [showPublishBox, setShowPublishBox] = useState(false);
  const [publishDescription, setPublishDescription] = useState(
    `${projectDescription || projectTitle}\n\n#shorts #storytelling #cinema`
  );
  const [publishPrivacy, setPublishPrivacy] = useState<'public' | 'unlisted' | 'private'>('public');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(['youtube_shorts']);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [publishingNow, setPublishingNow] = useState(false);
  const [publishResult, setPublishResult] = useState<{
    ok: boolean;
    message: string;
    needsOAuth?: boolean;
  } | null>(null);

  const orderedScenes = useMemo(
    () => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber),
    [scenes]
  );

  const retention = useMemo(
    () =>
      analyzeScriptRetention({
        title: projectTitle,
        scenes: orderedScenes,
        targetDurationSec,
        aspectRatio,
      }),
    [projectTitle, orderedScenes, targetDurationSec, aspectRatio]
  );

  const activeTitle = selectedTitleVariant === 'A' ? primaryTitle : abTitle;

  const handleBurnThumbnailCover = async () => {
    setBurningCover(true);
    try {
      const res = await fetch('/api/projects/thumbnail-cover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          sourceImageUrl: thumbnailUrl || orderedScenes[0]?.imageUrl,
          titleText: coverHeadline.trim() || activeTitle,
          badgeText: coverBadge.trim(),
          aspectRatio: aspectRatio === '9:16' ? '9:16' : '16:9',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Cover burn failed.');
      onThumbnailUpdated(data.dataUrl || data.thumbnailUrl);
      onShowBanner('success', 'Click-ready thumbnail cover burned and locked onto your project.');
      await onRefreshWorkspace();
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'Failed to burn cover.');
    } finally {
      setBurningCover(false);
    }
  };

  const handleGenerateHeroVariants = async () => {
    const heroScene = orderedScenes[0];
    if (!heroScene) return;
    setGeneratingVariants(true);
    try {
      const res = await fetch('/api/scenes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'generate_variants',
          sceneId: heroScene.id,
          aspectRatio,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Variant generation failed.');
      setHeroVariants(Array.isArray(data.variants) ? data.variants : []);
      onShowBanner('success', '3 alternate hero frames generated — click your favorite to lock it in.');
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'Failed to generate 3 variants.');
    } finally {
      setGeneratingVariants(false);
    }
  };

  const handleLockHeroVariant = async (variant: VisualVariantOption) => {
    const heroScene = orderedScenes[0];
    if (!heroScene) return;
    setLockingVariantId(variant.id);
    try {
      const res = await fetch('/api/scenes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'update_scene',
          sceneId: heroScene.id,
          imageUrl: variant.imageUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not lock variant.');
      onThumbnailUpdated(variant.imageUrl);
      onShowBanner('success', `${variant.label} locked onto Scene 1. Click Fast Re-Compile MP4 or Burn Cover.`);
      await onRefreshWorkspace();
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'Failed to lock variant.');
    } finally {
      setLockingVariantId(null);
    }
  };

  const handleApplyAlternateHook = async (hook: RetentionHookVariant) => {
    const firstScene = orderedScenes[0];
    if (!firstScene) return;
    setSwappingHookId(hook.id);
    try {
      const res = await fetch('/api/scenes', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'regenerate_scene',
          sceneId: firstScene.id,
          regenerateMode: 'voice_only',
          narrationText: hook.text,
          aspectRatio,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Hook swap failed.');
      onShowBanner(
        'success',
        `${hook.label} applied & re-voiced on Scene 1. Click Fast Re-Compile MP4 to update the video.`
      );
      await onRefreshWorkspace();
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'Could not apply hook swap.');
    } finally {
      setSwappingHookId(null);
    }
  };

  const handleRepurposeFormat = async (targetRatio: '16:9' | '9:16' | '1:1') => {
    setRepurposingRatio(targetRatio);
    try {
      const res = await fetch('/api/render', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'create_render',
          projectId,
          aspectRatio: targetRatio,
          resolution: '720p',
          enableMusicBed: true,
          burnSubtitles: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Repurpose to ${targetRatio} failed.`);
      const nextUrl = data.signedDownloadUrl || data.renderJob?.outputUrl;
      if (nextUrl) {
        onVideoRepurposed(nextUrl, targetRatio);
      }
      onShowBanner('success', `Repurposed MP4 master compiled in ${targetRatio} with reframed captions.`);
      await onRefreshWorkspace();
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'Cross-format repurpose failed.');
    } finally {
      setRepurposingRatio(null);
    }
  };

  const handleDownloadZipKit = async () => {
    setDownloadingZip(true);
    try {
      const res = await fetch('/api/projects/export-kit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId,
          titleA: primaryTitle,
          titleB: abTitle,
          thumbnailText: coverHeadline.trim() || thumbnailText || activeTitle,
          badgeText: coverBadge.trim(),
          thumbnailUrl,
          subtitlesSrt,
          description: publishDescription,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Could not export ZIP kit.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `storyframe_kit_${projectTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) || projectId}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onShowBanner('success', 'Ready-to-upload ZIP kit downloaded (MP4 + Burned Cover JPG + SRT + Titles TXT).');
    } catch (err) {
      onShowBanner('error', err instanceof Error ? err.message : 'ZIP kit export failed.');
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleQuickPublish = async () => {
    if (selectedPlatforms.length === 0) return;
    setPublishingNow(true);
    setPublishResult(null);
    try {
      const res = await fetch('/api/auto-publisher', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'run_auto_publisher',
          projectId,
          title: activeTitle,
          prompt: publishDescription,
          aspectRatio,
          targetDurationSec,
          videoUrl: signedVideoUrl,
          thumbnailUrl: thumbnailUrl || orderedScenes[0]?.imageUrl,
          platforms: selectedPlatforms,
          privacyStatus: publishPrivacy,
          manualReviewMode: scheduleMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Publish dispatch failed.');
      }
      const needsOAuth = JSON.stringify(data).toLowerCase().includes('blocked_oauth');
      setPublishResult({
        ok: !needsOAuth,
        needsOAuth,
        message: needsOAuth
          ? 'Queued, but YouTube OAuth needs a quick reconnect in Publish & Analytics.'
          : scheduleMode
          ? `Scheduled across ${selectedPlatforms.length} platform(s) for review.`
          : `Dispatched to ${selectedPlatforms.length} platform(s) — check Publish & Analytics for live links.`,
      });
      onShowBanner(
        needsOAuth ? 'error' : 'success',
        needsOAuth
          ? 'YouTube token needs refresh — open Publish & Analytics to reconnect in 1 click.'
          : 'Publish pipeline dispatched cleanly.'
      );
      await onRefreshWorkspace();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Publish failed.';
      setPublishResult({
        ok: false,
        needsOAuth: /oauth|youtube|token|401/i.test(msg),
        message: msg,
      });
      onShowBanner('error', msg);
    } finally {
      setPublishingNow(false);
    }
  };

  const togglePlatform = (plat: string) => {
    setSelectedPlatforms((prev) =>
      prev.includes(plat) ? prev.filter((p) => p !== plat) : [...prev, plat]
    );
  };

  return (
    <div className="space-y-4 pt-2 border-t border-slate-800/80">
      {/* Row 1: Action Accelerators (ZIP Kit, Next Episode, Repurpose 16:9/9:16/1:1, 1-Click Publish) */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={downloadingZip}
          onClick={() => void handleDownloadZipKit()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
        >
          {downloadingZip ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
          Download Upload ZIP Kit
        </button>

        <button
          type="button"
          onClick={onContinueNextEpisode}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 cursor-pointer"
        >
          <ArrowRightCircle className="w-3.5 h-3.5" />
          Continue as Next Episode
        </button>

        <button
          type="button"
          onClick={() => setShowPublishBox((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          1-Click Publish & Schedule
        </button>

        <div className="flex items-center gap-1 ml-auto">
          <span className="text-[11px] text-slate-400 mr-1 hidden sm:inline">Repurpose:</span>
          {(['16:9', '9:16', '1:1'] as const)
            .filter((r) => r !== aspectRatio)
            .map((ratio) => (
              <button
                key={ratio}
                type="button"
                disabled={repurposingRatio !== null}
                onClick={() => void handleRepurposeFormat(ratio)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:border-amber-500/40 hover:text-amber-200 disabled:opacity-50 cursor-pointer"
              >
                {repurposingRatio === ratio ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Maximize2 className="w-3 h-3" />
                )}
                {ratio}
              </button>
            ))}
        </div>
      </div>

      {/* Row 2: 1-Click Publish & Schedule Panel */}
      {showPublishBox && (
        <div className="rounded-xl border border-sky-500/30 bg-slate-950/90 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h5 className="text-xs font-bold uppercase tracking-wider text-sky-300">
              1-Click Publish & Schedule From Autopilot
            </h5>
            <span className="text-[11px] text-slate-400">Title {selectedTitleVariant}: {activeTitle}</span>
          </div>
          <textarea
            value={publishDescription}
            onChange={(e) => setPublishDescription(e.target.value)}
            rows={2}
            className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-sky-500/50 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {[
                { id: 'youtube_shorts', label: 'YouTube' },
                { id: 'tiktok', label: 'TikTok' },
                { id: 'instagram_reels', label: 'Reels' },
                { id: 'x_video', label: 'X' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => togglePlatform(p.id)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    selectedPlatforms.includes(p.id)
                      ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <select
                value={publishPrivacy}
                onChange={(e) => setPublishPrivacy(e.target.value as 'public' | 'unlisted' | 'private')}
                className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="public">Public</option>
                <option value="unlisted">Unlisted</option>
                <option value="private">Private</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={scheduleMode}
                  onChange={(e) => setScheduleMode(e.target.checked)}
                />
                Hold for review
              </label>
            </div>
            <button
              type="button"
              disabled={publishingNow || selectedPlatforms.length === 0}
              onClick={() => void handleQuickPublish()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer"
            >
              {publishingNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              {scheduleMode ? 'Queue for Review' : 'Publish Now'}
            </button>
          </div>
          {publishResult && (
            <div
              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                publishResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {publishResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{publishResult.message}</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('publish')}
                className="text-[11px] font-bold underline shrink-0 cursor-pointer"
              >
                Open Publisher
              </button>
            </div>
          )}
        </div>
      )}

      {/* Row 3: Burn Click-Ready Cover + 3-Variant Visual Picker */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-white">
              <ImageIcon className="w-3.5 h-3.5 text-amber-400" />
              Click-Ready Burned Thumbnail Cover
            </div>
            <button
              type="button"
              disabled={generatingVariants || orderedScenes.length === 0}
              onClick={() => void handleGenerateHeroVariants()}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-50 cursor-pointer"
            >
              {generatingVariants ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Wand2 className="w-3 h-3" />
              )}
              Generate 3 Hero Variants
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={coverHeadline}
              onChange={(e) => setCoverHeadline(e.target.value)}
              placeholder="Bold cover text..."
              className="sm:col-span-2 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
            />
            <input
              type="text"
              value={coverBadge}
              onChange={(e) => setCoverBadge(e.target.value)}
              placeholder="Badge (e.g. EP 1)"
              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          <button
            type="button"
            disabled={burningCover}
            onClick={() => void handleBurnThumbnailCover()}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer"
          >
            {burningCover ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            Burn Bold Cover Text onto Thumbnail JPG
          </button>

          {heroVariants.length > 0 && (
            <div className="grid grid-cols-3 gap-2 pt-1">
              {heroVariants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  disabled={lockingVariantId !== null}
                  onClick={() => void handleLockHeroVariant(v)}
                  className="group relative overflow-hidden rounded-lg border border-slate-700 hover:border-amber-400 text-left cursor-pointer"
                >
                  <img src={v.imageUrl} alt={v.label} className="w-full h-20 object-cover" />
                  <div className="px-1.5 py-1 bg-slate-950/90 text-[10px] font-semibold text-slate-200 truncate">
                    {lockingVariantId === v.id ? 'Locking...' : v.label}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Retention & Hook Scorecard + 3 Alternate Hook Swaps */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-white">
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              Retention Scorecard & Hook Swaps
            </div>
            <span className="font-mono text-xs font-bold text-emerald-300">
              {retention.overallScore}/100
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-slate-900/90 border border-slate-800 py-1.5">
              <div className="text-[10px] text-slate-400">3s Hook</div>
              <div className="text-xs font-bold text-amber-300">{retention.hookScore}</div>
            </div>
            <div className="rounded-lg bg-slate-900/90 border border-slate-800 py-1.5">
              <div className="text-[10px] text-slate-400">Pacing ({retention.wordsPerSecond} wps)</div>
              <div className="text-xs font-bold text-sky-300">{retention.pacingScore}</div>
            </div>
            <div className="rounded-lg bg-slate-900/90 border border-slate-800 py-1.5">
              <div className="text-[10px] text-slate-400">Visual Flow</div>
              <div className="text-xs font-bold text-emerald-300">{retention.visualScore}</div>
            </div>
          </div>
          <p className="text-[11px] text-slate-400 leading-snug">
            {retention.recommendations[0]}
          </p>
          <div className="space-y-1.5">
            {retention.alternateHooks.map((hook) => (
              <div
                key={hook.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    {hook.label}
                  </div>
                  <div className="text-[11px] text-slate-200 truncate" title={hook.text}>
                    {hook.text}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={swappingHookId !== null || orderedScenes.length === 0}
                  onClick={() => void handleApplyAlternateHook(hook)}
                  className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer"
                >
                  {swappingHookId === hook.id ? 'Re-Voicing...' : 'Swap Hook'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
