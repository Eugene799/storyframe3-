'use client';

import { useCallback, useEffect, useState } from 'react';
import type {
  ContinuityReport,
  CreativeControlsData,
  ExportPackage,
  ExportPreset,
  ObservabilityOverview,
  OpsTab,
  PipelineState,
  PreflightReport,
  ProviderTransparency,
  ReviewItem,
  ReviewWorkflowData,
  VersionSummary,
} from './types.ts';

interface UseStudioOperationsParams {
  idToken: string;
  activeProjectId: number | null;
  activeTab: OpsTab;
  onRefreshWorkspace: () => Promise<void> | void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
}

export function useStudioOperations({
  idToken,
  activeProjectId,
  activeTab,
  onRefreshWorkspace,
  onShowBanner,
}: UseStudioOperationsParams) {
  const [loading, setLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const [pipeline, setPipeline] = useState<PipelineState | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionLabel, setVersionLabel] = useState('');
  const [baseVersionId, setBaseVersionId] = useState<number | null>(null);
  const [targetVersionId, setTargetVersionId] = useState<number | null>(null);
  const [comparison, setComparison] = useState<Record<string, unknown> | null>(null);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [reviews, setReviews] = useState<ReviewWorkflowData | null>(null);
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

  const apiRequest = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(path, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
          ...(init?.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      return data;
    },
    [idToken]
  );

  const requireProject = useCallback((): number | null => {
    if (!activeProjectId) {
      setLocalError('Select a production project in the left sidebar first.');
      return null;
    }
    return activeProjectId;
  }, [activeProjectId]);

  const runLoader = useCallback(async (task: () => Promise<void>, fallback: string) => {
    setLoading(true);
    setLocalError(null);
    try {
      await task();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : fallback);
    } finally {
      setLoading(false);
    }
  }, []);

  const runAction = useCallback(
    async (task: () => Promise<void>, fallback: string) => {
      try {
        await task();
      } catch (error) {
        onShowBanner('error', error instanceof Error ? error.message : fallback);
      }
    },
    [onShowBanner]
  );

  const loadPipeline = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setPipeline(null);
      return;
    }
    await runLoader(async () => {
      const data = await apiRequest(`/api/projects/pipeline?projectId=${activeProjectId}`);
      setPipeline(data.pipeline);
    }, 'Failed to load pipeline.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  const loadVersions = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setVersions([]);
      return;
    }
    await runLoader(async () => {
      const data = await apiRequest(`/api/projects/versions?projectId=${activeProjectId}`);
      const rows: VersionSummary[] = data.versions || [];
      setVersions(rows);
      const rowIds = new Set(rows.map((row) => row.id));
      setBaseVersionId((prev) =>
        prev && rowIds.has(prev) ? prev : rows[rows.length - 1]?.id ?? null
      );
      setTargetVersionId((prev) => (prev && rowIds.has(prev) ? prev : rows[0]?.id ?? null));
    }, 'Failed to load versions.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  const loadPreflight = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setPreflight(null);
      return;
    }
    await runLoader(async () => {
      const data = await apiRequest(`/api/projects/preflight?projectId=${activeProjectId}`);
      setPreflight(data.preflight);
    }, 'Failed to run preflight.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  const loadReviews = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setReviews(null);
      return;
    }
    await runLoader(async () => {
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
    }, 'Failed to load reviews.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  const loadCreative = useCallback(async () => {
    if (!idToken) return;
    await runLoader(async () => {
      const data = await apiRequest('/api/studio/creative-controls');
      setCreative(data);
      if (data.defaults?.brandKit) {
        const kit = data.defaults.brandKit as Record<string, unknown>;
        if (typeof kit.brandName === 'string') setBrandName(kit.brandName);
        if (typeof kit.watermarkText === 'string') setWatermarkText(kit.watermarkText);
      }
    }, 'Failed to load creative controls.');
  }, [apiRequest, idToken, runLoader]);

  const loadTransparency = useCallback(async () => {
    if (!idToken || !activeProjectId) {
      setTransparency(null);
      return;
    }
    await runLoader(async () => {
      const data = await apiRequest(
        `/api/projects/provider-transparency?projectId=${activeProjectId}`
      );
      setTransparency(data.transparency);
    }, 'Failed to load provider transparency.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  const loadPresets = useCallback(async () => {
    if (!idToken) return;
    await runLoader(async () => {
      const data = await apiRequest('/api/studio/export-presets');
      setPresets(data.presets || []);
      setSelectedPresetId((prev) => prev || data.presets?.[0]?.id || 'youtube_landscape');
    }, 'Failed to load export presets.');
  }, [apiRequest, idToken, runLoader]);

  const loadObservability = useCallback(async () => {
    if (!idToken) return;
    await runLoader(async () => {
      const query = activeProjectId ? `?projectId=${activeProjectId}` : '';
      const data = await apiRequest(`/api/observability${query}`);
      setObservability(data.observability);
    }, 'Failed to load observability.');
  }, [apiRequest, idToken, activeProjectId, runLoader]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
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
    });
    return () => {
      cancelled = true;
    };
  }, [activeProjectId]);

  useEffect(() => {
    if (!idToken) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      if (activeTab === 'pipeline') void loadPipeline();
      else if (activeTab === 'versions') void loadVersions();
      else if (activeTab === 'preflight') void loadPreflight();
      else if (activeTab === 'reviews') void loadReviews();
      else if (activeTab === 'creative') void loadCreative();
      else if (activeTab === 'providers') void loadTransparency();
      else if (activeTab === 'export_presets') void loadPresets();
      else if (activeTab === 'observability') void loadObservability();
    });
    return () => {
      cancelled = true;
    };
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
    await runAction(async () => {
      await apiRequest('/api/projects/pipeline', {
        method: 'POST',
        body: JSON.stringify({ projectId, action, ...(stage ? { stage } : {}) }),
      });
      await Promise.all([loadPipeline(), Promise.resolve(onRefreshWorkspace())]);
      onShowBanner('success', `Pipeline ${action} requested${stage ? ` for stage ${stage}` : ''}.`);
    }, `Pipeline ${action} failed.`);
  };

  const handleCreateVersion = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    await runAction(async () => {
      await apiRequest('/api/projects/versions', {
        method: 'POST',
        body: JSON.stringify({ projectId, action: 'create', label: versionLabel || undefined }),
      });
      setVersionLabel('');
      await loadVersions();
      onShowBanner('success', 'Snapshot saved.');
    }, 'Snapshot failed.');
  };

  const handleRestoreVersion = async (versionId: number) => {
    const projectId = requireProject();
    if (!projectId) return;
    await runAction(async () => {
      const data = await apiRequest('/api/projects/versions', {
        method: 'POST',
        body: JSON.stringify({ projectId, action: 'restore', versionId }),
      });
      await Promise.all([loadVersions(), Promise.resolve(onRefreshWorkspace())]);
      onShowBanner(
        'success',
        `Restored v${data.versionNumber}. Safety snapshot #${data.safetySnapshotId} was saved.`
      );
    }, 'Restore failed.');
  };

  const handleCompareVersions = async () => {
    const projectId = requireProject();
    if (!projectId || !baseVersionId || !targetVersionId) {
      onShowBanner('error', 'Choose a base version and a target version.');
      return;
    }
    await runAction(async () => {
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
    }, 'Compare failed.');
  };

  const handleSubmitReview = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    await runAction(async () => {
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
    }, 'Submit failed.');
  };

  const handleDecision = async (action: 'approve' | 'request_changes' | 'reject') => {
    const projectId = requireProject();
    if (!projectId || !selectedReviewItemId) {
      onShowBanner('error', 'Select a review item first.');
      return;
    }
    await runAction(async () => {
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
    }, 'Decision failed.');
  };

  const handleComment = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    if (!commentBody.trim()) {
      onShowBanner('error', 'Write a comment first.');
      return;
    }
    await runAction(async () => {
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
    }, 'Comment failed.');
  };

  const handleSaveBrandKit = async () => {
    await runAction(async () => {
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
    }, 'Brand kit save failed.');
  };

  const handleSaveStyle = async () => {
    await runAction(async () => {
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
    }, 'Style reference save failed.');
  };

  const handleSaveVoice = async () => {
    await runAction(async () => {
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
    }, 'Voice preset save failed.');
  };

  const handleContinuity = async () => {
    const projectId = requireProject();
    if (!projectId) return;
    await runAction(async () => {
      const data = await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({ action: 'run_continuity', projectId }),
      });
      setContinuity(data.continuity);
    }, 'Continuity check failed.');
  };

  const handleBuildExportPackage = async (saveToPublishingJob: boolean) => {
    const projectId = requireProject();
    if (!projectId) return;
    await runAction(async () => {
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
    }, 'Export package failed.');
  };

  const handleDeleteCreativeItem = async (
    action: 'delete_brand_kit' | 'delete_style_reference' | 'delete_voice_preset',
    id: number
  ) => {
    await runAction(async () => {
      await apiRequest('/api/studio/creative-controls', {
        method: 'POST',
        body: JSON.stringify({ action, id }),
      });
      await loadCreative();
    }, 'Delete failed.');
  };

  return {
    loading,
    localError,
    pipeline,
    versions,
    versionLabel,
    setVersionLabel,
    baseVersionId,
    setBaseVersionId,
    targetVersionId,
    setTargetVersionId,
    comparison,
    preflight,
    reviews,
    reviewTargetType,
    setReviewTargetType,
    reviewTargetId,
    setReviewTargetId,
    reviewNote,
    setReviewNote,
    selectedReviewItemId,
    setSelectedReviewItemId,
    commentBody,
    setCommentBody,
    decisionNote,
    setDecisionNote,
    creative,
    continuity,
    brandKitName,
    setBrandKitName,
    brandName,
    setBrandName,
    watermarkText,
    setWatermarkText,
    styleName,
    setStyleName,
    stylePrompt,
    setStylePrompt,
    voicePresetName,
    setVoicePresetName,
    voiceName,
    setVoiceName,
    voiceStylePrompt,
    setVoiceStylePrompt,
    transparency,
    presets,
    selectedPresetId,
    setSelectedPresetId,
    exportPackage,
    observability,
    loadPipeline,
    loadVersions,
    loadPreflight,
    loadReviews,
    loadCreative,
    loadTransparency,
    loadPresets,
    loadObservability,
    handlePipelineAction,
    handleCreateVersion,
    handleRestoreVersion,
    handleCompareVersions,
    handleSubmitReview,
    handleDecision,
    handleComment,
    handleSaveBrandKit,
    handleSaveStyle,
    handleSaveVoice,
    handleContinuity,
    handleBuildExportPackage,
    handleDeleteCreativeItem,
  };
}
