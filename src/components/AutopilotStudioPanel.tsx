'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AUTOPILOT_STAGE_DEFINITIONS,
  analyzePromptReadiness,
  buildAutopilotProductionSpec,
  type AutopilotStageId,
} from '@/src/lib/autopilot-engine.ts';
import AutopilotCastPresetsBar, { type BatchQueueItem } from './AutopilotCastPresetsBar.tsx';
import AutopilotFinishToolkit from './AutopilotFinishToolkit.tsx';
import {
  buildNextEpisodeDraft,
  injectCastLockIntoPrompt,
  type ChannelPresetBundle,
  type CharacterCastCard,
} from '@/src/lib/studio-cast-and-presets.ts';
import type { QualityTrackId } from '@/src/lib/pricing-plans.ts';
import type { VideoGenVisualPacing, VideoRoutingMode } from '@/src/lib/smart-video-router.ts';
import {
  VIDEO_ROUTING_MODE_OPTIONS,
  WATERCOLOR_UNCLUTTERED_AI_STYLE,
} from '@/src/lib/smart-video-router.ts';
import type { PreparedDiscoverProjectHandoff } from '@/src/lib/discover-handoff.ts';
import { consumeSseBuffer } from '@/src/lib/studio-realtime.ts';
import CinemaMotionPlayer from './CinemaMotionPlayer.tsx';
import type { SceneItem } from './VideoEditorCanvas.tsx';
import PromptFileAttachmentBox from './PromptFileAttachmentBox.tsx';
import {
  composePromptWithAttachments,
  getFirstAttachmentTitle,
  summarizeJsonOverrides,
  type ExtractedJsonProjectOverrides,
  type PromptFileAttachment,
} from '@/src/lib/prompt-file-attachments.ts';
import {
  AUDIO_BED_OPTIONS,
  CAPTION_STYLE_OPTIONS,
  KEN_BURNS_CAMERA_OPTIONS,
  SCENE_MOTION_MODE_OPTIONS,
  type AudioBedPreset,
  type CaptionStylePreset,
  type SceneMotionMode,
} from '@/src/lib/production-presets.ts';
import {
  Sparkles,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  Download,
  Film,
  BookOpen,
  Play,
  Share2,
  Loader2,
  RefreshCw,
  Copy,
  Wrench,
} from 'lucide-react';

export interface AutopilotResultArtifact {
  projectId: number;
  title: string;
  signedVideoUrl: string;
  thumbnailUrl?: string | null;
  subtitlesSrt: string;
  primaryTitle: string;
  abTitle: string;
  thumbnailText: string;
  durationSec: number;
  fileSizeBytes: number;
  videoCodec: string;
  elapsedMs: number;
  qaReport?: {
    resolution: string;
    fps: number;
    codecProfile: string;
    audioSampleRate: number;
    audioBitrateKbps: number;
    avStartOffsetSec: number;
    exactDurationSec: number;
    passed: boolean;
  } | null;
}

interface AutopilotStudioPanelProps {
  idToken: string;
  isAuthenticated: boolean;
  creditsRemaining: number | null;
  prompt: string;
  onChangePrompt: (next: string) => void;
  titleOverride: string;
  onChangeTitleOverride: (next: string) => void;
  sourceUrl?: string | null;
  activeDiscoverHandoff: PreparedDiscoverProjectHandoff | null;
  onClearDiscoverHandoff: () => void;
  activeProject: {
    id: number;
    title: string;
    description: string;
    aspectRatio: string;
    targetDurationSec: number;
    finalVideoUrl: string | null;
  } | null;
  activeProjectScenes: SceneItem[];
  onRefreshWorkspace: () => Promise<void>;
  onSelectProject: (projectId: number) => void;
  onNavigateTab: (tab: 'guide' | 'production' | 'publish' | 'discover') => void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
  onSignInRequested: () => void;
  providers?: Array<{
    id: string;
    name: string;
    category: string;
    configured: boolean;
    status: string;
  }>;
}

type StageUiStatus = 'idle' | 'running' | 'completed' | 'failed';

export default function AutopilotStudioPanel({
  idToken,
  isAuthenticated,
  creditsRemaining,
  prompt,
  onChangePrompt,
  titleOverride,
  onChangeTitleOverride,
  sourceUrl,
  activeDiscoverHandoff,
  onClearDiscoverHandoff,
  activeProject,
  activeProjectScenes,
  onRefreshWorkspace,
  onSelectProject,
  onNavigateTab,
  onShowBanner,
  onSignInRequested,
  providers = [],
}: AutopilotStudioPanelProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [formatMode, setFormatMode] = useState<'auto' | 'short_form' | 'long_form'>('auto');
  const [durationOverride, setDurationOverride] = useState<number>(0);
  const [aspectOverride, setAspectOverride] = useState<'auto' | '9:16' | '16:9' | '1:1'>('auto');
  const [qualityTier, setQualityTier] = useState<QualityTrackId>('fast_preview');
  const [videoRouting, setVideoRouting] = useState<VideoRoutingMode>('smart_mix');
  const [visualPacing, setVisualPacing] = useState<VideoGenVisualPacing>('MEDIUM');
  const [budgetCapUsd, setBudgetCapUsd] = useState<number>(3.0);
  const [customAiStyle, setCustomAiStyle] = useState<string>('');
  const [autoPublishConnected, setAutoPublishConnected] = useState<boolean>(false);
  const [captionStyle, setCaptionStyle] = useState<CaptionStylePreset>('classic_clean');
  const [audioBedPreset, setAudioBedPreset] = useState<AudioBedPreset>('ambient_subtle');
  const [sceneMotionMode, setSceneMotionMode] = useState<SceneMotionMode>('hybrid_hero');

  const [isRunning, setIsRunning] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [stageStates, setStageStates] = useState<
    Record<AutopilotStageId, { status: StageUiStatus; detail: string }>
  >(() => {
    const initial = {} as Record<AutopilotStageId, { status: StageUiStatus; detail: string }>;
    for (const s of AUTOPILOT_STAGE_DEFINITIONS) {
      initial[s.id] = { status: 'idle', detail: s.description };
    }
    return initial;
  });
  const [latestArtifact, setLatestArtifact] = useState<AutopilotResultArtifact | null>(null);

  // Post-render Quick 1-Scene Fix & Fast Re-Compile state (hands-off Autopilot remains 1-click!)
  const [showQuickFix, setShowQuickFix] = useState(false);
  const [fixSceneId, setFixSceneId] = useState<number | null>(null);
  const [fixImagePrompt, setFixImagePrompt] = useState('');
  const [fixNarration, setFixNarration] = useState('');
  const [fixCamera, setFixCamera] = useState('Auto Alternate');
  const [isFixingScene, setIsFixingScene] = useState(false);
  const [isRecompiling, setIsRecompiling] = useState(false);
  const [selectedTitleVariant, setSelectedTitleVariant] = useState<'primary' | 'ab'>('primary');

  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewSceneIdx, setPreviewSceneIdx] = useState(0);

  const [attachments, setAttachments] = useState<PromptFileAttachment[]>([]);

  // Recurring Cast Library, Channel Presets, Reference Image Pin, and Batch Autopilot Queue
  const [characterCards, setCharacterCards] = useState<CharacterCastCard[]>([]);
  const [selectedCastId, setSelectedCastId] = useState<string | null>(null);
  const [channelPresets, setChannelPresets] = useState<ChannelPresetBundle[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [pinnedReferenceImageUrl, setPinnedReferenceImageUrl] = useState<string | null>(null);
  const [activeEpisodeNumber, setActiveEpisodeNumber] = useState<number | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchQueueItem[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  useEffect(() => {
    if (!idToken || !isAuthenticated) return;
    let cancelled = false;
    fetch('/api/studio/library', {
      headers: { Authorization: `Bearer ${idToken}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setCharacterCards(Array.isArray(data.characterCastLibrary) ? data.characterCastLibrary : []);
          setChannelPresets(Array.isArray(data.channelPresets) ? data.channelPresets : []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [idToken, isAuthenticated]);

  const selectedCastCard = useMemo(
    () => characterCards.find((c) => c.id === selectedCastId) || null,
    [characterCards, selectedCastId]
  );

  const composedPrompt = useMemo(() => {
    const withFiles = composePromptWithAttachments(prompt, attachments);
    return injectCastLockIntoPrompt(withFiles, selectedCastCard, activeEpisodeNumber);
  }, [prompt, attachments, selectedCastCard, activeEpisodeNumber]);

  const effectiveTitleOverride = useMemo(
    () => titleOverride.trim() || getFirstAttachmentTitle(attachments) || undefined,
    [titleOverride, attachments]
  );

  const previewSpec = useMemo(() => {
    try {
      return buildAutopilotProductionSpec(composedPrompt, {
        title: effectiveTitleOverride,
        formatType: formatMode,
        targetDurationSec: durationOverride > 0 ? durationOverride : undefined,
        aspectRatio: aspectOverride,
        qualityTier,
        videoRoutingMode: videoRouting,
        visualPacing,
        budgetCapUsd,
        customAiStyle: customAiStyle.trim() || undefined,
        autoPublishConnected,
        captionStyle,
        audioBedPreset,
        sceneMotionMode,
      });
    } catch {
      return null;
    }
  }, [
    composedPrompt,
    effectiveTitleOverride,
    formatMode,
    durationOverride,
    aspectOverride,
    qualityTier,
    videoRouting,
    visualPacing,
    budgetCapUsd,
    customAiStyle,
    autoPublishConnected,
    captionStyle,
    audioBedPreset,
    sceneMotionMode,
  ]);

  const readiness = useMemo(() => analyzePromptReadiness(composedPrompt), [composedPrompt]);

  const handleApplyJsonOverrides = (
    overrides: ExtractedJsonProjectOverrides,
    fileName: string
  ) => {
    if (overrides.title) onChangeTitleOverride(overrides.title);
    if (overrides.formatType) setFormatMode(overrides.formatType);
    if (overrides.targetDurationSec) setDurationOverride(overrides.targetDurationSec);
    if (overrides.aspectRatio) setAspectOverride(overrides.aspectRatio);
    if (overrides.customAiStyle) {
      setCustomAiStyle(overrides.customAiStyle);
    } else if (overrides.visualStyle) {
      setCustomAiStyle(overrides.visualStyle);
    }
    if (overrides.visualPacing) setVisualPacing(overrides.visualPacing);
    if (overrides.videoRoutingMode) setVideoRouting(overrides.videoRoutingMode);
    if (overrides.budgetCapUsd !== undefined) setBudgetCapUsd(overrides.budgetCapUsd);
    setShowAdvanced(true);
    const applied = summarizeJsonOverrides(overrides);
    onShowBanner(
      'success',
      `Applied ${applied.length > 0 ? applied.join(', ') : 'settings'} from "${fileName}".`
    );
  };

  const resetStagesToRunning = () => {
    const next = {} as Record<AutopilotStageId, { status: StageUiStatus; detail: string }>;
    for (const s of AUTOPILOT_STAGE_DEFINITIONS) {
      next[s.id] = {
        status: s.id === 'brief_and_plan' ? 'running' : 'idle',
        detail: s.description,
      };
    }
    setStageStates(next);
  };

  const handleSaveCastCard = async (card: Partial<CharacterCastCard>) => {
    if (!idToken) return;
    const res = await fetch('/api/studio/library', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ action: 'upsert_character_card', card }),
    });
    const data = await res.json();
    if (!res.ok) {
      onShowBanner('error', data.error || 'Failed to save Character Cast Card.');
      return;
    }
    setCharacterCards(data.characterCastLibrary || []);
    if (data.card?.id) setSelectedCastId(data.card.id);
    onShowBanner('success', `Saved Cast Card "${data.card?.name || card.name}" and locked for Autopilot.`);
  };

  const handleDeleteCastCard = async (cardId: string) => {
    if (!idToken) return;
    const res = await fetch('/api/studio/library', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ action: 'delete_character_card', cardId }),
    });
    const data = await res.json();
    if (res.ok) {
      setCharacterCards(data.characterCastLibrary || []);
      if (selectedCastId === cardId) setSelectedCastId(null);
      onShowBanner('success', 'Removed Character Cast Card.');
    }
  };

  const handleApplyChannelPreset = (preset: ChannelPresetBundle) => {
    setSelectedPresetId(preset.id);
    setFormatMode(preset.formatMode);
    setDurationOverride(preset.durationOverride);
    setAspectOverride(preset.aspectOverride);
    setQualityTier(preset.qualityTier);
    setVideoRouting(preset.videoRouting);
    setVisualPacing(preset.visualPacing);
    setSceneMotionMode(preset.sceneMotionMode);
    setCaptionStyle(preset.captionStyle);
    setAudioBedPreset(preset.audioBedPreset);
    setCustomAiStyle(preset.customAiStyle || '');
    setBudgetCapUsd(preset.budgetCapUsd);
    if (preset.characterCardId && characterCards.some((c) => c.id === preset.characterCardId)) {
      setSelectedCastId(preset.characterCardId);
    }
    onShowBanner('success', `Applied Channel Preset "${preset.name}".`);
  };

  const handleSaveCurrentAsPreset = async (name: string, description: string) => {
    if (!idToken) return;
    const res = await fetch('/api/studio/library', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        action: 'upsert_channel_preset',
        preset: {
          name,
          description,
          formatMode,
          durationOverride,
          aspectOverride,
          qualityTier,
          videoRouting,
          visualPacing,
          sceneMotionMode,
          captionStyle,
          audioBedPreset,
          customAiStyle,
          characterCardId: selectedCastId,
          budgetCapUsd,
        },
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      onShowBanner('error', data.error || 'Failed to save Channel Preset.');
      return;
    }
    setChannelPresets(data.channelPresets || []);
    if (data.preset?.id) setSelectedPresetId(data.preset.id);
    onShowBanner('success', `Saved Channel Preset "${name}".`);
  };

  const handleDeleteChannelPreset = async (presetId: string) => {
    if (!idToken) return;
    const res = await fetch('/api/studio/library', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ action: 'delete_channel_preset', presetId }),
    });
    const data = await res.json();
    if (res.ok) {
      setChannelPresets(data.channelPresets || []);
      if (selectedPresetId === presetId) setSelectedPresetId(null);
      onShowBanner('success', 'Deleted Channel Preset.');
    }
  };

  const handleContinueAsNextEpisode = async () => {
    if (!activeProject) return;
    const ordered = [...activeProjectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
    const lastNarration = ordered[ordered.length - 1]?.narrationText || '';
    const heroImg = latestArtifact?.thumbnailUrl || ordered[0]?.imageUrl || null;
    const draft = buildNextEpisodeDraft({
      previousProjectId: activeProject.id,
      previousTitle: activeProject.title,
      previousPrompt: activeProject.description || prompt,
      previousLastNarration: lastNarration,
      existingCard: selectedCastCard,
      heroThumbnailUrl: heroImg,
    });
    await handleSaveCastCard(draft.suggestedCastCard);
    setActiveEpisodeNumber(draft.episodeNumber);
    onChangeTitleOverride(draft.nextTitle);
    onChangePrompt(draft.nextPrompt);
    onShowBanner(
      'success',
      `Episode ${draft.episodeNumber} draft ready with "${draft.suggestedCastCard.name}" cast lock — press Run Autopilot whenever ready.`
    );
  };

  const handleRunBatchQueue = async () => {
    if (!isAuthenticated || !idToken) {
      onShowBanner('error', 'Sign in with Google to run Batch Autopilot.');
      onSignInRequested();
      return;
    }
    setIsBatchRunning(true);
    try {
      const queue = [...batchItems];
      let completedCount = 0;
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        if (item.status === 'completed') continue;
        queue[i] = { ...item, status: 'running', error: undefined };
        setBatchItems([...queue]);

        try {
          const lockedPrompt = injectCastLockIntoPrompt(item.prompt, selectedCastCard, i + 1);
          const res = await fetch('/api/studio/autopilot', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              prompt: lockedPrompt,
              formatType: formatMode,
              targetDurationSec: durationOverride > 0 ? durationOverride : undefined,
              aspectRatio: aspectOverride,
              qualityTier,
              videoRoutingMode: videoRouting,
              visualPacing,
              budgetCapUsd,
              customAiStyle: customAiStyle.trim() || undefined,
              convertImagesToVideos: sceneMotionMode !== 'ken_burns_2x',
              autoPublishConnected,
              captionStyle,
              audioBedPreset,
              sceneMotionMode,
              stream: false,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || `Batch item #${i + 1} failed.`);
          }
          queue[i] = {
            ...item,
            status: 'completed',
            projectId: data.project?.id,
            title: data.project?.title || item.prompt.slice(0, 48),
            videoUrl: data.signedVideoUrl || data.project?.finalVideoUrl || '',
          };
          completedCount++;
          setBatchItems([...queue]);
          if (data.project?.id) onSelectProject(data.project.id);
        } catch (itemErr) {
          queue[i] = {
            ...item,
            status: 'failed',
            error: itemErr instanceof Error ? itemErr.message : 'Batch render failed.',
          };
          setBatchItems([...queue]);
        }
      }
      await onRefreshWorkspace();
      onShowBanner('success', `Batch Autopilot finished: ${completedCount} video(s) compiled.`);
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleRunAutopilot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated || !idToken) {
      onShowBanner('error', 'Sign in with Google to run automated video creation.');
      onSignInRequested();
      return;
    }
    if (!previewSpec) {
      onShowBanner(
        'error',
        'Enter at least 8 characters or attach a JSON/text brief describing the video you want created.'
      );
      return;
    }

    setIsRunning(true);
    setProgressPct(4);
    setLatestArtifact(null);
    resetStagesToRunning();

    try {
      const res = await fetch('/api/studio/autopilot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          prompt: composedPrompt,
          title: effectiveTitleOverride,
          formatType: formatMode,
          targetDurationSec: durationOverride > 0 ? durationOverride : undefined,
          aspectRatio: aspectOverride,
          qualityTier,
          videoRoutingMode: videoRouting,
          visualPacing,
          budgetCapUsd,
          customAiStyle: customAiStyle.trim() || undefined,
          convertImagesToVideos: sceneMotionMode !== 'ken_burns_2x',
          autoPublishConnected,
          captionStyle,
          audioBedPreset,
          sceneMotionMode,
          sourceUrl: sourceUrl || undefined,
          discoverIdeaId: activeDiscoverHandoff?.ideaId,
          stream: true,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Autopilot failed (${res.status})`);
      }

      if (!res.body) {
        throw new Error('Server did not open live stream for automated production.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError: string | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = consumeSseBuffer(buffer);
        buffer = parsed.remainder;

        for (const evt of parsed.events) {
          try {
            const payload = JSON.parse(evt.data);
            if (evt.event === 'stage_update' && payload.stageId) {
              const sid = payload.stageId as AutopilotStageId;
              setStageStates((prev) => ({
                ...prev,
                [sid]: {
                  status: payload.status || 'running',
                  detail: payload.detail || prev[sid]?.detail || '',
                },
              }));
              if (typeof payload.progressPct === 'number') {
                setProgressPct(payload.progressPct);
              }
            } else if (evt.event === 'autopilot_complete' && payload.data) {
              const d = payload.data;
              setProgressPct(100);
              setLatestArtifact({
                projectId: d.project?.id,
                title: d.project?.title || previewSpec.title,
                signedVideoUrl: d.signedVideoUrl || d.project?.finalVideoUrl || '',
                thumbnailUrl: d.thumbnailUrl || d.project?.thumbnailUrl || null,
                subtitlesSrt: d.subtitlesSrt || '',
                primaryTitle: d.viralMetadata?.titles?.primary || d.project?.title || '',
                abTitle: d.viralMetadata?.titles?.ab_test_title || '',
                thumbnailText: d.viralMetadata?.titles?.thumbnail_text || '',
                durationSec: d.durationSec || previewSpec.targetDurationSec,
                fileSizeBytes: d.fileSizeBytes || 0,
                videoCodec: d.videoCodec || 'h264/aac',
                elapsedMs: d.elapsedMs || 0,
                qaReport: d.qaReport || null,
              });
              if (d.project?.id) {
                onSelectProject(d.project.id);
              }
              onClearDiscoverHandoff();
              await onRefreshWorkspace();
              onShowBanner(
                'success',
                `Autonomous production complete: "${d.project?.title || previewSpec.title}" compiled to verified MP4 with .SRT captions and publish kit.`
              );
            } else if (evt.event === 'autopilot_error') {
              streamError = payload.detail || payload.data?.error || 'Automated production stopped.';
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }

      if (streamError) {
        throw new Error(streamError);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Automated production encountered an error.';
      onShowBanner('error', msg);
      setStageStates((prev) => {
        const updated = { ...prev };
        (Object.keys(updated) as AutopilotStageId[]).forEach((k) => {
          if (updated[k].status === 'running') {
            updated[k] = { status: 'failed', detail: msg };
          }
        });
        return updated;
      });
    } finally {
      setIsRunning(false);
    }
  };

  const handleDownloadSrt = (srtText: string, fileNameSlug: string) => {
    const blob = new Blob([srtText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileNameSlug.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase()}.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const playableMp4Url =
    latestArtifact?.signedVideoUrl ||
    (activeProject?.finalVideoUrl &&
    (activeProject.finalVideoUrl.includes('.mp4') ||
      activeProject.finalVideoUrl.includes('/api/storage/signed'))
      ? activeProject.finalVideoUrl
      : '');

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-amber-400">
            End-to-End Prompt Automation
          </p>
          <h1
            className="text-2xl sm:text-3xl font-bold text-white tracking-tight"
            style={{ textWrap: 'balance' }}
          >
            Create a Complete Video from One Prompt
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
            Describe your video once. StoryFrame automatically writes the script, generates unique
            scene visuals and 24kHz voiceover, compiles an H.264/AAC MP4 master, and prepares
            captions and publish metadata with zero manual steps.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateTab('guide')}
          className="px-4 py-2 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <BookOpen className="w-4 h-4 text-amber-400" />
          Open Step-by-Step Guide
        </button>
      </div>

      {/* Discover Handoff Context (if coming from Discover Ideas) */}
      {activeDiscoverHandoff && (
        <div className="rounded-lg border border-amber-500/40 bg-slate-900/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="space-y-1">
            <div className="text-amber-400 font-semibold">
              Loaded from Discover Ideas: {activeDiscoverHandoff.title}
            </div>
            <p className="text-slate-300">
              {activeDiscoverHandoff.evidenceLabel} · {activeDiscoverHandoff.niche}
            </p>
          </div>
          <button
            type="button"
            onClick={onClearDiscoverHandoff}
            className="text-slate-400 hover:text-white underline self-start sm:self-center shrink-0 cursor-pointer"
          >
            Clear Idea Link
          </button>
        </div>
      )}

      {/* Main Prompt-to-Video Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Columns: Single-Prompt Autopilot Form + Optional Overrides */}
        <form
          onSubmit={handleRunAutopilot}
          className="lg:col-span-7 border border-slate-800 bg-slate-900/60 rounded-lg p-6 space-y-5"
        >
          <AutopilotCastPresetsBar
            characterCards={characterCards}
            selectedCastId={selectedCastId}
            onSelectCastId={setSelectedCastId}
            onSaveCastCard={handleSaveCastCard}
            onDeleteCastCard={handleDeleteCastCard}
            channelPresets={channelPresets}
            selectedPresetId={selectedPresetId}
            onApplyPreset={handleApplyChannelPreset}
            onSaveCurrentAsPreset={handleSaveCurrentAsPreset}
            onDeletePreset={handleDeleteChannelPreset}
            pinnedReferenceImageUrl={pinnedReferenceImageUrl}
            onChangePinnedReferenceImage={setPinnedReferenceImageUrl}
            batchMode={batchMode}
            onToggleBatchMode={setBatchMode}
            batchItems={batchItems}
            onChangeBatchItems={setBatchItems}
            isBatchRunning={isBatchRunning}
            onRunBatchQueue={handleRunBatchQueue}
            onSelectProject={onSelectProject}
            disabled={isRunning || isBatchRunning}
          />

          <PromptFileAttachmentBox
            id="autopilot-prompt"
            label="Video Prompt or Creative Brief"
            value={prompt}
            onChange={onChangePrompt}
            placeholder="Example: Create a 60-second vertical explainer showing how solid-state batteries stop thermal runaway, or attach a JSON storyboard/script file and add instructions here."
            rows={5}
            attachments={attachments}
            onAttachmentsChange={setAttachments}
            onApplyJsonOverrides={handleApplyJsonOverrides}
            helperTip={
              readiness.suggestions.length > 0 && composedPrompt.trim().length > 0
                ? readiness.suggestions[0]
                : null
            }
            disabled={isRunning}
          />

          {/* Real-Time Auto-Inferred Production Spec Preview */}
          {previewSpec && (
            <div className="rounded-md border border-slate-800 bg-slate-950/80 p-3.5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-slate-400">Format &amp; Length</div>
                <div className="text-white font-semibold font-mono tabular-nums mt-0.5">
                  {previewSpec.aspectRatio} · {previewSpec.targetDurationSec}s
                </div>
              </div>
              <div>
                <div className="text-slate-400">Scenes Planned</div>
                <div className="text-white font-semibold font-mono tabular-nums mt-0.5">
                  {previewSpec.sceneCount} scenes
                </div>
              </div>
              <div>
                <div className="text-slate-400">Target Channel</div>
                <div className="text-white font-semibold truncate mt-0.5">
                  {previewSpec.targetPlatform}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Total Credits</div>
                <div className="text-amber-400 font-semibold font-mono tabular-nums mt-0.5">
                  {previewSpec.estimatedCreditsRequired} cr (~${previewSpec.estimatedApiCostUsd.toFixed(2)})
                </div>
              </div>
            </div>
          )}

          {/* Optional Advanced Controls Accordion (Hidden by default for clean UX) */}
          <div className="border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex items-center justify-between w-full text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
                Optional Creative &amp; Budget Overrides (Auto-inferred if untouched)
              </span>
              {showAdvanced ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-4 space-y-4 pt-4 border-t border-slate-800/80">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="block text-xs text-slate-300">
                    Custom Title (Optional)
                    <input
                      type="text"
                      value={titleOverride}
                      onChange={(e) => onChangeTitleOverride(e.target.value)}
                      placeholder="Auto-generated from prompt"
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    Format Mode
                    <select
                      value={formatMode}
                      onChange={(e) => {
                        const next = e.target.value as 'auto' | 'short_form' | 'long_form';
                        setFormatMode(next);
                        setDurationOverride(0);
                      }}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="auto">Auto-detect from prompt</option>
                      <option value="short_form">Short-Form (60s–3m)</option>
                      <option value="long_form">Long-Form (5m–15m)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="block text-xs text-slate-300">
                    Aspect Ratio
                    <select
                      value={aspectOverride}
                      onChange={(e) =>
                        setAspectOverride(
                          e.target.value as 'auto' | '9:16' | '16:9' | '1:1'
                        )
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="9:16">9:16 Vertical</option>
                      <option value="16:9">16:9 Landscape</option>
                      <option value="1:1">1:1 Square</option>
                    </select>
                  </label>

                  <label className="block text-xs text-slate-300">
                    Duration (Seconds, 0 = Auto)
                    <input
                      type="number"
                      min={0}
                      max={900}
                      step={15}
                      value={durationOverride}
                      onChange={(e) => setDurationOverride(Math.max(0, Number(e.target.value) || 0))}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white font-mono tabular-nums"
                    />
                  </label>

                  <label className="block text-xs text-slate-300">
                    Quality Track
                    <select
                      value={qualityTier}
                      onChange={(e) => setQualityTier(e.target.value as QualityTrackId)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="fast_preview">720p Draft ($0.03/scene)</option>
                      <option value="standard">1080p Standard ($0.07/scene)</option>
                      <option value="high_quality">4K Master ($0.14/scene)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="block text-xs text-slate-300">
                    Video Provider Mix
                    <select
                      value={videoRouting}
                      onChange={(e) => setVideoRouting(e.target.value as VideoRoutingMode)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {VIDEO_ROUTING_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.shortLabel}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block text-xs text-slate-300">
                    Budget Target ($ USD)
                    <input
                      type="number"
                      min={0.3}
                      max={100}
                      step={0.25}
                      value={budgetCapUsd}
                      onChange={(e) =>
                        setBudgetCapUsd(Math.max(0.3, Number(e.target.value) || 0.3))
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white font-mono tabular-nums"
                    />
                  </label>

                  <label className="block text-xs text-slate-300">
                    Visual Pacing
                    <select
                      value={visualPacing}
                      onChange={(e) => setVisualPacing(e.target.value as VideoGenVisualPacing)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="FAST">Fast (Short-form cuts)</option>
                      <option value="MEDIUM">Medium (Balanced)</option>
                      <option value="SLOW">Slow (Documentary)</option>
                    </select>
                  </label>
                </div>

                {(() => {
                  const isConfigured = (id: string, fallbackId?: string) =>
                    providers.length === 0
                      ? true
                      : providers.some(
                          (p) => (p.id === id || (fallbackId && p.id === fallbackId)) && p.configured
                        );
                  const mixProviders = [
                    { label: 'VideoGen', active: isConfigured('videogen') },
                    { label: 'Everypixel', active: isConfigured('everypixel_video') },
                    {
                      label: 'Leonardo AI',
                      active: isConfigured('leonardo_motion', 'leonardo_ai'),
                    },
                    { label: 'Cloudflare FLUX', active: isConfigured('cloudflare_workers_ai') },
                    { label: 'Pexels Stock Video', active: isConfigured('pexels_video', 'stock_media_providers') },
                    { label: 'JSON2Video', active: isConfigured('json2video') },
                  ];
                  const configuredCount = mixProviders.filter((p) => p.active).length;
                  const activeMode = VIDEO_ROUTING_MODE_OPTIONS.find(
                    (opt) => opt.value === videoRouting
                  );
                  return (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-slate-300">
                          Providers in Video Mix ({configuredCount}/{mixProviders.length} configured
                          in Secrets)
                        </span>
                        <span className="font-mono text-slate-400">
                          {mixProviders.map((item, idx) => (
                            <React.Fragment key={item.label}>
                              {idx > 0 && <span className="mx-1.5 text-slate-600">·</span>}
                              <span
                                className={
                                  item.active ? 'text-emerald-400' : 'text-slate-500'
                                }
                              >
                                {item.label}
                              </span>
                            </React.Fragment>
                          ))}
                        </span>
                      </div>
                      {activeMode && (
                        <p className="text-[11px] text-slate-400">{activeMode.description}</p>
                      )}
                    </div>
                  );
                })()}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label htmlFor="custom-ai-style" className="text-xs text-slate-300">
                      Custom Visual Art Direction (Optional)
                    </label>
                    <button
                      type="button"
                      onClick={() => setCustomAiStyle(WATERCOLOR_UNCLUTTERED_AI_STYLE)}
                      className="text-xs text-amber-400 hover:underline cursor-pointer"
                    >
                      Apply Clean Watercolor Preset
                    </button>
                  </div>
                  <input
                    id="custom-ai-style"
                    type="text"
                    value={customAiStyle}
                    onChange={(e) => setCustomAiStyle(e.target.value)}
                    placeholder="Optional custom art style applied across scenes"
                    className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="block text-xs text-slate-300">
                    Scene Motion Engine
                    <select
                      value={sceneMotionMode}
                      onChange={(e) => setSceneMotionMode(e.target.value as SceneMotionMode)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {SCENE_MOTION_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block text-xs text-slate-300">
                    Caption Style Preset
                    <select
                      value={captionStyle}
                      onChange={(e) => setCaptionStyle(e.target.value as CaptionStylePreset)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {CAPTION_STYLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block text-xs text-slate-300">
                    Music Bed &amp; Cut SFX
                    <select
                      value={audioBedPreset}
                      onChange={(e) => setAudioBedPreset(e.target.value as AudioBedPreset)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {AUDIO_BED_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPublishConnected}
                    onChange={(e) => setAutoPublishConnected(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>
                    Automatically dispatch to connected channels (YouTube/Composio) upon completion
                  </span>
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="text-xs text-slate-400 font-mono tabular-nums">
              {creditsRemaining !== null
                ? `Balance: ${creditsRemaining} credits`
                : 'Sign in required to run'}
            </div>
            <button
              type="submit"
              disabled={isRunning || !previewSpec}
              className="px-6 py-3 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Automating End-to-End Pipeline...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  Create Complete Video Automatically
                </>
              )}
            </button>
          </div>
        </form>

        {/* Right 5 Columns: Live Autonomous Pipeline Progress & Result Player */}
        <div className="lg:col-span-5 space-y-5">
          {/* 6-Stage Autonomous Progress Tracker */}
          <div className="border border-slate-800 bg-slate-900/60 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                Autonomous Execution Pipeline
              </h2>
              <span className="text-xs font-mono tabular-nums text-amber-400">
                {progressPct}%
              </span>
            </div>

            <div className="h-1.5 w-full rounded-full bg-slate-950 overflow-hidden border border-slate-800">
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <ol className="divide-y divide-slate-800/80">
              {AUTOPILOT_STAGE_DEFINITIONS.map((stage) => {
                const st = stageStates[stage.id];
                return (
                  <li key={stage.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start gap-3">
                    <div className="mt-0.5 shrink-0">
                      {st?.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      ) : st?.status === 'running' ? (
                        <Loader2 className="w-4 h-4 text-amber-400 animate-spin" />
                      ) : st?.status === 'failed' ? (
                        <AlertTriangle className="w-4 h-4 text-rose-400" />
                      ) : (
                        <span className="inline-flex items-center justify-center w-4 h-4 text-[11px] font-mono tabular-nums text-slate-500">
                          {stage.order}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white">
                        {stage.title}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 leading-snug">
                        {st?.detail || stage.description}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Ready Master Player & Publish Actions */}
          {(playableMp4Url || activeProjectScenes.length > 0) && (
            <div className="border border-slate-800 bg-slate-900/60 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs text-emerald-400 font-medium">
                    {latestArtifact ? 'Autopilot Master Ready' : 'Latest Studio Output'}
                  </div>
                  <h3 className="text-sm font-semibold text-white truncate">
                    {latestArtifact?.title || activeProject?.title || 'Active Video'}
                  </h3>
                </div>
                {latestArtifact && (
                  <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                    {Math.round(latestArtifact.elapsedMs / 1000)}s build
                  </span>
                )}
              </div>

              {playableMp4Url ? (
                <video
                  controls
                  playsInline
                  src={playableMp4Url}
                  className="w-full rounded-md border border-slate-800 bg-black aspect-video max-h-[260px]"
                />
              ) : (
                <div className="relative rounded-md overflow-hidden border border-slate-800 bg-slate-950 h-[220px]">
                  <CinemaMotionPlayer
                    scenes={activeProjectScenes}
                    activeSceneIndex={previewSceneIdx}
                    isPlaying={previewPlaying}
                    onTogglePlay={setPreviewPlaying}
                    onSelectSceneIndex={setPreviewSceneIdx}
                    projectTitle={activeProject?.title || 'Studio Preview'}
                    aspectRatio={activeProject?.aspectRatio || '16:9'}
                  />
                </div>
              )}

              {latestArtifact?.qaReport && (
                <div className="rounded border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] font-mono tabular-nums text-slate-300 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {latestArtifact.qaReport.resolution} · {latestArtifact.qaReport.fps}fps ·{' '}
                    {latestArtifact.qaReport.codecProfile}
                  </span>
                  <span>
                    AAC {(latestArtifact.qaReport.audioSampleRate / 1000).toFixed(0)}kHz/{latestArtifact.qaReport.audioBitrateKbps}k · Δ={latestArtifact.qaReport.avStartOffsetSec.toFixed(3)}s
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                {playableMp4Url && (
                  <a
                    href={
                      playableMp4Url.includes('/api/storage/signed')
                        ? `${playableMp4Url}&download=1`
                        : playableMp4Url
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="px-3.5 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download MP4
                  </a>
                )}

                {latestArtifact?.subtitlesSrt && (
                  <button
                    type="button"
                    onClick={() =>
                      handleDownloadSrt(latestArtifact.subtitlesSrt, latestArtifact.title)
                    }
                    className="px-3 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Film className="w-3.5 h-3.5 text-amber-400" />
                    Download .SRT
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onNavigateTab('production')}
                  className="px-3 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 text-amber-400" />
                  Edit Scenes
                </button>

                <button
                  type="button"
                  onClick={() => onNavigateTab('publish')}
                  className="px-3 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5 text-amber-400" />
                  Publish Kit
                </button>

                {activeProjectScenes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextOpen = !showQuickFix;
                      setShowQuickFix(nextOpen);
                      if (nextOpen && !fixSceneId && activeProjectScenes[0]) {
                        const first = activeProjectScenes[0];
                        setFixSceneId(first.id);
                        setFixImagePrompt(first.imagePrompt || first.visualDescription || '');
                        setFixNarration(first.narrationText || '');
                        setFixCamera(first.cameraMovement || 'Auto Alternate');
                      }
                    }}
                    className="px-3 py-2 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    {showQuickFix ? 'Hide 1-Scene Fix' : 'Quick 1-Scene Fix'}
                  </button>
                )}
              </div>

              {/* Thumbnail & A/B Title Publishing Preview */}
              {latestArtifact && (latestArtifact.primaryTitle || latestArtifact.thumbnailUrl) && (
                <div className="rounded-md border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-slate-200">
                      Thumbnail &amp; Title Kit Ready
                    </span>
                    {latestArtifact.abTitle && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setSelectedTitleVariant('primary')}
                          className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                            selectedTitleVariant === 'primary'
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          Title A
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedTitleVariant('ab')}
                          className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                            selectedTitleVariant === 'ab'
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          Title B
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex items-start gap-3">
                    {(latestArtifact.thumbnailUrl || activeProjectScenes[0]?.imageUrl) && (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={
                          latestArtifact.thumbnailUrl ||
                          activeProjectScenes[0]?.imageUrl ||
                          ''
                        }
                        alt="Video thumbnail preview"
                        referrerPolicy="no-referrer"
                        className="w-20 h-14 rounded object-cover border border-slate-800 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-medium text-white leading-snug">
                          {selectedTitleVariant === 'ab' && latestArtifact.abTitle
                            ? latestArtifact.abTitle
                            : latestArtifact.primaryTitle}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const txt =
                              selectedTitleVariant === 'ab' && latestArtifact.abTitle
                                ? latestArtifact.abTitle
                                : latestArtifact.primaryTitle;
                            if (typeof navigator !== 'undefined' && navigator.clipboard) {
                              navigator.clipboard.writeText(txt).catch(() => {});
                              onShowBanner('success', 'Copied title to clipboard.');
                            }
                          }}
                          title="Copy title"
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 shrink-0 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      </div>
                      {latestArtifact.thumbnailText && (
                        <div className="text-[11px] text-amber-300 font-mono">
                          Thumb Hook: {latestArtifact.thumbnailText}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Post-Render Quick 1-Scene Fix & Fast Re-Compile Drawer */}
              {showQuickFix && activeProjectScenes.length > 0 && activeProject && (
                <div className="rounded-md border border-slate-800 bg-slate-950/90 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      Fix 1 Scene &amp; Fast Re-Compile MP4
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Zero full re-run needed
                    </span>
                  </div>

                  {/* Clickable Scene Strip */}
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {activeProjectScenes.map((sc) => {
                      const active = sc.id === fixSceneId;
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => {
                            setFixSceneId(sc.id);
                            setFixImagePrompt(sc.imagePrompt || sc.visualDescription || '');
                            setFixNarration(sc.narrationText || '');
                            setFixCamera(sc.cameraMovement || 'Auto Alternate');
                          }}
                          className={`shrink-0 w-16 rounded border p-1 text-left transition-colors cursor-pointer ${
                            active
                              ? 'border-amber-500 bg-slate-800'
                              : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                          }`}
                        >
                          <div className="h-10 w-full rounded overflow-hidden bg-slate-950 mb-1">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={
                                sc.imageUrl ||
                                '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
                              }
                              alt={`Scene ${sc.sceneNumber}`}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="text-[10px] font-mono text-amber-400 text-center">
                            #{String(sc.sceneNumber).padStart(2, '0')}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {fixSceneId && (
                    <div className="space-y-2.5">
                      <label className="block text-[11px] text-slate-300">
                        Scene Visual Prompt
                        <textarea
                          rows={2}
                          value={fixImagePrompt}
                          onChange={(e) => setFixImagePrompt(e.target.value)}
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800 text-xs text-white"
                        />
                      </label>
                      <label className="block text-[11px] text-slate-300">
                        Scene Narration
                        <textarea
                          rows={2}
                          value={fixNarration}
                          onChange={(e) => setFixNarration(e.target.value)}
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800 text-xs text-white"
                        />
                      </label>
                      <label className="block text-[11px] text-slate-300">
                        Ken Burns Motion
                        <select
                          value={fixCamera}
                          onChange={(e) => setFixCamera(e.target.value)}
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800 text-xs text-white"
                        >
                          {KEN_BURNS_CAMERA_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {(['image_only', 'voice_only', 'both'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            disabled={isFixingScene || isRecompiling}
                            onClick={async () => {
                              if (!idToken || !fixSceneId) return;
                              setIsFixingScene(true);
                              try {
                                const res = await fetch('/api/scenes', {
                                  method: 'PATCH',
                                  headers: {
                                    'Content-Type': 'application/json',
                                    Authorization: `Bearer ${idToken}`,
                                  },
                                  body: JSON.stringify({
                                    action: 'regenerate_scene',
                                    sceneId: fixSceneId,
                                    regenerateMode: mode,
                                    aspectRatio: activeProject.aspectRatio,
                                    imagePrompt: fixImagePrompt,
                                    narrationText: fixNarration,
                                    cameraMovement: fixCamera,
                                  }),
                                });
                                const data = await res.json().catch(() => ({}));
                                if (!res.ok) {
                                  throw new Error(data.error || 'Scene regeneration failed');
                                }
                                await onRefreshWorkspace();
                                onShowBanner(
                                  'success',
                                  `Updated scene (${mode.replace('_', ' ')}). Click "Fast Re-Compile MP4" to export the updated video.`
                                );
                              } catch (err) {
                                onShowBanner(
                                  'error',
                                  err instanceof Error ? err.message : 'Failed to fix scene'
                                );
                              } finally {
                                setIsFixingScene(false);
                              }
                            }}
                            className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3 h-3 text-amber-400 ${isFixingScene ? 'animate-spin' : ''}`}
                            />
                            {mode === 'image_only'
                              ? 'Fix Frame Only'
                              : mode === 'voice_only'
                              ? 'Re-Voice Only'
                              : 'Fix Frame + Voice'}
                          </button>
                        ))}

                        <button
                          type="button"
                          disabled={isFixingScene || isRecompiling}
                          onClick={async () => {
                            if (!idToken || !activeProject) return;
                            setIsRecompiling(true);
                            try {
                              const res = await fetch('/api/render', {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  Authorization: `Bearer ${idToken}`,
                                },
                                body: JSON.stringify({
                                  action: 'create_render',
                                  projectId: activeProject.id,
                                  aspectRatio: activeProject.aspectRatio,
                                  durationSec: activeProject.targetDurationSec,
                                  resolution: qualityTier === 'fast_preview' ? '720p' : '1080p',
                                  captionStyle,
                                  audioBedPreset,
                                  sceneMotionMode,
                                }),
                              });
                              const data = await res.json().catch(() => ({}));
                              if (!res.ok) {
                                throw new Error(data.error || 'Fast re-compile failed');
                              }
                              if (data.signedDownloadUrl) {
                                setLatestArtifact((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        signedVideoUrl: data.signedDownloadUrl,
                                        durationSec: data.durationSec || prev.durationSec,
                                        fileSizeBytes: data.fileSizeBytes || prev.fileSizeBytes,
                                        qaReport: data.qaReport || prev.qaReport,
                                      }
                                    : prev
                                );
                              }
                              await onRefreshWorkspace();
                              onShowBanner(
                                'success',
                                'Fast re-compile complete! Your updated MP4 master is ready above.'
                              );
                            } catch (err) {
                              onShowBanner(
                                'error',
                                err instanceof Error ? err.message : 'Fast re-compile failed'
                              );
                            } finally {
                              setIsRecompiling(false);
                            }
                          }}
                          className="ml-auto px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          {isRecompiling ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Film className="w-3 h-3" />
                          )}
                          {isRecompiling ? 'Re-Compiling...' : 'Fast Re-Compile MP4'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeProject && (
                <AutopilotFinishToolkit
                  idToken={idToken}
                  projectId={activeProject.id}
                  projectTitle={activeProject.title}
                  projectDescription={activeProject.description}
                  aspectRatio={activeProject.aspectRatio}
                  targetDurationSec={activeProject.targetDurationSec}
                  signedVideoUrl={playableMp4Url || ''}
                  thumbnailUrl={latestArtifact?.thumbnailUrl || activeProjectScenes[0]?.imageUrl || null}
                  primaryTitle={latestArtifact?.primaryTitle || activeProject.title}
                  abTitle={latestArtifact?.abTitle || `${activeProject.title} — Alternate Cut`}
                  selectedTitleVariant={selectedTitleVariant === 'primary' ? 'A' : 'B'}
                  thumbnailText={latestArtifact?.thumbnailText || activeProject.title}
                  subtitlesSrt={latestArtifact?.subtitlesSrt || ''}
                  scenes={activeProjectScenes}
                  onThumbnailUpdated={(nextThumb) =>
                    setLatestArtifact((prev) => (prev ? { ...prev, thumbnailUrl: nextThumb } : prev))
                  }
                  onVideoRepurposed={(nextUrl) =>
                    setLatestArtifact((prev) => (prev ? { ...prev, signedVideoUrl: nextUrl } : prev))
                  }
                  onContinueNextEpisode={() => void handleContinueAsNextEpisode()}
                  onRefreshWorkspace={onRefreshWorkspace}
                  onNavigateTab={onNavigateTab}
                  onShowBanner={onShowBanner}
                />
              )}
            </div>
          )}

          {/* Clean empty guidance state when no project exists yet */}
          {!playableMp4Url && activeProjectScenes.length === 0 && (
            <div className="border border-slate-800 bg-slate-900/40 rounded-lg p-5 space-y-3 text-xs text-slate-400">
              <div className="font-semibold text-white">Clean Workspace Ready</div>
              <p className="leading-relaxed">
                Your studio starts clean. Enter a prompt on the left to produce a finished MP4 with
                zero manual intervention, or open the{' '}
                <button
                  type="button"
                  onClick={() => onNavigateTab('guide')}
                  className="text-amber-400 hover:underline cursor-pointer"
                >
                  Step-by-Step Guide
                </button>{' '}
                to build a structured prompt from proven templates.
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('discover')}
                className="text-amber-400 hover:underline font-medium cursor-pointer"
              >
                Need an idea? Browse Discover Ideas →
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
