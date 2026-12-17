'use client';

import React, { useCallback, useEffect, useState } from 'react';

type OpsTab =
  | 'pipeline'
  | 'versions'
  | 'preflight'
  | 'reviews'
  | 'creative'
  | 'providers'
  | 'export_presets'
  | 'observability';

interface StudioOperationsPanelProps {
  idToken: string;
  activeProjectId: number | null;
  activeProjectTitle: string;
  onRefreshWorkspace: () => Promise<void> | void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
}

interface PipelineStage {
  stage: string;
  jobId: number;
  status: string;
  progress: number;
  attempt: number;
  retryCount: number;
  elapsedMs: number;
  providerName: string;
  modelName: string;
  errorInfo: string | null;
  actionableError: string | null;
  completedScenes: number;
  totalScenes: number;
}

interface PipelineState {
  project: {
    id: number;
    title: string;
    status: string;
    progress: number;
    aspectRatio: string;
    targetDurationSec: number;
  };
  stages: PipelineStage[];
  failedStage: string | null;
  totalProgress: number;
  totalCostUsd: number;
  totalEstimatedCostUsd: number;
}

interface VersionSummary {
  id: number;
  versionNumber: number;
  label: string;
  createdAt: string;
  summary: {
    restorable: boolean;
    title: string | null;
    sceneCount: number;
    scriptCount: number;
    storyboardCount: number;
    targetDurationSec: number | null;
    aspectRatio: string | null;
  };
}

interface PreflightCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

interface PreflightReport {
  passed: boolean;
  checks: PreflightCheck[];
  summary: { checks: number; pass: number; warn: number; fail: number; totalDurationSec: number; targetDurationSec: number; sceneCount: number };
  checkedAt: string;
}

interface ReviewItem {
  id: number;
  targetType: string;
  targetId: number | null;
  status: string;
  submittedByUid: string;
  decidedByUid: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ReviewComment {
  id: number;
  reviewItemId: number | null;
  targetType: string;
  targetId: number | null;
  authorUid: string;
  body: string;
  createdAt: string;
}

interface ReviewAudit {
  id: number;
  targetType: string;
  targetId: number | null;
  actorUid: string;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: string;
}

interface CreativeControlsData {
  brandKits: Array<{ id: number; name: string; isDefault: boolean; brandKitJson: Record<string, unknown> }>;
  styleReferences: Array<{ id: number; name: string; description: string; visualStylePrompt: string; isDefault: boolean }>;
  voicePresets: Array<{ id: number; name: string; voiceName: string; stylePrompt: string; isDefault: boolean }>;
  defaults: { brandKit: Record<string, unknown>; voiceProfile: Record<string, unknown> | null };
}

interface ContinuityReport {
  passed: boolean;
  score: number;
  issues: Array<{ code: string; severity: string; message: string; sceneNumber?: number | null }>;
}

interface ProviderTransparency {
  qualityTier: string;
  routingMode: string;
  budgetCapUsd: number | null;
  stages: Array<{
    stage: string;
    status: string;
    providerName: string;
    modelName: string;
    fallbackUsed: boolean;
    selectedReason: string;
    qualityTradeoff: string;
    estimatedCostUsd: number;
    actualCostUsd: number;
    latencyMs: number;
  }>;
  fallbackEvents: Array<{ stage: string; sceneNumber?: number; provider: string; reason: string }>;
  totals: { stageCount: number; estimatedCostUsd: number; actualCostUsd: number; latencyMs: number; fallbackStageCount: number };
  configuredProviders: Array<{ id: string; name: string; category: string; configured: boolean; status: string; activeModelOrEndpoint: string }>;
}

interface ExportPreset {
  id: string;
  name: string;
  platform: string;
  aspectRatio: string;
  resolution: string;
  minDurationSec: number;
  maxDurationSec: number;
  isBuiltIn: boolean;
}

interface ExportPackage {
  preset: ExportPreset;
  format: { aspectRatio: string; resolution: string; totalDurationSec: number; thumbnailUrl: string | null; videoUrl: string | null };
  captions: { enabled: boolean; style: string; cueCount: number; subtitlesSrt: string };
  metadata: { platform: string; title: string; description: string; tags: string[]; privacyStatus: string; aiDisclosure: boolean };
  compliance: {
    passed: boolean;
    readyToPublish: boolean;
    failedCount: number;
    warningCount: number;
    checks: Array<{ id: string; label: string; status: string; detail: string }>;
  };
  savedPublishingJobId: number | null;
}

interface ObservabilityOverview {
  generatedAt: string;
  metrics: {
    jobs: { total: number; completed: number; failed: number; running: number; queued: number; failureRatePct: number; averageLatencyMs: number; stalledRunning: number };
    providerRequests: { total: number; failed: number; failureRatePct: number; averageLatencyMs: number };
    renders: { total: number; failed: number; completed: number };
    publishing: { total: number; failed: number; published: number };
    recentErrorEvents: number;
    averageRequestLatencyMs: number | null;
  };
  alerts: Array<{ severity: string; code: string; message: string; count: number }>;
  logs: Array<{ id: number; level: string; category: string; message: string; requestId: string | null; jobId: string | null; latencyMs: number | null; createdAt: string }>;
}

const TABS: Array<{ id: OpsTab; label: string }> = [
  { id: 'pipeline', label: 'Pipeline & Jobs' },
  { id: 'versions', label: 'Versions' },
  { id: 'preflight', label: 'Preflight' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'creative', label: 'Creative Controls' },
  { id: 'providers', label: 'Provider Transparency' },
  { id: 'export_presets', label: 'Export Presets' },
  { id: 'observability', label: 'Observability' },
];

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function statusTone(status: string): string {
  if (status === 'completed' || status === 'published' || status === 'pass' || status === 'approved') {
    return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  }
  if (status === 'failed' || status === 'reject' || status === 'rejected' || status === 'fail') {
    return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
  }
  if (status === 'running' || status === 'uploading' || status === 'warn' || status === 'pending_review' || status === 'changes_requested') {
    return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
  }
  return 'text-slate-300 border-slate-600 bg-slate-800/60';
}

export default function StudioOperationsPanel({
  idToken,
  activeProjectId,
  activeProjectTitle,
  onRefreshWorkspace,
  onShowBanner,
}: StudioOperationsPanelProps) {
  const [activeTab, setActiveTab] = useState<OpsTab>('pipeline');
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const [pipeline, setPipeline] = useState<PipelineState | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionLabel, setVersionLabel] = useState('');
  const [baseVersionId, setBaseVersionId] = useState<number | null>(null);
  const [targetVersionId, setTargetVersionId] = useState<number | null>(null);
  const [comparison, setComparison] = useState<Record<string, unknown> | null>(null);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [reviews, setReviews] = useState<{
    reviewItems: ReviewItem[];
    comments: ReviewComment[];
    auditTrail: ReviewAudit[];
  } | null>(null);
  const [reviewTargetType, setReviewTargetType] = useState<'script' | 'scene' | 'final_cut'>('final_cut');
  const [reviewTargetId, setReviewTargetId] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [selectedReviewItemId, setSelectedReviewItemId] = useState<number | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const [creative, setCreative] = useState<CreativeControlsData | null>(null);
  const [continuity, setContinuity] = useState<ContinuityReport | null>(null);
  const [brandKitName, setBrandKitName] = useState('Primary Brand Kit');
  const [brandName, setBrandName] = useState('STORYFRAME AI STUDIO');
  const [watermarkText, setWatermarkText] = useState('STORYFRAME · 60FPS');
  const [styleName, setStyleName] = useState('Editorial Film Look');
  const [stylePrompt, setStylePrompt] = useState('Leica 35mm documentary lighting with warm highlights');
  const [voicePresetName, setVoicePresetName] = useState('Documentary Narrator');
  const [voiceName, setVoiceName] = useState('Kore');
  const [voiceStylePrompt, setVoiceStylePrompt] = useState('Authoritative, warm, clear pacing');
  const [transparency, setTransparency] = useState<ProviderTransparency | null>(null);
  const [presets, setPresets] = useState<ExportPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState('youtube_landscape');
  const [exportPackage, setExportPackage] = useState<ExportPackage | null>(null);
  const [observability, setObservability] = useState<ObservabilityOverview | null>(null);

  const authHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    }),
    [idToken]
  );

  const apiRequest = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(path, {
        ...init,
        headers: {
          ...authHeaders(),
          ...(init?.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      return data;
    },
    [authHeaders]
  );

  const requireProject = useCallback((): number | null => {
    if (!activeProjectId) {
      setLocalError('Select a production project in the left sidebar first.');
      return null;
    }
    return activeProjectId;
  }, [activeProjectId]);

  const loadPipeline = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setPipeline(null);
      return;
    }
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest(`/api/projects/pipeline?projectId=${activeProjectId}`);
      setPipeline(data.pipeline);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load pipeline.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  const loadVersions = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setVersions([]);
      return;
    }
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest(`/api/projects/versions?projectId=${activeProjectId}`);
      const rows: VersionSummary[] = data.versions || [];
      setVersions(rows);
      const rowIds = new Set(rows.map((row) => row.id));
      setBaseVersionId((prev) =>
        prev && rowIds.has(prev) ? prev : rows[rows.length - 1]?.id ?? null
      );
      setTargetVersionId((prev) => (prev && rowIds.has(prev) ? prev : rows[0]?.id ?? null));
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load versions.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  const loadPreflight = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setPreflight(null);
      return;
    }
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest(`/api/projects/preflight?projectId=${activeProjectId}`);
      setPreflight(data.preflight);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to run preflight.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  const loadReviews = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setReviews(null);
      return;
    }
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest(`/api/reviews?projectId=${activeProjectId}`);
      setReviews({
        reviewItems: data.reviewItems || [],
        comments: data.comments || [],
        auditTrail: data.auditTrail || [],
      });
      const reviewItemIds = new Set<number>(
        (data.reviewItems || []).map((item: ReviewItem) => item.id)
      );
      setSelectedReviewItemId((prev) =>
        prev && reviewItemIds.has(prev) ? prev : data.reviewItems?.[0]?.id ?? null
      );
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load reviews.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  const loadCreative = useCallback(async () => {
    if (!idToken) return;
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest('/api/studio/creative-controls');
      setCreative(data);
      if (data.defaults?.brandKit) {
        const kit = data.defaults.brandKit as Record<string, unknown>;
        if (typeof kit.brandName === 'string') setBrandName(kit.brandName);
        if (typeof kit.watermarkText === 'string') setWatermarkText(kit.watermarkText);
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load creative controls.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken]);

  const loadTransparency = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setTransparency(null);
      return;
    }
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest(
        `/api/projects/provider-transparency?projectId=${activeProjectId}`
      );
      setTransparency(data.transparency);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load provider transparency.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  const loadPresets = useCallback(async () => {
    if (!idToken) return;
    setLoading(true);
    setLocalError(null);
    try {
      const data = await apiRequest('/api/studio/export-presets');
      setPresets(data.presets || []);
      setSelectedPresetId((prev) => prev || data.presets?.[0]?.id || 'youtube_landscape');
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load export presets.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken]);

  const loadObservability = useCallback(async () => {
    if (!idToken) return;
    setLoading(true);
    setLocalError(null);
    try {
      const query = activeProjectId ? `?projectId=${activeProjectId}` : '';
      const data = await apiRequest(`/api/observability${query}`);
      setObservability(data.observability);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : 'Failed to load observability.');
    } finally {
      setLoading(false);
    }
  }, [apiRequest, idToken, activeProjectId]);

  useEffect(() => {
    setPipeline(null);
    setVersions([]);
    setVersionLabel('');
    setBaseVersionId(null);
    setTargetVersionId(null);
    setComparison(null);
    setPreflight(null);
    setReviews(null);
    setSelectedReviewItemId(null);
    setCommentBody('');
    setDecisionNote('');
    setContinuity(null);
    setTransparency(null);
    setExportPackage(null);
    setObservability(null);
    setLocalError(null);
  }, [activeProjectId]);

  useEffect(() => {
    if (!idToken) return;
    if (activeTab === 'pipeline') void loadPipeline();
    else if (activeTab === 'versions') void loadVersions();
    else if (activeTab === 'preflight') void loadPreflight();
    else if (activeTab === 'reviews') void loadReviews();
    else if (activeTab === 'creative') void loadCreative();
    else if (activeTab === 'providers') void loadTransparency();
    else if (activeTab === 'export_presets') void loadPresets();
    else if (activeTab === 'observability') void loadObservability();
  }, [
    activeTab,
    activeProjectId,
    idToken,
    loadPipeline,
    loadVersions,
    loadPreflight,
    loadReviews,
    loadCreative,
    loadTransparency,
    loadPresets,
    loadObservability,
  ]);

  const handlePipelineAction = async (action: 'resume' | 'retry' | 'cancel', stage?: string) => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      await apiRequest('/api/projects/pipeline', {
        method: 'POST',
        body: JSON.stringify({ projectId, action, ...(stage ? { stage } : {}) }),
      });
      await Promise.all([loadPipeline(), Promise.resolve(onRefreshWorkspace())]);
      onShowBanner('success', `Pipeline ${action} requested${stage ? ` for stage ${stage}` : ''}.`);
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : `Pipeline ${action} failed.`);
    }
  };

  const handleCreateVersion = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      await apiRequest('/api/projects/versions', {
        method: 'POST',
        body: JSON.stringify({ projectId, action: 'create', label: versionLabel || undefined }),
      });
      setVersionLabel('');
      await loadVersions();
      onShowBanner('success', 'Snapshot saved.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Snapshot failed.');
    }
  };

  const handleRestoreVersion = async (versionId: number) => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      const data = await apiRequest('/api/projects/versions', {
        method: 'POST',
        body: JSON.stringify({ projectId, action: 'restore', versionId }),
      });
      await Promise.all([loadVersions(), Promise.resolve(onRefreshWorkspace())]);
      onShowBanner(
        'success',
        `Restored v${data.versionNumber}. Safety snapshot #${data.safetySnapshotId} was saved.`
      );
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Restore failed.');
    }
  };

  const handleCompareVersions = async () => {
    const projectId = requireProject();
    if (!projectId || !baseVersionId || !targetVersionId) {
      onShowBanner('error', 'Choose a base version and a target version.');
      return;
    }
    try {
      const data = await apiRequest('/api/projects/versions', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          action: 'compare',
          baseVersionId,
          targetVersionId,
        }),
      });
      setComparison(data);
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Compare failed.');
    }
  };

  const handleSubmitReview = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      await apiRequest('/api/reviews', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          action: 'submit',
          targetType: reviewTargetType,
          targetId: reviewTargetType === 'final_cut' ? null : Number(reviewTargetId || 0),
          note: reviewNote || null,
        }),
      });
      setReviewNote('');
      await loadReviews();
      onShowBanner('success', 'Submitted for review.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Submit failed.');
    }
  };

  const handleDecision = async (action: 'approve' | 'request_changes' | 'reject') => {
    const projectId = requireProject();
    if (!projectId || !selectedReviewItemId) {
      onShowBanner('error', 'Select a review item first.');
      return;
    }
    try {
      await apiRequest('/api/reviews', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          action,
          reviewItemId: selectedReviewItemId,
          note: decisionNote || null,
        }),
      });
      setDecisionNote('');
      await loadReviews();
      onShowBanner('success', `Review marked ${action.replace('_', ' ')}.`);
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Decision failed.');
    }
  };

  const handleComment = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    if (!commentBody.trim()) {
      onShowBanner('error', 'Write a comment first.');
      return;
    }
    try {
      await apiRequest('/api/reviews', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          action: 'comment',
          reviewItemId: selectedReviewItemId,
          body: commentBody,
        }),
      });
      setCommentBody('');
      await loadReviews();
      onShowBanner('success', 'Comment added.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Comment failed.');
    }
  };

  const handleSaveBrandKit = async () => {
    try {
      await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_brand_kit',
          name: brandKitName,
          brandKit: { brandName, watermarkText },
          isDefault: true,
        }),
      });
      await loadCreative();
      onShowBanner('success', 'Brand kit saved and applied as default.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Brand kit save failed.');
    }
  };

  const handleSaveStyle = async () => {
    try {
      await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_style_reference',
          name: styleName,
          visualStylePrompt: stylePrompt,
          isDefault: true,
        }),
      });
      await loadCreative();
      onShowBanner('success', 'Style reference saved.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Style reference save failed.');
    }
  };

  const handleSaveVoice = async () => {
    try {
      await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_voice_preset',
          name: voicePresetName,
          voiceName,
          stylePrompt: voiceStylePrompt,
          isDefault: true,
        }),
      });
      await loadCreative();
      onShowBanner('success', 'Voice preset saved.');
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Voice preset save failed.');
    }
  };

  const handleContinuity = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      const data = await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({ action: 'run_continuity', projectId }),
      });
      setContinuity(data.continuity);
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Continuity check failed.');
    }
  };

  const handleBuildExportPackage = async (saveToPublishingJob: boolean) => {
    const projectId = requireProject();
    if (!projectId) return;
    try {
      const data = await apiRequest('/api/studio/export-presets', {
        method: 'POST',
        body: JSON.stringify({
          action: 'build_package',
          projectId,
          presetId: selectedPresetId,
          saveToPublishingJob,
        }),
      });
      setExportPackage(data.exportPackage);
      if (saveToPublishingJob) {
        await onRefreshWorkspace();
        onShowBanner('success', 'Export package saved to the publishing job.');
      }
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'Export package failed.');
    }
  };

  const inputClass =
    'w-full px-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded text-slate-100';
  const buttonClass =
    'px-3 py-2 text-xs font-semibold rounded border transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
  const primaryButton = `${buttonClass} bg-amber-500 text-slate-950 border-amber-500 hover:bg-amber-400`;
  const secondaryButton = `${buttonClass} bg-slate-800 text-slate-100 border-slate-700 hover:bg-slate-700`;

  return (
    <div className="space-y-5">
      <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-bold text-white">Production Operations Center</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {activeProjectTitle || 'Select a project'} · pipeline control, versions, preflight,
              reviews, creative presets, provider transparency, export packaging, and observability.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (activeTab === 'pipeline') void loadPipeline();
              else if (activeTab === 'versions') void loadVersions();
              else if (activeTab === 'preflight') void loadPreflight();
              else if (activeTab === 'reviews') void loadReviews();
              else if (activeTab === 'creative') void loadCreative();
              else if (activeTab === 'providers') void loadTransparency();
              else if (activeTab === 'export_presets') void loadPresets();
              else void loadObservability();
            }}
            className={secondaryButton}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-[11px] font-semibold rounded border transition-colors ${
                activeTab === tab.id
                  ? 'bg-amber-500 text-slate-950 border-amber-500'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {localError && (
          <div className="px-3 py-2 rounded border border-rose-800 bg-rose-950/50 text-xs text-rose-200">
            {localError}
          </div>
        )}
      </div>

      {activeTab === 'pipeline' && (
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
                    onClick={() => void handlePipelineAction('retry', pipeline.failedStage || undefined)}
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
                      onClick={() => void handlePipelineAction('resume')}
                    >
                      Resume pipeline
                    </button>
                  )}
                {pipeline.project.status !== 'completed' && pipeline.project.status !== 'cancelled' && (
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={() => void handlePipelineAction('cancel')}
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
                        onClick={() => void handlePipelineAction('retry', stage.stage)}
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
      )}

      {activeTab === 'versions' && (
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
              onChange={(e) => setVersionLabel(e.target.value)}
            />
            <button type="button" className={primaryButton} onClick={() => void handleCreateVersion()}>
              Create snapshot
            </button>
          </div>
          {versions.length >= 2 && (
            <div className="flex flex-col md:flex-row gap-2 items-stretch md:items-center">
              <select
                className={inputClass}
                value={baseVersionId ?? ''}
                onChange={(e) => setBaseVersionId(Number(e.target.value))}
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
                onChange={(e) => setTargetVersionId(Number(e.target.value))}
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    Target: v{v.versionNumber} — {v.label}
                  </option>
                ))}
              </select>
              <button type="button" className={secondaryButton} onClick={() => void handleCompareVersions()}>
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
                  onClick={() => void handleRestoreVersion(version.id)}
                >
                  {version.summary.restorable ? 'Restore' : 'Legacy snapshot'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'preflight' && (
        <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">Preflight Checks</h3>
              <p className="text-[11px] text-slate-400">
                Validates missing assets, audio levels, aspect ratio, duration, captions, and
                publishing requirements before rendering or export.
              </p>
            </div>
            <button type="button" className={primaryButton} onClick={() => void loadPreflight()}>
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
      )}

      {activeTab === 'reviews' && (
        <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-bold text-white">Review &amp; Approval Workflow</h3>
          <p className="text-[11px] text-slate-400">
            Submit scripts, scenes, and final cuts for review. Approve, request changes, add
            comments, and keep an audit trail.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
            <select
              className={inputClass}
              value={reviewTargetType}
              onChange={(e) => setReviewTargetType(e.target.value as 'script' | 'scene' | 'final_cut')}
            >
              <option value="final_cut">Final cut</option>
              <option value="scene">Scene</option>
              <option value="script">Script</option>
            </select>
            <input
              className={inputClass}
              type="number"
              min={1}
              disabled={reviewTargetType === 'final_cut'}
              placeholder="Scene or script ID"
              value={reviewTargetId}
              onChange={(e) => setReviewTargetId(e.target.value)}
            />
            <input
              className={inputClass}
              placeholder="Submission note (optional)"
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
            />
            <button type="button" className={primaryButton} onClick={() => void handleSubmitReview()}>
              Submit for review
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300">Review items</div>
              {(reviews?.reviewItems || []).length === 0 && (
                <p className="text-xs text-slate-400">No review items yet.</p>
              )}
              {(reviews?.reviewItems || []).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedReviewItemId(item.id)}
                  className={`w-full text-left p-3 rounded border bg-slate-950 ${
                    selectedReviewItemId === item.id ? 'border-amber-500' : 'border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      {item.targetType}
                      {item.targetId ? ` #${item.targetId}` : ''}
                    </span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusTone(item.status)}`}>
                      {item.status}
                    </span>
                  </div>
                  {item.decisionNote && (
                    <div className="text-[11px] text-slate-400 mt-1">{item.decisionNote}</div>
                  )}
                </button>
              ))}
              <div className="pt-2 space-y-2">
                <input
                  className={inputClass}
                  placeholder="Decision note (required for changes/reject)"
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={primaryButton} onClick={() => void handleDecision('approve')}>
                    Approve
                  </button>
                  <button type="button" className={secondaryButton} onClick={() => void handleDecision('request_changes')}>
                    Request changes
                  </button>
                  <button type="button" className={secondaryButton} onClick={() => void handleDecision('reject')}>
                    Reject
                  </button>
                </div>
              </div>
            </div>
            <div className="space-y-3">
              <div className="text-xs font-semibold text-slate-300">Comments</div>
              <div className="space-y-1 max-h-48 overflow-auto">
                {(reviews?.comments || []).length === 0 && (
                  <p className="text-xs text-slate-400">No comments yet.</p>
                )}
                {(reviews?.comments || []).map((comment) => (
                  <div key={comment.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[11px] text-slate-300">
                    {comment.body}
                    <div className="text-[10px] text-slate-500 mt-1">
                      {new Date(comment.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
              <textarea
                className={`${inputClass} h-20`}
                placeholder="Add a comment to the selected review item..."
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
              />
              <button type="button" className={secondaryButton} onClick={() => void handleComment()}>
                Add comment
              </button>
              <div className="text-xs font-semibold text-slate-300 pt-2">Audit trail</div>
              <div className="space-y-1 max-h-48 overflow-auto">
                {(reviews?.auditTrail || []).map((event) => (
                  <div key={event.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[10px] text-slate-400">
                    <span className="text-slate-200 font-semibold">{event.action}</span> ·{' '}
                    {event.targetType}
                    {event.targetId ? ` #${event.targetId}` : ''}
                    {event.fromStatus ? ` · ${event.fromStatus} -> ${event.toStatus}` : ''} ·{' '}
                    {new Date(event.createdAt).toLocaleString()}
                    {event.note && <div className="text-slate-300 mt-0.5">{event.note}</div>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'creative' && (
        <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-bold text-white">Creative Controls</h3>
          <p className="text-[11px] text-slate-400">
            Reusable brand kits, style references, voice presets, and cross-scene continuity checks.
          </p>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
              <div className="text-xs font-semibold text-white">Brand Kit</div>
              <input className={inputClass} placeholder="Kit name" value={brandKitName} onChange={(e) => setBrandKitName(e.target.value)} />
              <input className={inputClass} placeholder="Brand name" value={brandName} onChange={(e) => setBrandName(e.target.value)} />
              <input className={inputClass} placeholder="Watermark text" value={watermarkText} onChange={(e) => setWatermarkText(e.target.value)} />
              <button type="button" className={primaryButton} onClick={() => void handleSaveBrandKit()}>
                Save brand kit
              </button>
              <div className="space-y-1">
                {(creative?.brandKits || []).map((kit) => (
                  <div key={kit.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{kit.name}{kit.isDefault ? ' (default)' : ''}</span>
                    <button
                      type="button"
                      className="text-rose-300 underline"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/studio/creative-controls', {
                            method: 'POST',
                            body: JSON.stringify({ action: 'delete_brand_kit', id: kit.id }),
                          });
                          await loadCreative();
                        } catch (error) {
                          onShowBanner('error', error instanceof Error ? error.message : 'Delete failed.');
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
              <div className="text-xs font-semibold text-white">Style Reference</div>
              <input className={inputClass} placeholder="Style name" value={styleName} onChange={(e) => setStyleName(e.target.value)} />
              <textarea className={`${inputClass} h-20`} placeholder="Visual style prompt" value={stylePrompt} onChange={(e) => setStylePrompt(e.target.value)} />
              <button type="button" className={primaryButton} onClick={() => void handleSaveStyle()}>
                Save style reference
              </button>
              <div className="space-y-1">
                {(creative?.styleReferences || []).map((ref) => (
                  <div key={ref.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{ref.name}{ref.isDefault ? ' (default)' : ''}</span>
                    <button
                      type="button"
                      className="text-rose-300 underline"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/studio/creative-controls', {
                            method: 'POST',
                            body: JSON.stringify({ action: 'delete_style_reference', id: ref.id }),
                          });
                          await loadCreative();
                        } catch (error) {
                          onShowBanner('error', error instanceof Error ? error.message : 'Delete failed.');
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="p-3 rounded border border-slate-800 bg-slate-950 space-y-2">
              <div className="text-xs font-semibold text-white">Voice Preset</div>
              <input className={inputClass} placeholder="Preset name" value={voicePresetName} onChange={(e) => setVoicePresetName(e.target.value)} />
              <input className={inputClass} placeholder="Voice name" value={voiceName} onChange={(e) => setVoiceName(e.target.value)} />
              <textarea className={`${inputClass} h-20`} placeholder="Voice style prompt" value={voiceStylePrompt} onChange={(e) => setVoiceStylePrompt(e.target.value)} />
              <button type="button" className={primaryButton} onClick={() => void handleSaveVoice()}>
                Save voice preset
              </button>
              <div className="space-y-1">
                {(creative?.voicePresets || []).map((preset) => (
                  <div key={preset.id} className="text-[10px] text-slate-400 flex items-center justify-between">
                    <span>{preset.name} · {preset.voiceName}</span>
                    <button
                      type="button"
                      className="text-rose-300 underline"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/studio/creative-controls', {
                            method: 'POST',
                            body: JSON.stringify({ action: 'delete_voice_preset', id: preset.id }),
                          });
                          await loadCreative();
                        } catch (error) {
                          onShowBanner('error', error instanceof Error ? error.message : 'Delete failed.');
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <button type="button" className={secondaryButton} onClick={() => void handleContinuity()}>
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
      )}

      {activeTab === 'providers' && (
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
      )}

      {activeTab === 'export_presets' && (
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
              onChange={(e) => setSelectedPresetId(e.target.value)}
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name} · {preset.aspectRatio} · {preset.resolution}
                </option>
              ))}
            </select>
            <button type="button" className={secondaryButton} onClick={() => void handleBuildExportPackage(false)}>
              Build package
            </button>
            <button type="button" className={primaryButton} onClick={() => void handleBuildExportPackage(true)}>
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
      )}

      {activeTab === 'observability' && (
        <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">Observability &amp; Alerts</h3>
              <p className="text-[11px] text-slate-400">
                Structured logs, request/job IDs, latency and failure metrics, and alerts for
                repeated errors.
              </p>
            </div>
            <button type="button" className={secondaryButton} onClick={() => void loadObservability()}>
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
      )}
    </div>
  );
}
