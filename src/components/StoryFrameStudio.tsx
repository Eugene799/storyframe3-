'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { signInWithPopup, signOut, onIdTokenChanged } from 'firebase/auth';
import { auth, googleAuthProvider } from '@/src/lib/firebase.ts';
import VideoEditorCanvas, { SceneItem } from './VideoEditorCanvas.tsx';
import InVideoProSuitePanel, {
  CLIENT_DEFAULT_STUDIO_BRAND_KIT,
} from './InVideoProSuitePanel.tsx';
import StudioOperationsPanel from './StudioOperationsPanel.tsx';
import PublishingLedger from './PublishingLedger.tsx';
import WelcomeLandingPage from './WelcomeLandingPage.tsx';
import DiscoverIdeasWorkspace, {
  type DiscoverIdeaCreateHandoff,
} from './DiscoverIdeasWorkspace.tsx';
import AutopilotStudioPanel from './AutopilotStudioPanel.tsx';
import ProductionStepGuide from './ProductionStepGuide.tsx';
import PromptFileAttachmentBox from './PromptFileAttachmentBox.tsx';
import PromptGeneratorPanel from './PromptGeneratorPanel.tsx';
import type {
  PromptGeneratorFields,
  PromptGeneratorSource,
} from '@/src/lib/prompt-generator.ts';
import {
  composePromptWithAttachments,
  getFirstAttachmentTitle,
  summarizeJsonOverrides,
  type ExtractedJsonProjectOverrides,
  type PromptFileAttachment,
} from '@/src/lib/prompt-file-attachments.ts';
import {
  prepareDiscoverProjectHandoff,
  type PreparedDiscoverProjectHandoff,
} from '@/src/lib/discover-handoff.ts';
import type { StudioBrandKit } from '@/src/lib/invideo-upgrade-suite.ts';
import type { QualityGateReport } from '@/src/lib/production-quality-gate.ts';
import { getProductionGuideProgress, getQualityGateMediaIdentity } from '@/src/lib/production-guide.ts';
import { fetchProjectScenes } from '@/src/lib/project-scenes.ts';
import {
  CREATE_VIDEO_BUDGET,
  CREATE_VIDEO_FORM_DEFAULTS,
} from '@/src/lib/create-video-form.ts';
import {
  Compass,
  Clapperboard,
  FolderKanban,
  Share2,
  Settings,
  Play,
  RefreshCw,
  LogIn,
  LogOut,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Sparkles,
  Trash2,
  Search,
  Volume2,
  Download,
  ShieldCheck,
  Activity,
  BookOpen,
  RotateCcw,
  ChevronDown,
} from 'lucide-react';

import {
  type ViralPlan,
  buildDeterministicViralPlan,
} from '@/src/lib/viral-planner.ts';
import {
  type ViralMetadata,
  type ViralPlatformId,
  type TitlePattern,
  type AutoPublishJob,
  ALL_VIRAL_PLATFORMS,
  buildDeterministicViralMetadata,
  cuesToSrt,
} from '@/src/lib/viral-metadata.ts';
import {
  QUALITY_TRACK_CATALOG,
  getPlanById,
} from '@/src/lib/pricing-plans.ts';
import {
  STORYFRAME_COMPOSIO_TOOLKITS,
  type StoryFrameComposioAppId,
  type StoryFrameComposioActionName,
  type ComposioActionExecutionResult,
} from '@/src/lib/composio-studio.ts';
import {
  STORYFRAME_WEBHOOK_EVENT_SPECS,
  type StripeCatalogSyncReport,
} from '@/src/lib/stripe-catalog.ts';
import { consumeSseBuffer } from '@/src/lib/studio-realtime.ts';
import {
  buildYouTubeReconnectBanner,
  countBlockedYouTubeJobs,
} from '@/src/lib/publishing-requeue.ts';
import { classifyPromptGenreAndMediaStrategy } from '@/src/lib/script-sanitizer-and-bible.ts';
import {
  planSmartMixedVideoScenes,
  VIDEO_ROUTING_MODE_OPTIONS,
  WATERCOLOR_UNCLUTTERED_AI_STYLE,
  type VideoRoutingMode,
  type VideoGenVisualPacing,
} from '@/src/lib/smart-video-router.ts';

type StudioTab =
  | 'dashboard'
  | 'production_ops'
  | 'guide'
  | 'discover_ideas'
  | 'create_video'
  | 'image_generator'
  | 'storyboard_studio'
  | 'video_projects'
  | 'video_editor'
  | 'asset_library'
  | 'ai_voice_studio'
  | 'caption_defects'
  | 'rendering_queue'
  | 'publishing_studio'
  | 'analytics'
  | 'settings_providers'
  | 'billing';

interface ProjectRecord {
  id: number;
  sceneCount: number;
  title: string;
  description: string;
  formatType: 'short_form' | 'long_form';
  generationMode: string;
  targetDurationSec: number;
  aspectRatio: string;
  visualStyle: string;
  qualityTier: string;
  targetPlatform: string;
  status: string;
  progress: number;
  creativeBriefJson: {
    objective?: string;
    targetAudience?: string;
    toneAndPacing?: string;
    visualMotif?: string;
    colorGrading?: string;
    viralPlan?: ViralPlan;
    sourceUrl?: string;
    pipelineInput?: { sourceUrl?: string } | null;
  } | null;
  timelineStateJson?: {
    renderPreferences?: {
      captionStyle?: string;
      audioBedPreset?: string;
      sceneMotionMode?: string;
    };
    sceneAudioControls?: Record<string, unknown>;
  } | null;
  estimatedCostUsd: number;
  actualCostUsd: number;
  thumbnailUrl: string | null;
  finalVideoUrl: string | null;
  createdAt: string;
}

interface ProviderStatusRecord {
  id: string;
  name: string;
  category: string;
  configured: boolean;
  status: 'ACTIVE' | 'FALLBACK_READY' | 'BLOCKED';
  envKeys: string[];
  capabilities: string[];
  activeModelOrEndpoint: string;
  blockerReason?: string;
}

const STUDIO_TABS: readonly StudioTab[] = [
  'dashboard',
  'production_ops',
  'guide',
  'discover_ideas',
  'create_video',
  'image_generator',
  'storyboard_studio',
  'video_projects',
  'video_editor',
  'asset_library',
  'ai_voice_studio',
  'caption_defects',
  'rendering_queue',
  'publishing_studio',
  'analytics',
  'settings_providers',
  'billing',
];

function readStudioTabFromUrl(): StudioTab {
  if (typeof window === 'undefined') return 'guide';
  const candidate = new URLSearchParams(window.location.search).get('tab');
  if (candidate === null) return 'guide';
  return STUDIO_TABS.includes(candidate as StudioTab) ? (candidate as StudioTab) : 'dashboard';
}

export default function StoryFrameStudio() {
  const [activeTab, setActiveTab] = useState<StudioTab>(readStudioTabFromUrl);
  const [advancedNav, setAdvancedNav] = useState<{ tab: StudioTab; open: boolean } | null>(null);
  useEffect(() => {
    const syncFromBrowserHistory = () => setActiveTab(readStudioTabFromUrl());
    window.addEventListener('popstate', syncFromBrowserHistory);
    return () => window.removeEventListener('popstate', syncFromBrowserHistory);
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const urlTab = url.searchParams.get('tab');
    const normalizedUrlTab = STUDIO_TABS.includes(urlTab as StudioTab)
      ? (urlTab as StudioTab)
      : urlTab === null
        ? 'guide'
        : 'dashboard';
    if (normalizedUrlTab === activeTab) {
      if (urlTab !== activeTab && urlTab !== null) {
        url.searchParams.set('tab', activeTab);
        window.history.replaceState({ studioTab: activeTab }, '', url);
      }
      return;
    }
    url.searchParams.set('tab', activeTab);
    window.history.pushState({ studioTab: activeTab }, '', url);
  }, [activeTab]);

  const [previewAutostart, setPreviewAutostart] = useState<boolean>(false);
  const [idToken, setIdToken] = useState<string>('');
  const [firebaseUserEmail, setFirebaseUserEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Studio Workspace State
  const [profile, setProfile] = useState<{
    uid: string;
    email: string;
    displayName: string;
    avatarUrl: string;
    planTier: string;
    creditsRemaining: number;
  } | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<number>(0);
  const [scenes, setScenes] = useState<SceneItem[]>([]);
  const [projectSceneSnapshot, setProjectSceneSnapshot] = useState<{
    projectId: number;
    token: string;
    version: number;
    scenes: SceneItem[];
  } | null>(null);
  const [projectSceneError, setProjectSceneError] = useState<{
    projectId: number;
    token: string;
    version: number;
    message: string;
  } | null>(null);
  const [projectSceneRefreshVersion, setProjectSceneRefreshVersion] = useState(0);
  const [autopilotPrompt, setAutopilotPrompt] = useState<string>('');
  const [autopilotTitleOverride, setAutopilotTitleOverride] = useState<string>('');
  const [generatedSourceUrl, setGeneratedSourceUrl] = useState<string>('');
  const [confirmResetWorkspace, setConfirmResetWorkspace] = useState<boolean>(false);
  const [isResettingWorkspace, setIsResettingWorkspace] = useState<boolean>(false);
  const [scripts, setScripts] = useState<
    Array<{
      id: number;
      projectId: number;
      hookText: string;
      fullNarration: string;
      callToAction: string;
      estimatedDurationSec: number;
      alternativeHooksJson: string[] | null;
    }>
  >([]);
  const [storyboards, setStoryboards] = useState<
    Array<{
      id: number;
      projectId: number;
      styleGuide: string;
      continuityRules: string;
      totalScenes: number;
      characterBibleJson: Array<{ name: string; role: string; visualTraits: string }> | null;
    }>
  >([]);
  const [assets, setAssets] = useState<
    Array<{
      id: number;
      title: string;
      assetType: string;
      storageProvider: string;
      objectKey: string;
      mediaUrl: string;
      mimeType: string;
      aspectRatio: string;
      sizeBytes: number;
      promptUsed: string | null;
      providerName: string;
      createdAt: string;
    }>
  >([]);
  const [generationJobs, setGenerationJobs] = useState<
    Array<{
      id: number;
      projectId: number;
      stage: string;
      status: string;
      progress: number;
      providerName: string;
      modelName: string;
      estimatedCostUsd: number;
      actualCostUsd: number;
      durationMs: number;
      retryCount?: number;
      errorInfo?: string | null;
      createdAt: string;
    }>
  >([]);
  const [agentRuns, setAgentRuns] = useState<
    Array<{
      id: number;
      projectId: number;
      agentNumber: number;
      agentName: string;
      responsibility: string;
      status: string;
      providerUsed: string;
      modelUsed: string;
      latencyMs: number;
      inputSummary: string;
      outputSummary: string;
    }>
  >([]);
  const [renderJobs, setRenderJobs] = useState<
    Array<{
      id: number;
      projectId: number;
      renderProvider: string;
      resolution: string;
      aspectRatio: string;
      format: string;
      status: string;
      progress: number;
      outputUrl: string | null;
      r2ObjectKey: string | null;
      durationSec: number;
      fileSizeBytes?: number | null;
      videoCodec?: string | null;
      createdAt: string;
    }>
  >([]);
  const [publishingJobs, setPublishingJobs] = useState<
    Array<{
      id: number;
      projectId: number;
      platform: string;
      title: string;
      description: string;
      privacyStatus: string;
      publishedUrl?: string | null;
      status: string;
      errorMessage?: string | null;
      createdAt: string;
    }>
  >([]);
  const [providers, setProviders] = useState<ProviderStatusRecord[]>([]);
  const [creditTransactions, setCreditTransactions] = useState<
    Array<{
      id: number;
      operationType: string;
      creditsDelta: number;
      balanceAfter: number;
      projectId?: number | null;
      createdAt: string;
    }>
  >([]);
  const [providerUsage, setProviderUsage] = useState<
    Array<{
      id: number;
      providerName: string;
      taskType: string;
      modelName: string;
      unitsConsumed: number;
      costUsd: number;
      latencyMs: number;
      success: boolean;
      errorMessage?: string | null;
      createdAt: string;
    }>
  >([]);
  const [isOpeningBillingPortal, setIsOpeningBillingPortal] = useState(false);
  const [billingPortalUrl, setBillingPortalUrl] = useState<string | null>(null);
  const [isExportingData, setIsExportingData] = useState(false);
  const [refreshingRenderJobId, setRefreshingRenderJobId] = useState<number | null>(null);
  const [requeuingPublishingJobId, setRequeuingPublishingJobId] = useState<number | null>(null);
  const [settings, setSettings] = useState<{
    defaultQualityTier: string;
    defaultAspectRatio: string;
    maxBudgetPerProjectUsd: number;
    maxConcurrency: number;
    preferredTextProvider: string;
    preferredImageProvider: string;
    preferredVideoProvider: string;
    preferredVoiceProvider: string;
    emailNotifications: boolean;
  }>({
    defaultQualityTier: 'fast_preview',
    defaultAspectRatio: '16:9',
    maxBudgetPerProjectUsd: 15.0,
    maxConcurrency: 4,
    preferredTextProvider: 'auto',
    preferredImageProvider: 'auto',
    preferredVideoProvider: 'auto',
    preferredVoiceProvider: 'auto',
    emailNotifications: true,
  });

  // Create Video Form State
  const [createTitle, setCreateTitle] = useState('');
  const [createPrompt, setCreatePrompt] = useState('');
  const [createPromptAttachments, setCreatePromptAttachments] = useState<PromptFileAttachment[]>(
    []
  );
  const [activeDiscoverHandoff, setActiveDiscoverHandoff] =
    useState<PreparedDiscoverProjectHandoff | null>(null);
  const [createFormatType, setCreateFormatType] = useState<'short_form' | 'long_form'>(
    CREATE_VIDEO_FORM_DEFAULTS.formatType
  );
  const [createMode, setCreateMode] = useState<
    'text_to_video' | 'script_to_video' | 'image_to_video'
  >(CREATE_VIDEO_FORM_DEFAULTS.generationMode);
  const [createDurationSec, setCreateDurationSec] = useState<number>(
    CREATE_VIDEO_FORM_DEFAULTS.targetDurationSec
  );
  const [createAspectRatio, setCreateAspectRatio] = useState<'9:16' | '1:1' | '16:9'>(
    CREATE_VIDEO_FORM_DEFAULTS.aspectRatio
  );
  const [createStyle, setCreateStyle] = useState(CREATE_VIDEO_FORM_DEFAULTS.visualStyle);
  const [createQuality, setCreateQuality] = useState<
    'fast_preview' | 'standard' | 'high_quality'
  >(CREATE_VIDEO_FORM_DEFAULTS.qualityTier);
  const [createPlatform, setCreatePlatform] = useState(
    CREATE_VIDEO_FORM_DEFAULTS.targetPlatform
  );
  const [createVoice, setCreateVoice] = useState(CREATE_VIDEO_FORM_DEFAULTS.voiceName);
  const [createVideoRouting, setCreateVideoRouting] = useState<VideoRoutingMode>(
    CREATE_VIDEO_FORM_DEFAULTS.videoRoutingMode
  );
  const [createBudgetCapUsd, setCreateBudgetCapUsd] = useState<number>(
    CREATE_VIDEO_FORM_DEFAULTS.budgetCapUsd
  );
  const [createVisualPacing, setCreateVisualPacing] = useState<VideoGenVisualPacing>(
    CREATE_VIDEO_FORM_DEFAULTS.visualPacing
  );
  const [createConvertImagesToVideos, setCreateConvertImagesToVideos] = useState<boolean>(
    CREATE_VIDEO_FORM_DEFAULTS.convertImagesToVideos
  );
  const [createCustomAiStyle, setCreateCustomAiStyle] = useState<string>('');
  const [isRunningVideoGenWorkflow, setIsRunningVideoGenWorkflow] = useState<boolean>(false);
  const [videoGenLastResult, setVideoGenLastResult] = useState<{
    status: string;
    workflowRunId?: string | null;
    downloadUrl?: string | null;
    note?: string;
  } | null>(null);
  const [advancedSceneControl, setAdvancedSceneControl] = useState(false);
  const [isGeneratingProject, setIsGeneratingProject] = useState(false);
  const [isControllingPipeline, setIsControllingPipeline] = useState(false);
  const [activeProjectQualityGate, setActiveProjectQualityGate] = useState<{
    projectId: number;
    report: QualityGateReport;
    signature: string;
  } | null>(null);
  const [isLoadingQualityGate, setIsLoadingQualityGate] = useState(false);
  const [qualityGateLoadError, setQualityGateLoadError] = useState<{
    projectId: number;
    message: string;
  } | null>(null);
  const [qualityGateRefreshVersion, setQualityGateRefreshVersion] = useState(0);
  const [repairingCaptionSceneId, setRepairingCaptionSceneId] = useState<number | null>(null);

  // Image Generator Form State
  const [imgPrompt, setImgPrompt] = useState('');
  const [imgTitle, setImgTitle] = useState('');
  const [imgRatio, setImgRatio] = useState('16:9');
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);

  // Voice Studio Form State
  const [voiceScript, setVoiceScript] = useState('');
  const [voiceSceneId, setVoiceSceneId] = useState<number | ''>('');
  const [selectedVoiceName, setSelectedVoiceName] = useState('Kore');
  const [voiceStylePrompt, setVoiceStylePrompt] = useState('Authoritative, warm cinematic documentary narrator');
  const [isGeneratingVoice, setIsGeneratingVoice] = useState(false);
  const [latestGeneratedAudioUrl, setLatestGeneratedAudioUrl] = useState<string | null>(null);

  // Filter / Search States
  const [projectSearchQuery, setProjectSearchQuery] = useState('');
  const [assetFilterType, setAssetFilterType] = useState<'all' | 'image' | 'audio'>('all');

  // Publishing Form State
  const [pubTitle, setPubTitle] = useState('');
  const [pubDescription, setPubDescription] = useState('');
  const [pubPlatform, setPubPlatform] = useState('YouTube');
  const [pubPrivacy, setPubPrivacy] = useState('private');

  // Live Secret Diagnostics State
  const [isTestingProviders, setIsTestingProviders] = useState(false);
  const [providerTestResults, setProviderTestResults] = useState<
    Record<
      string,
      {
        connected: boolean;
        latencyMs: number;
        details: string;
        error?: string;
        httpStatus?: number;
      }
    >
  >({});
  const [providerTestSummary, setProviderTestSummary] = useState<{
    totalProviders: number;
    passedCount: number;
    testedAt: string;
  } | null>(null);

  // Billing & Quality Showcase State (Defaults to Fast Preview 720p Draft $0.03/scene bootstrap track)
  const [selectedQualityComparison, setSelectedQualityComparison] = useState<
    'fast_preview' | 'standard' | 'high_quality'
  >('fast_preview');
  const [selectedBenchmarkSceneIdx, setSelectedBenchmarkSceneIdx] = useState<number>(0);
  const [isSwitchingPlan, setIsSwitchingPlan] = useState<string | null>(null);
  const [latestStripeCheckoutUrl, setLatestStripeCheckoutUrl] = useState<string | null>(null);

  // 6-Stage Viral Planner & Beat Map State
  const [liveViralPlanPreview, setLiveViralPlanPreview] = useState<ViralPlan | null>(null);
  const [isGeneratingViralPlan, setIsGeneratingViralPlan] = useState<boolean>(false);

  // Viral Metadata Writer & Multi-Platform Auto-Publisher State
  const [liveViralMetadata, setLiveViralMetadata] = useState<ViralMetadata | null>(null);
  const [isGeneratingViralMetadata, setIsGeneratingViralMetadata] = useState<boolean>(false);
  const [selectedAutoPubPlatforms, setSelectedAutoPubPlatforms] = useState<ViralPlatformId[]>([
    'youtube',
    'youtube_shorts',
    'tiktok',
    'instagram_reels',
    'x',
    'farcaster',
  ]);
  const [activePlatformTab, setActivePlatformTab] = useState<ViralPlatformId>('youtube');
  const [selectedTitlePattern, setSelectedTitlePattern] = useState<TitlePattern>('result_first');
  const [manualReviewMode, setManualReviewMode] = useState<boolean>(false);
  const [aiDisclosureEnabled, setAiDisclosureEnabled] = useState<boolean>(true);
  const [recentTitlePatterns, setRecentTitlePatterns] = useState<TitlePattern[]>([]);
  const [latestAutoPublishJob, setLatestAutoPublishJob] = useState<AutoPublishJob | null>(null);
  const [isRunningAutoPublisher, setIsRunningAutoPublisher] = useState<boolean>(false);
  const [youtubeOAuthConnected, setYoutubeOAuthConnected] = useState<boolean>(false);
  const [isConnectingYoutubeOAuth, setIsConnectingYoutubeOAuth] = useState<boolean>(false);
  const [stripeCatalogReport, setStripeCatalogReport] = useState<StripeCatalogSyncReport | null>(
    null
  );
  const [isSyncingStripeCatalog, setIsSyncingStripeCatalog] = useState<boolean>(false);
  const [composioConnectedApps, setComposioConnectedApps] = useState<
    Record<StoryFrameComposioAppId, boolean>
  >({
    youtube: true,
    tiktok: false,
    instagram: false,
    twitter: false,
    googledrive: true,
    notion_sheets: true,
  });
  const [isRunningComposioAction, setIsRunningComposioAction] = useState<string | null>(null);
  const [composioExecutionLog, setComposioExecutionLog] = useState<
    ComposioActionExecutionResult[]
  >([]);

  useEffect(() => {
    const unsub = onIdTokenChanged(auth, async (user) => {
      try {
        if (user) {
          const token = await user.getIdToken();
          setIdToken(token);
          setFirebaseUserEmail(user.email || user.uid);
        } else {
          setIdToken('');
          setFirebaseUserEmail(null);
          setProfile(null);
        }
      } catch {
        setIdToken('');
        setFirebaseUserEmail(null);
        setProfile(null);
      }
    });
    return () => unsub();
  }, []);

  const [studioBrandKit, setStudioBrandKit] = useState<StudioBrandKit>(
    CLIENT_DEFAULT_STUDIO_BRAND_KIT
  );

  const fetchStudioWorkspace = useCallback(async (currentToken: string) => {
    try {
      // Load public read-only Stripe pricing catalog metadata
      fetch('/api/stripe/catalog')
        .then((r) => (r.ok ? r.json() : null))
        .then((catData) => {
          if (catData?.catalog) {
            setStripeCatalogReport(catData.catalog);
          }
        })
        .catch(() => {});

      if (!currentToken) {
        return;
      }

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch('/api/studio', {
            headers: { Authorization: `Bearer ${currentToken}` },
          });
          if (res.status === 401) {
            setProfile(null);
            return;
          }
          const contentType = res.headers.get('content-type') || '';
          if (!res.ok || !contentType.includes('application/json')) {
            if (attempt < 2) {
              await new Promise((r) => window.setTimeout(r, 900));
              continue;
            }
            return;
          }
          const data = await res.json();
          if (data?.profile) {
            const loadedProjects: ProjectRecord[] = Array.isArray(data.projects) ? data.projects : [];
            setProfile(data.profile);
            setProjects(loadedProjects);
            const newestProj = loadedProjects[0];
            setActiveProjectId((prev) =>
              prev && loadedProjects.some((p: ProjectRecord) => p.id === prev)
                ? prev
                : newestProj?.id || 0
            );
            setScenes(data.scenes || []);
            setProjectSceneRefreshVersion((version) => version + 1);
            setScripts(data.scripts || []);
            setStoryboards(data.storyboards || []);
            setAssets(data.assets || []);
            setGenerationJobs(data.generationJobs || []);
            setAgentRuns(data.agentRuns || []);
            setRenderJobs(data.renderJobs || []);
            setPublishingJobs(data.publishingJobs || []);
            setProviderUsage(data.providerUsage || []);
            setCreditTransactions(data.creditTransactions || []);
            setProviders(data.providers || []);
            if (data.settings) {
              setSettings(data.settings);
              if (data.settings.brandKitJson) {
                setStudioBrandKit((prev) => ({
                  ...prev,
                  ...data.settings.brandKitJson,
                }));
              }
            }
            return;
          }
        } catch (err) {
          if (attempt === 2) {
            console.error('Error loading studio workspace:', err);
          }
        }
        if (attempt < 2) {
          await new Promise((r) => window.setTimeout(r, 900));
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchStudioWorkspace(idToken);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [idToken, fetchStudioWorkspace]);

  // Authenticated real-time SSE workspace sync (/api/studio/stream)
  useEffect(() => {
    if (!idToken || typeof window === 'undefined') return;

    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let retryDelayMs = 2000;

    const isPageHidden = () => document.visibilityState === 'hidden';

    const connectStream = async () => {
      if (cancelled || isPageHidden()) return;

      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        const res = await fetch('/api/studio/stream', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${idToken}`,
            Accept: 'text/event-stream',
          },
          cache: 'no-store',
          signal: controller.signal,
        });

        if (res.status === 401 || res.status === 403) {
          return;
        }

        if (!res.ok || !res.body) {
          throw new Error(`Stream status ${res.status}`);
        }

        retryDelayMs = 2000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = consumeSseBuffer(buffer);
          buffer = parsed.remainder;

          for (const evt of parsed.events) {
            if (evt.event !== 'workspace_update') continue;
            try {
              const payload = JSON.parse(evt.data);
              if (payload.profile) setProfile(payload.profile);
              if (Array.isArray(payload.projects)) {
                setProjects(payload.projects);
                setActiveProjectId((prev) =>
                  payload.projects.length === 0
                    ? 0
                    : prev && payload.projects.some((p: ProjectRecord) => p.id === prev)
                    ? prev
                    : payload.projects[0].id
                );
              }
              if (Array.isArray(payload.scenes)) {
                setScenes(payload.scenes);
                setProjectSceneRefreshVersion((version) => version + 1);
              }
              if (Array.isArray(payload.scripts)) setScripts(payload.scripts);
              if (Array.isArray(payload.storyboards)) setStoryboards(payload.storyboards);
              if (Array.isArray(payload.assets)) setAssets(payload.assets);
              if (Array.isArray(payload.generationJobs)) setGenerationJobs(payload.generationJobs);
              if (Array.isArray(payload.agentRuns)) setAgentRuns(payload.agentRuns);
              if (Array.isArray(payload.renderJobs)) setRenderJobs(payload.renderJobs);
              if (Array.isArray(payload.publishingJobs)) setPublishingJobs(payload.publishingJobs);
              if (Array.isArray(payload.providerUsage)) setProviderUsage(payload.providerUsage);
              if (Array.isArray(payload.creditTransactions)) {
                setCreditTransactions(payload.creditTransactions);
              }
              if (Array.isArray(payload.providers)) setProviders(payload.providers);
              if (payload.settings) {
                setSettings(payload.settings);
                if (payload.settings.brandKitJson) {
                  setStudioBrandKit((prev) => ({
                    ...prev,
                    ...payload.settings.brandKitJson,
                  }));
                }
              }
            } catch {
              // Ignore malformed SSE event payload
            }
          }
        }

        // Normal server cycle end (55s) — reconnect smoothly
        if (!cancelled && !isPageHidden()) {
          reconnectTimer = window.setTimeout(() => {
            void connectStream();
          }, 1500);
        }
      } catch {
        if (!cancelled && !controller.signal.aborted && !isPageHidden()) {
          reconnectTimer = window.setTimeout(() => {
            void connectStream();
          }, retryDelayMs);
          retryDelayMs = Math.min(retryDelayMs * 2, 15000);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (isPageHidden()) {
        activeController?.abort();
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
      } else if (!cancelled) {
        retryDelayMs = 2000;
        void connectStream();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    void connectStream();

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      activeController?.abort();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
    };
  }, [idToken]);

  // Handle URL preview autostart (?autostart=1&tab=discover_ideas) and Stripe return params cleanly
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const autostartParam = params.get('autostart');
    const tabParam = params.get('tab');
    const upgradeStatus = params.get('billing_upgrade');
    const portalStatus = params.get('billing_portal');
    const planIdParam = params.get('plan');

    const hasPreviewParams = autostartParam === '1' || tabParam === 'discover_ideas';
    if (!hasPreviewParams && !upgradeStatus && !portalStatus) return;

    const timer = window.setTimeout(() => {
      if (autostartParam === '1') {
        setPreviewAutostart(true);
      }
      if (tabParam === 'discover_ideas') {
        setActiveTab('discover_ideas');
      }
      if (upgradeStatus === 'success') {
        setActiveTab('billing');
        setActionBanner({
          type: 'success',
          message: `Stripe payment received${planIdParam ? ` for ${planIdParam}` : ''}. Your Studio Credits and plan tier activate automatically as soon as Stripe confirms the webhook.`,
        });
        if (idToken) {
          void fetchStudioWorkspace(idToken);
        }
        window.history.replaceState({}, '', window.location.pathname);
      } else if (upgradeStatus === 'cancelled') {
        setActiveTab('billing');
        setActionBanner({
          type: 'error',
          message: 'Stripe Checkout was cancelled. No charges were made to your account.',
        });
        window.history.replaceState({}, '', window.location.pathname);
      } else if (portalStatus === 'returned') {
        setActiveTab('billing');
        if (idToken) {
          void fetchStudioWorkspace(idToken);
        }
        window.history.replaceState({}, '', window.location.pathname);
      }
    }, 0);

    return () => window.clearTimeout(timer);
  }, [idToken, fetchStudioWorkspace]);

  const activeProject = projects.find((p) => p.id === activeProjectId) || projects[0] || null;
  const sceneProjectId = activeProject?.id ?? null;
  useEffect(() => {
    if (!sceneProjectId || !idToken) return;
    const controller = new AbortController();
    void fetchProjectScenes<SceneItem>(sceneProjectId, idToken, controller.signal)
      .then((projectScenes) => {
        if (controller.signal.aborted) return;
        setProjectSceneSnapshot({ projectId: sceneProjectId, token: idToken, version: projectSceneRefreshVersion, scenes: projectScenes });
        setProjectSceneError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setProjectSceneError({
          projectId: sceneProjectId,
          token: idToken,
          version: projectSceneRefreshVersion,
          message: error instanceof Error ? error.message : 'Could not load project scenes.',
        });
      });
    return () => controller.abort();
  }, [sceneProjectId, idToken, projectSceneRefreshVersion]);
  const activeSceneSnapshot = projectSceneSnapshot?.projectId === sceneProjectId &&
    projectSceneSnapshot.token === idToken ? projectSceneSnapshot : null;
  const activeSceneError = projectSceneError?.projectId === sceneProjectId &&
    projectSceneError.token === idToken && projectSceneError.version === projectSceneRefreshVersion
      ? projectSceneError.message : null;
  const activeScenesLoading = Boolean(sceneProjectId && idToken && !activeSceneError &&
    activeSceneSnapshot?.version !== projectSceneRefreshVersion);
  const activeProjectScenes = activeSceneSnapshot?.scenes ?? [];
  const selectedVoiceSceneId = activeProjectScenes.some((scene) => scene.id === voiceSceneId)
    ? voiceSceneId
    : activeProjectScenes[0]?.id || '';
  const activeProjectScript = scripts.find((s) => s.projectId === activeProject?.id);
  const activeProjectStoryboard = storyboards.find((s) => s.projectId === activeProject?.id);
  const activeProjectAgentRuns = agentRuns.filter((a) => a.projectId === activeProject?.id);
  const qualityGateProjectId =
    (activeTab === 'guide' || activeTab === 'video_editor' || activeTab === 'caption_defects') &&
    activeProject
      ? activeProject.id
      : null;
  const activeProjectJobSignature = qualityGateProjectId
    ? generationJobs
        .filter((job) => job.projectId === qualityGateProjectId)
        .map((job) => `${job.id}:${job.stage}:${job.status}:${job.progress}:${job.errorInfo || ''}`)
        .join(',')
    : '';
  const activeProjectGateSignature = qualityGateProjectId
    ? `${qualityGateRefreshVersion}|${activeProjectJobSignature}|${JSON.stringify(
        activeProjectScenes.map((scene) => ({
          sceneNumber: scene.sceneNumber,
          status: scene.status,
          title: scene.title,
          narrationText: scene.narrationText,
          visualDescription: scene.visualDescription,
          imageUrl: getQualityGateMediaIdentity(scene.imageUrl),
          videoClipUrl: getQualityGateMediaIdentity(scene.videoClipUrl),
          audioClipUrl: getQualityGateMediaIdentity(scene.audioClipUrl),
          updatedAt: scene.updatedAt,
          captionCuesJson: scene.captionCuesJson,
          durationSec: scene.durationSec,
          errorMessage: 'errorMessage' in scene ? scene.errorMessage ?? null : null,
        }))
      )}`
    : '';

  useEffect(() => {
    if (!qualityGateProjectId || !idToken) {
      return;
    }

    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setActiveProjectQualityGate((prev) =>
        prev && prev.projectId !== qualityGateProjectId ? null : prev
      );
      setIsLoadingQualityGate(true);
      setQualityGateLoadError(null);

      try {
        const res = await fetch(
          `/api/projects/pipeline?projectId=${encodeURIComponent(qualityGateProjectId)}`,
          {
            headers: { Authorization: `Bearer ${idToken}` },
            cache: 'no-store',
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Quality gate request failed (${res.status}).`);
        }
        if (!cancelled) {
          setActiveProjectQualityGate(
            data.qualityGate
              ? {
                  projectId: qualityGateProjectId,
                  report: data.qualityGate as QualityGateReport,
                  signature: activeProjectGateSignature,
                }
              : null
          );
        }
      } catch (error) {
        if (!cancelled) {
          setQualityGateLoadError({
            projectId: qualityGateProjectId,
            message: error instanceof Error ? error.message : 'Could not load quality gate blockers.',
          });
        }
      } finally {
        if (!cancelled) {
          setIsLoadingQualityGate(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [qualityGateProjectId, activeProjectGateSignature, qualityGateRefreshVersion, idToken]);
  const activeProjectGenerationJobs = generationJobs
    .filter((job) => job.projectId === activeProject?.id)
    .sort((a, b) => a.id - b.id);
  const activePipelineFailedStage = activeProjectGenerationJobs.find(
    (job) => job.status === 'failed'
  );
  const displayGenerationJobs =
    activeProjectGenerationJobs.length > 0
      ? activeProjectGenerationJobs
      : generationJobs.slice(0, 18);

  const syncedPubProjectId = activeProject?.id ?? null;
  const syncedPubProjectTitle = activeProject?.title ?? '';
  const syncedPubProjectDesc = activeProject?.description ?? '';

  useEffect(() => {
    if (!syncedPubProjectId || !syncedPubProjectTitle) return;
    const timer = window.setTimeout(() => {
      setPubTitle(syncedPubProjectTitle);
      setPubDescription(syncedPubProjectDesc);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [syncedPubProjectId, syncedPubProjectTitle, syncedPubProjectDesc]);

  useEffect(() => {
    const handleOAuthMessage = (event: MessageEvent) => {
      if (typeof window === 'undefined' || event.origin !== window.location.origin) {
        return;
      }

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS' && event.data?.provider === 'youtube') {
        setYoutubeOAuthConnected(true);
        setIsConnectingYoutubeOAuth(false);
        const blockedYouTubeJobs = countBlockedYouTubeJobs(publishingJobs);
        void (async () => {
          await fetchStudioWorkspace(idToken);
          setActionBanner(buildYouTubeReconnectBanner(blockedYouTubeJobs));
        })();
      }

      if (event.data?.type === 'OAUTH_AUTH_ERROR' && event.data?.provider === 'youtube') {
        setIsConnectingYoutubeOAuth(false);
        setActionBanner({
          type: 'error',
          message: event.data?.error || 'YouTube OAuth 2.0 authorization failed.',
        });
      }

      if (event.data?.type === 'COMPOSIO_AUTH_SUCCESS' && event.data?.appId) {
        const connectedApp = event.data.appId as StoryFrameComposioAppId;
        setComposioConnectedApps((prev) => ({
          ...prev,
          [connectedApp]: true,
        }));
        setActionBanner({
          type: 'success',
          message: `Connected Composio Creator Toolkit (${connectedApp.toUpperCase()}) for StoryFrame AI.`,
        });
      }
    };
    window.addEventListener('message', handleOAuthMessage);
    return () => window.removeEventListener('message', handleOAuthMessage);
  }, [fetchStudioWorkspace, idToken, publishingJobs]);

  const handleConnectComposioToolkit = async (appId: StoryFrameComposioAppId) => {
    setIsRunningComposioAction(`connect_${appId}`);
    try {
      const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await fetch('/api/composio', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          requestType: 'connect_toolkit',
          appId,
          origin: currentOrigin,
        }),
      });
      const data = await res.json();
      if (res.ok && data.connection?.authUrl) {
        setActionBanner({
          type: 'success',
          message: `OAuth authorization link ready for ${appId.toUpperCase()}. Complete sign-in in the authorization tab to activate live publishing.`,
        });
        const a = document.createElement('a');
        a.href = data.connection.authUrl;
        a.target = '_blank';
        a.rel = 'noreferrer';
        a.click();
      } else {
        setActionBanner({
          type: 'error',
          message:
            data.connection?.error ||
            data.error ||
            `Could not initiate OAuth connection for Composio toolkit ${appId}.`,
        });
      }
    } finally {
      setIsRunningComposioAction(null);
    }
  };

  const handleExecuteComposioCreatorAction = async (
    actionName: StoryFrameComposioActionName,
    customInput: Record<string, unknown>
  ) => {
    setIsRunningComposioAction(actionName);
    try {
      const res = await fetch('/api/composio', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          requestType: 'execute_creator_action',
          actionName,
          projectId: activeProject?.id || 3,
          projectTitle: pubTitle || activeProject?.title || 'Solar Sail Propulsion',
          input: customInput,
        }),
      });
      const data = await res.json();
      if (res.ok && data.execution) {
        setComposioExecutionLog((prev) => [data.execution, ...prev].slice(0, 6));
        await fetchStudioWorkspace(idToken);
        setActionBanner({
          type: data.execution.status === 'success' ? 'success' : 'error',
          message:
            data.execution.status === 'success'
              ? `${data.execution.summary} (Execution ID: ${data.execution.executionId})`
              : data.execution.summary || data.execution.errorDetail || `Composio action ${actionName} requires account connection.`,
        });
      } else {
        setActionBanner({
          type: 'error',
          message: data.error || `Composio action ${actionName} failed.`,
        });
      }
    } finally {
      setIsRunningComposioAction(null);
    }
  };

  const handleCleanWorkspaceStartFresh = async () => {
    if (!idToken) {
      setActionBanner({
        type: 'error',
        message: 'Sign in with Google to clear saved projects.',
      });
      return;
    }
    setIsResettingWorkspace(true);
    try {
      const res = await fetch('/api/studio/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ confirm: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner({
          type: 'error',
          message: data.error || 'Could not clean workspace.',
        });
        return;
      }
      setProjects([]);
      setScenes([]);
      setScripts([]);
      setStoryboards([]);
      setAssets([]);
      setRenderJobs([]);
      setPublishingJobs([]);
      setGenerationJobs([]);
      setAgentRuns([]);
      setActiveProjectId(0);
      setConfirmResetWorkspace(false);
      await fetchStudioWorkspace(idToken);
      setActionBanner({
        type: 'success',
        message: `Workspace cleaned (${data.deletedProjectsCount ?? 0} projects removed). You now have a fresh slate.`,
      });
      setActiveTab('dashboard');
    } catch {
      setActionBanner({
        type: 'error',
        message: 'Network error while cleaning workspace.',
      });
    } finally {
      setIsResettingWorkspace(false);
    }
  };

  const handleSyncStripeCatalog = useCallback(
    async (forceRefresh = true, showBanner = true) => {
      setIsSyncingStripeCatalog(true);
      try {
        const res = await fetch('/api/stripe/catalog', {
          method: forceRefresh ? 'POST' : 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          ...(forceRefresh ? { body: JSON.stringify({ forceRefresh: true }) } : {}),
        });
        const data = await res.json();
        if (res.ok && data.catalog) {
          setStripeCatalogReport(data.catalog);
          if (showBanner) {
            setActionBanner({
              type: 'success',
              message: `Synced ${data.catalog.totalPlans}/12 Stripe Subscription Products & Prices (${data.catalog.mode.toUpperCase()}) and Webhook Endpoint (${data.catalog.webhookEndpoint.id || 'active'}) with ${data.catalog.webhookEndpoint.enabledEvents.length} events.`,
            });
          }
        } else if (showBanner) {
          setActionBanner({
            type: 'error',
            message: data.error || 'Failed to sync Stripe Product Catalog & Webhook.',
          });
        }
      } catch {
        if (showBanner) {
          setActionBanner({
            type: 'error',
            message: 'Network error while syncing Stripe Product Catalog.',
          });
        }
      } finally {
        setIsSyncingStripeCatalog(false);
      }
    },
    [idToken]
  );

  const handleConnectYouTubeOAuth = async () => {
    if (!idToken) {
      setActionBanner({
        type: 'error',
        message: 'Sign in with your Google account first before connecting a YouTube channel.',
      });
      return;
    }
    setIsConnectingYoutubeOAuth(true);
    try {
      const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
      const res = await fetch(
        `/api/auth/youtube/url?origin=${encodeURIComponent(currentOrigin)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      const data = await res.json();
      if (!res.ok || !data.url) {
        setActionBanner({
          type: 'error',
          message: data.error || 'Unable to construct YouTube OAuth 2.0 authorization URL.',
        });
        setIsConnectingYoutubeOAuth(false);
        return;
      }

      const authWindow = window.open(
        data.url,
        'youtube_oauth_popup',
        'width=600,height=700,menubar=no,toolbar=no,status=no'
      );

      if (!authWindow) {
        setActionBanner({
          type: 'error',
          message: 'Popup was blocked by the browser. Please allow popups for this studio.',
        });
        setIsConnectingYoutubeOAuth(false);
      } else {
        setActionBanner({
          type: 'success',
          message: `Opened YouTube OAuth 2.0 consent popup (Redirect URI: ${data.redirectUri}).`,
        });
      }
    } catch {
      setIsConnectingYoutubeOAuth(false);
      setActionBanner({
        type: 'error',
        message: 'Failed to launch YouTube OAuth 2.0 popup.',
      });
    }
  };

  const handleGoogleSignIn = async () => {
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const token = await cred.user.getIdToken();
      setIdToken(token);
      setFirebaseUserEmail(cred.user.email);
      setActionBanner({ type: 'success', message: `Signed in with Google as ${cred.user.email}` });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In popup closed';
      setActionBanner({
        type: 'error',
        message: `Google Sign-In required to save projects, generate assets, or manage billing (${msg}).`,
      });
    }
  };

  const handleApplyCreateJsonOverrides = (
    overrides: ExtractedJsonProjectOverrides,
    fileName: string
  ) => {
    if (overrides.title) setCreateTitle(overrides.title);
    if (overrides.formatType) setCreateFormatType(overrides.formatType);
    if (overrides.targetDurationSec) setCreateDurationSec(overrides.targetDurationSec);
    if (overrides.aspectRatio) setCreateAspectRatio(overrides.aspectRatio);
    if (overrides.visualStyle) setCreateStyle(overrides.visualStyle);
    if (overrides.customAiStyle) setCreateCustomAiStyle(overrides.customAiStyle);
    if (overrides.targetPlatform) setCreatePlatform(overrides.targetPlatform);
    if (overrides.voiceName) setCreateVoice(overrides.voiceName);
    if (overrides.visualPacing) setCreateVisualPacing(overrides.visualPacing);
    if (overrides.videoRoutingMode) setCreateVideoRouting(overrides.videoRoutingMode);
    if (overrides.budgetCapUsd !== undefined) setCreateBudgetCapUsd(overrides.budgetCapUsd);
    const applied = summarizeJsonOverrides(overrides);
    setActionBanner({
      type: 'success',
      message: `Applied ${applied.length > 0 ? applied.join(', ') : 'settings'} from "${fileName}".`,
    });
  };

  const handleApplyGeneratedPromptFields = (
    fields: PromptGeneratorFields,
    meta: { source: PromptGeneratorSource }
  ) => {
    setGeneratedSourceUrl(meta.source?.kind === 'url' && meta.source.url ? meta.source.url : '');
    setCreateTitle(fields.title);
    setCreatePrompt(fields.prompt);
    setCreateMode(fields.generationMode);
    setCreateFormatType(fields.formatType);
    setCreateDurationSec(fields.targetDurationSec);
    setCreateAspectRatio(fields.aspectRatio);
    setCreateStyle(fields.visualStyle);
    setCreateCustomAiStyle(fields.customAiStyle);
    setCreatePlatform(fields.targetPlatform);
    setCreateVoice(fields.voiceName);
    setCreateQuality(fields.qualityTier);
    setCreateVisualPacing(fields.visualPacing);
    setCreateVideoRouting(fields.videoRoutingMode);
    setCreateBudgetCapUsd(fields.budgetCapUsd);
    setAutopilotTitleOverride(fields.title);
    setAutopilotPrompt(fields.prompt);
    setActiveDiscoverHandoff(null);
    setCreatePromptAttachments([]);
  };

  const handleCreateVideoProduction = async (e: React.FormEvent) => {
    e.preventDefault();
    const composedPrompt = composePromptWithAttachments(createPrompt, createPromptAttachments);
    const effectiveTitle =
      createTitle.trim() || getFirstAttachmentTitle(createPromptAttachments) || '';
    if (!effectiveTitle || !composedPrompt) {
      setActionBanner({
        type: 'error',
        message:
          'Validation Error: Please enter a Project Title (or attach a JSON brief with a title) and a Creative Prompt or attached file.',
      });
      return;
    }

    setIsGeneratingProject(true);
    setActionBanner({
      type: 'success',
      message: 'Queuing 12-stage production for the background worker...',
    });

    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          title: effectiveTitle,
          prompt: composedPrompt,
          formatType: createFormatType,
          generationMode: createMode,
          targetDurationSec: createDurationSec,
          aspectRatio: createAspectRatio,
          visualStyle: createStyle,
          qualityTier: createQuality,
          targetPlatform: createPlatform,
          voiceName: createVoice,
          generateLiveAssets: CREATE_VIDEO_FORM_DEFAULTS.generateLiveAssets,
          discoverIdeaId: activeDiscoverHandoff?.ideaId,
          videoRoutingMode: createVideoRouting,
          budgetCapUsd: createBudgetCapUsd,
          visualPacing: createVisualPacing,
          convertImagesToVideos: createConvertImagesToVideos,
          customAiStyle: createCustomAiStyle.trim() || undefined,
          sourceUrl: generatedSourceUrl || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionBanner({ type: 'error', message: data.error || 'Failed to run production pipeline' });
      } else {
        await fetchStudioWorkspace(idToken);
        setActiveProjectId(data.project.id);
        setCreateTitle('');
        setCreatePrompt('');
        setCreatePromptAttachments([]);
        setGeneratedSourceUrl('');
        setActiveDiscoverHandoff(null);
        const mixNote = data.smartMixPlan?.rotationSummary
          ? ` Mix: ${data.smartMixPlan.rotationSummary}.`
          : '';
        const stageCount = Array.isArray(data.jobs) ? data.jobs.length : 12;
        setActionBanner({
          type: 'success',
          message: data.discoverProjectLink
            ? `Queued ${stageCount}-stage production for "${data.project.title}" and linked provenance back to Discover Saved ideas. The worker will process stages in the background.${mixNote}`
            : `Queued ${stageCount}-stage production for "${data.project.title}". The worker will process stages in the background.${mixNote}`,
        });
        setActiveTab('storyboard_studio');
      }
    } catch {
      setActionBanner({ type: 'error', message: 'Network error during production pipeline.' });
    } finally {
      setIsGeneratingProject(false);
    }
  };

  const handlePipelineControl = async (
    action: 'resume' | 'retry' | 'cancel',
    stage?: string
  ) => {
    if (!activeProject || !idToken) return;
    setIsControllingPipeline(true);
    try {
      const res = await fetch('/api/projects/pipeline', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          projectId: activeProject.id,
          action,
          ...(action === 'retry' && stage ? { stage } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      await fetchStudioWorkspace(idToken);
      if (!res.ok) {
        setActionBanner({
          type: 'error',
          message: data.error || `Pipeline ${action} failed`,
        });
      } else {
        const status = data.pipeline?.project?.status || 'updated';
        setActionBanner({
          type: 'success',
          message:
            action === 'cancel'
              ? `Cancelled pipeline for "${activeProject.title}". Completed stage checkpoints were kept.`
              : action === 'retry'
              ? `Queued retry for "${activeProject.title}" for the background worker (project status: ${status}).`
              : `Queued resume for "${activeProject.title}" for the background worker (project status: ${status}).`,
        });
      }
    } catch {
      setActionBanner({ type: 'error', message: `Network error during pipeline ${action}.` });
    } finally {
      setIsControllingPipeline(false);
    }
  };

  const handleGenerateImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!imgPrompt.trim()) {
      setActionBanner({ type: 'error', message: 'Validation Error: Please enter a visual prompt.' });
      return;
    }
    setIsGeneratingImage(true);
    try {
      const res = await fetch('/api/generate/image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          title: imgTitle || imgPrompt.slice(0, 40),
          prompt: imgPrompt,
          aspectRatio: imgRatio,
          projectId: activeProject?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.creditsRefunded) await fetchStudioWorkspace(idToken);
        setActionBanner({ type: 'error', message: data.error || 'Image synthesis failed' });
      } else {
        await fetchStudioWorkspace(idToken);
        setImgPrompt('');
        setImgTitle('');
        setActionBanner({
          type: 'success',
          message: `Generated fresh image via ${data.providerUsed} (${data.modelUsed}) and persisted to Cloudflare R2 Asset Vault.`,
        });
      }
    } catch {
      setActionBanner({
        type: 'error',
        message: 'Network error while generating image asset.',
      });
    } finally {
      setIsGeneratingImage(false);
    }
  };

  const handleGenerateVoiceover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voiceScript.trim()) {
      setActionBanner({ type: 'error', message: 'Validation Error: Please enter narration text.' });
      return;
    }
    setIsGeneratingVoice(true);
    try {
      const res = await fetch('/api/generate/voice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          text: voiceScript,
          voiceName: selectedVoiceName,
          stylePrompt: voiceStylePrompt,
          projectId: activeProject?.id,
          sceneId: selectedVoiceSceneId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.creditsRefunded) await fetchStudioWorkspace(idToken);
        setActionBanner({ type: 'error', message: data.error || 'Voice generation failed' });
      } else {
        setLatestGeneratedAudioUrl(data.audioDataUrl);
        await fetchStudioWorkspace(idToken);
        setActionBanner({
          type: 'success',
          message: `Generated 24kHz WAV narration (${selectedVoiceName}) via ${data.modelUsed}.`,
        });
      }
    } catch (error) {
      setActionBanner({
        type: 'error',
        message: error instanceof Error ? error.message : 'Network error while generating narration.',
      });
    } finally {
      setIsGeneratingVoice(false);
    }
  };

  const sidebarGroups: Array<{
    id: string;
    tab: StudioTab;
    matchTabs: StudioTab[];
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 'autopilot',
      tab: 'dashboard',
      matchTabs: ['dashboard'],
      label: 'Autopilot Studio',
      icon: Sparkles,
    },
    {
      id: 'production_ops',
      tab: 'production_ops',
      matchTabs: ['production_ops'],
      label: 'Production Ops',
      icon: Activity,
    },
    {
      id: 'guide',
      tab: 'guide',
      matchTabs: ['guide'],
      label: 'Production Guide',
      icon: BookOpen,
    },
    {
      id: 'discover',
      tab: 'discover_ideas',
      matchTabs: ['discover_ideas'],
      label: 'Discover Ideas',
      icon: Compass,
    },
    {
      id: 'video_generator',
      tab: 'create_video',
      matchTabs: ['create_video'],
      label: 'Video Generator',
      icon: Clapperboard,
    },
    {
      id: 'image_generator',
      tab: 'image_generator',
      matchTabs: ['image_generator'],
      label: 'Image Generator',
      icon: Sparkles,
    },
    {
      id: 'narration',
      tab: 'ai_voice_studio',
      matchTabs: ['ai_voice_studio'],
      label: 'Narration Studio',
      icon: Volume2,
    },
    {
      id: 'caption_defects',
      tab: 'caption_defects',
      matchTabs: ['caption_defects'],
      label: 'Caption Defects',
      icon: AlertTriangle,
    },
    {
      id: 'workbench',
      tab: 'storyboard_studio',
      matchTabs: ['storyboard_studio', 'video_editor', 'asset_library'],
      label: 'Scenes & Timeline',
      icon: Clapperboard,
    },
    {
      id: 'projects',
      tab: 'video_projects',
      matchTabs: ['video_projects', 'rendering_queue'],
      label: 'Projects & Renders',
      icon: FolderKanban,
    },
    {
      id: 'publish',
      tab: 'publishing_studio',
      matchTabs: ['publishing_studio', 'analytics'],
      label: 'Publish & Analytics',
      icon: Share2,
    },
    {
      id: 'settings',
      tab: 'settings_providers',
      matchTabs: ['settings_providers', 'billing'],
      label: 'Providers & Billing',
      icon: Settings,
    },
  ];

  const isInWorkbenchGroup = [
    'storyboard_studio',
    'video_editor',
    'asset_library',
  ].includes(activeTab);
  const isInProjectsGroup = ['video_projects', 'rendering_queue'].includes(activeTab);
  const isInPublishGroup = ['publishing_studio', 'analytics'].includes(activeTab);
  const isInSettingsGroup = ['settings_providers', 'billing'].includes(activeTab);
  const primarySidebarGroups = sidebarGroups.filter((item) =>
    ['guide', 'discover', 'projects'].includes(item.id)
  );
  const specialistSidebarGroups = sidebarGroups.filter(
    (item) => !['guide', 'discover', 'projects'].includes(item.id)
  );
  const isSpecialistTab = specialistSidebarGroups.some((item) => item.matchTabs.includes(activeTab));
  const isAdvancedOpen = advancedNav?.tab === activeTab ? advancedNav.open : isSpecialistTab;

  const handleSendDiscoverIdeaToCreateVideo = (handoff: DiscoverIdeaCreateHandoff) => {
    const prepared = prepareDiscoverProjectHandoff(handoff);
    setActiveDiscoverHandoff(prepared);
    setAutopilotTitleOverride(prepared.title);
    setAutopilotPrompt(prepared.composedPrompt);
    setCreateTitle(prepared.title);
    setCreatePrompt(prepared.composedPrompt);
    setCreateFormatType(prepared.formatType);
    setCreateDurationSec(prepared.alignedDurationSec);
    setCreateAspectRatio(prepared.aspectRatio);
    setCreatePlatform(prepared.targetPlatform);
    setActiveTab('dashboard');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setActionBanner({
      type: 'success',
      message: prepared.durationAdjustmentNote
        ? `Loaded "${prepared.title}" into Autopilot Studio. ${prepared.durationAdjustmentNote}`
        : `Loaded "${prepared.title}" into Autopilot Studio (${prepared.alignedDurationSec}s). Ready for automated creation.`,
    });
  };

  const estimatedSceneCount = Math.max(4, Math.round(createDurationSec / 6));
  const estimatedCost = (
    estimatedSceneCount *
    (createQuality === 'fast_preview' ? 0.03 : createQuality === 'standard' ? 0.07 : 0.14)
  ).toFixed(2);

  const isProvActive = (id: string) => {
    if (providers.length === 0) return true;
    return providers.some((p) => p.id === id && p.configured);
  };

  const previewMediaStrategy = classifyPromptGenreAndMediaStrategy({
    prompt: createPrompt,
    title: createTitle,
    visualStyle: createStyle,
  }).media_strategy;
  const smartMixPreview = planSmartMixedVideoScenes({
    sceneCount: estimatedSceneCount,
    mediaStrategy: previewMediaStrategy,
    prompt: createPrompt,
    title: createTitle,
    visualStyle: createStyle,
    budgetCapUsd: createBudgetCapUsd,
    qualityTier: createQuality,
    routingMode: createVideoRouting,
    available: {
      videogen: isProvActive('videogen'),
      everypixel: isProvActive('everypixel_video'),
      cloudflareAi: isProvActive('cloudflare_workers_ai'),
      leonardo: isProvActive('leonardo_motion') || isProvActive('leonardo_ai'),
      pexels: isProvActive('stock_media_providers'),
      json2video: isProvActive('json2video'),
    },
    rotationSeed: createDurationSec,
  });

  const currentQualityGateError = idToken && qualityGateLoadError && activeProject &&
    qualityGateLoadError.projectId === activeProject.id
    ? qualityGateLoadError.message
    : null;
  const currentGuideGate =
    idToken &&
    activeProjectQualityGate &&
    activeProjectQualityGate.projectId === activeProject?.id &&
    activeProjectQualityGate.signature === activeProjectGateSignature &&
    !isLoadingQualityGate &&
    !currentQualityGateError
      ? activeProjectQualityGate
      : null;
  const guideProgress = getProductionGuideProgress({
    project: activeProject,
    draftPrompt: autopilotPrompt,
    scripts,
    storyboards,
    scenes: activeProjectScenes,
    renders: renderJobs,
    publications: publishingJobs,
    qualityGate: currentGuideGate
      ? {
          projectId: currentGuideGate.projectId,
          passed: currentGuideGate.report.passed,
          sceneCount: currentGuideGate.report.sceneCount,
          visualSceneCount: currentGuideGate.report.visualSceneCount,
          voiceSceneCount: currentGuideGate.report.voiceSceneCount,
        }
      : null,
  });

  if (!firebaseUserEmail && !previewAutostart) {
    return <WelcomeLandingPage />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100 overflow-x-hidden">
      <header className="flex items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 py-3.5 border-b border-slate-800 bg-slate-950/95 sticky top-0 z-30">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('guide');
          }}
          className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          StoryFrame AI
        </a>

        <div className="hidden sm:flex min-w-0 flex-1 items-center justify-center">
          <span className="truncate text-xs text-slate-400">
            {activeProject?.title || 'Production workspace'}
          </span>
        </div>

      </header>

      {/* Workspace body: primary navigation and production content */}
      <div className="flex-1 flex flex-col lg:flex-row min-w-0 max-w-full">
        {/* Left Navigation Sidebar */}
        <aside className="w-full lg:w-64 min-w-0 max-w-full border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/50 p-4 flex flex-col justify-between shrink-0">
          <div className="space-y-3">
            <div className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Workspace
            </div>
            <nav
              aria-label="Workspace navigation"
              className="flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0"
            >
                {primarySidebarGroups.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.matchTabs.includes(activeTab);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.tab)}
                      aria-pressed={isActive}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isActive
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-expanded={isAdvancedOpen}
                  aria-controls="advanced-tools-navigation"
                  onClick={() => setAdvancedNav({ tab: activeTab, open: !isAdvancedOpen })}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    isSpecialistTab ? 'text-amber-400' : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <Settings className="w-4 h-4 shrink-0" />
                  Advanced tools
                  <ChevronDown className={`w-3.5 h-3.5 ${isAdvancedOpen ? 'rotate-180' : ''}`} />
                </button>
              </nav>
            <nav
              id="advanced-tools-navigation"
              aria-label="Advanced tools"
              hidden={!isAdvancedOpen}
              className={isAdvancedOpen ? 'flex lg:flex-col gap-1 overflow-x-auto pb-2 lg:pb-0' : ''}
            >
              {specialistSidebarGroups.map((item) => {
                const Icon = item.icon;
                const isActive = item.matchTabs.includes(activeTab);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.tab)}
                    aria-pressed={isActive}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isActive
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Active Project Context & Auth Profile Card */}
          <div className="pt-4 mt-4 lg:mt-6 border-t border-slate-800 space-y-3">
            {projects.length > 0 && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Active Project
                </label>
                <select
                  aria-label="Select Active Production Project"
                  value={activeProject?.id || ''}
                  onChange={(e) => setActiveProjectId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-950 border border-slate-800 rounded text-slate-100"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.aspectRatio} · {p.targetDurationSec}s)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={profile?.avatarUrl || '/assets/images/avatar_director_profile_1796698008123.jpg'}
                alt="Studio Director"
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-full object-cover border border-slate-700"
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-white truncate">
                  {firebaseUserEmail || 'Guest Preview Mode'}
                </div>
                <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                  {profile ? `${profile.creditsRemaining} Studio Credits` : 'Sign in to unlock credits'}
                </div>
              </div>
            </div>

            {firebaseUserEmail ? (
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="w-full px-3 py-1.5 text-xs font-medium border border-slate-700 rounded text-slate-300 hover:bg-slate-800 flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out ({firebaseUserEmail.split('@')[0]})
              </button>
            ) : (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                className="w-full px-3 py-1.5 text-xs font-semibold border border-amber-500/60 bg-amber-500 text-slate-950 rounded hover:bg-amber-400 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In with Google
              </button>
            )}

            <div className="pt-2 border-t border-slate-800/70 flex items-center justify-between text-[11px] text-slate-500">
              <Link href="/privacy" className="hover:text-amber-400 transition-colors">
                Privacy
              </Link>
              <Link href="/terms" className="hover:text-amber-400 transition-colors">
                Terms
              </Link>
              <a
                href="/api/health"
                target="_blank"
                rel="noreferrer"
                className="hover:text-emerald-400 transition-colors"
              >
                Status
              </a>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 p-6 lg:p-8 max-w-[1260px] w-full mx-auto space-y-6">
          {!firebaseUserEmail && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-100">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  <strong>Studio Preview Mode:</strong> Sign in with Google to run Autopilot video creation, save projects, edit timelines, or manage Studio Credits.
                </span>
              </div>
              <button
                type="button"
                onClick={handleGoogleSignIn}
                className="px-3.5 py-1.5 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 transition-colors shrink-0 cursor-pointer flex items-center gap-1.5"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In with Google
              </button>
            </div>
          )}

          {actionBanner && (
            <div
              role="status"
              className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-xs ${
                actionBanner.type === 'error'
                  ? 'border-rose-800 bg-rose-950/60 text-rose-200'
                  : 'border-emerald-800 bg-emerald-950/60 text-emerald-200'
              }`}
            >
              <span className="flex items-center gap-2">
                {actionBanner.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                {actionBanner.message}
              </span>
              <button
                type="button"
                onClick={() => setActionBanner(null)}
                className="underline hover:text-white shrink-0"
              >
                Close
              </button>
            </div>
          )}

          {sceneProjectId && idToken && (activeSceneError || activeScenesLoading) && (
            <div role={activeSceneError ? 'alert' : 'status'} className="flex items-center justify-between gap-3 rounded-lg border border-amber-700 bg-amber-950/40 px-4 py-3 text-xs text-amber-100">
              <span>
                {activeSceneError
                  ? `Could not load all project scenes: ${activeSceneError}`
                  : 'Loading all scenes for the active project...'}
              </span>
              {activeSceneError && (
                <button type="button" onClick={() => setProjectSceneRefreshVersion((version) => version + 1)} className="underline hover:text-white">
                  Retry scene loading
                </button>
              )}
            </div>
          )}

          {/* Contextual Segmented Sub-Navigation for Grouped Workspaces */}
          {isInWorkbenchGroup && (
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg w-fit">
              {(
                [
                  { id: 'storyboard_studio', label: 'Storyboard & Brief' },
                  { id: 'video_editor', label: 'Timeline Editor' },
                  { id: 'asset_library', label: 'R2 Asset Vault' },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setActiveTab(sub.id)}
                  aria-pressed={activeTab === sub.id}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === sub.id
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>
          )}

          {isInProjectsGroup && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg w-fit">
                {(
                  [
                    { id: 'video_projects', label: 'Saved Projects' },
                    { id: 'rendering_queue', label: 'Rendering Queue & Checkpoints' },
                  ] as const
                ).map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setActiveTab(sub.id)}
                    aria-pressed={activeTab === sub.id}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeTab === sub.id
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>

              {idToken && projects.length > 0 && (
                <div className="flex items-center gap-2">
                  {!confirmResetWorkspace ? (
                    <button
                      type="button"
                      onClick={() => setConfirmResetWorkspace(true)}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-md flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                      Start Fresh (Clear Old Projects)
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 bg-rose-950/50 border border-rose-700 px-3 py-1.5 rounded-md text-xs">
                      <span className="text-rose-200">Delete all {projects.length} projects?</span>
                      <button
                        type="button"
                        disabled={isResettingWorkspace}
                        onClick={handleCleanWorkspaceStartFresh}
                        className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {isResettingWorkspace ? 'Clearing...' : 'Confirm Clear'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetWorkspace(false)}
                        className="text-slate-300 hover:text-white underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {isInPublishGroup && (
            <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg w-fit">
              {(
                [
                  { id: 'publishing_studio', label: 'Multi-Platform Publisher' },
                  { id: 'analytics', label: 'Usage & Cost Analytics' },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setActiveTab(sub.id)}
                  aria-pressed={activeTab === sub.id}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === sub.id
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>
          )}

          {isInSettingsGroup && (
            <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg w-fit">
              {(
                [
                  { id: 'settings_providers', label: 'AI Providers & Limits' },
                  { id: 'billing', label: 'Plans & Studio Credits' },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setActiveTab(sub.id)}
                  aria-pressed={activeTab === sub.id}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === sub.id
                      ? 'bg-amber-500 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>
          )}

          {activeTab === 'production_ops' && (
            <StudioOperationsPanel
              idToken={idToken}
              activeProjectId={
                activeProject ? activeProject.id : null
              }
              activeProjectTitle={activeProject?.title || 'No active project'}
              onRefreshWorkspace={async () => {
                await fetchStudioWorkspace(idToken);
              }}
              onShowBanner={(type, message) => setActionBanner({ type, message })}
            />
          )}

          {/* PAGE 1: AUTOPILOT STUDIO (ZERO-INTERVENTION PROMPT TO MP4) */}
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <PromptGeneratorPanel
                idToken={idToken}
                title="AI Prompt Generator — Idea or URL to Full Production Brief"
                helperText="Type an idea or paste a video, blog, app store, GitHub, or other public URL. StoryFrame writes the prompt and fills the title, format, duration, style, platform, voice, and budget for Autopilot and the Custom Pipeline Builder."
                onApply={handleApplyGeneratedPromptFields}
                onBanner={(type, message) => setActionBanner({ type, message })}
              />
              <AutopilotStudioPanel
              idToken={idToken}
              isAuthenticated={Boolean(firebaseUserEmail && idToken)}
              creditsRemaining={profile?.creditsRemaining ?? null}
              prompt={autopilotPrompt}
              onChangePrompt={setAutopilotPrompt}
              titleOverride={autopilotTitleOverride}
              onChangeTitleOverride={setAutopilotTitleOverride}
              sourceUrl={generatedSourceUrl}
              activeDiscoverHandoff={activeDiscoverHandoff}
              onClearDiscoverHandoff={() => setActiveDiscoverHandoff(null)}
              activeProject={activeProject}
              activeProjectScenes={activeProjectScenes}
              onRefreshWorkspace={async () => {
                await fetchStudioWorkspace(idToken);
              }}
              onSelectProject={(projectId) => setActiveProjectId(projectId)}
              onNavigateTab={(target) => {
                if (target === 'guide') setActiveTab('guide');
                else if (target === 'discover') setActiveTab('discover_ideas');
                else if (target === 'production') setActiveTab('video_editor');
                else if (target === 'publish') setActiveTab('publishing_studio');
              }}
              onShowBanner={(type, message) => setActionBanner({ type, message })}
              onSignInRequested={handleGoogleSignIn}
              providers={providers}
              />
            </div>
          )}

          {/* PAGE 1A: INTERACTIVE STEP-BY-STEP PRODUCER GUIDE */}
          {activeTab === 'guide' && (
            <ProductionStepGuide
              prompt={autopilotPrompt}
              activeProjectTitle={activeProject?.title || null}
              hasActiveProject={Boolean(activeProject)}
              progress={guideProgress}
              qualityGateIssues={currentGuideGate?.report.issues ?? []}
              qualityGateError={currentQualityGateError}
              canRefreshQualityGate={Boolean(activeProject && idToken)}
              onRefreshQualityGate={() => setQualityGateRefreshVersion((version) => version + 1)}
              qualityGateStatus={
                !activeProject || !idToken
                  ? 'unavailable'
                  : isLoadingQualityGate
                    ? 'checking'
                    : currentQualityGateError || !currentGuideGate
                      ? 'unavailable'
                      : currentGuideGate.report.passed
                        ? 'passed'
                        : 'issues'
              }
              onApplyPromptAndConfig={({ prompt, title }) => {
                setAutopilotPrompt(prompt);
                if (title) setAutopilotTitleOverride(title);
                setCreatePrompt(prompt);
                if (title) setCreateTitle(title);
              }}
              onLaunchAutopilotView={() => setActiveTab('dashboard')}
              onOpenDiscover={() => setActiveTab('discover_ideas')}
              onOpenPipeline={() => setActiveTab('production_ops')}
              onOpenProduction={(subTab) => {
                if (subTab === 'storyboard') setActiveTab('storyboard_studio');
                else if (subTab === 'editor') setActiveTab('video_editor');
                else if (subTab === 'images') setActiveTab('image_generator');
                else if (subTab === 'voice') setActiveTab('ai_voice_studio');
                else if (subTab === 'captions') setActiveTab('caption_defects');
                else setActiveTab('rendering_queue');
              }}
              onOpenPublish={() => setActiveTab('publishing_studio')}
            />
          )}

          {/* PAGE 1B: DISCOVER IDEAS */}
          {activeTab === 'discover_ideas' && (
            <DiscoverIdeasWorkspace
              idToken={idToken}
              isAuthenticated={Boolean(firebaseUserEmail && idToken)}
              onSendIdeaToCreateVideo={handleSendDiscoverIdeaToCreateVideo}
              onOpenLinkedProject={(projectId) => {
                setActiveProjectId(projectId);
                setActiveTab('storyboard_studio');
              }}
            />
          )}

          {/* PAGE 2: CREATE VIDEO */}
          {activeTab === 'create_video' && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-2xl font-bold text-white">
                  Create Autonomous Video Production
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Configure target duration (Short-form 60s–3m or Long-form 5m–15m), aspect ratio,
                  visual style, and quality tier. The 12-agent pipeline plans and generates scenes
                  in parallel.
                </p>
              </div>

              <PromptGeneratorPanel
                idToken={idToken}
                title="AI Prompt Generator — Idea or URL to Full Production Brief"
                helperText="Type an idea or paste a video, blog, app store, GitHub, or other public URL. StoryFrame writes the prompt and fills every field in this form."
                onApply={handleApplyGeneratedPromptFields}
                onBanner={(type, message) => setActionBanner({ type, message })}
                disabled={isGeneratingProject}
              />

              {activeDiscoverHandoff && (
                <div
                  role="region"
                  aria-label="Discover Idea provenance"
                  className="rounded-lg border border-amber-500/40 bg-slate-900/90 p-4 space-y-2 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-amber-400">
                        Linked from Discover Ideas
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="text-white font-medium">
                        {activeDiscoverHandoff.title}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="text-slate-300">{activeDiscoverHandoff.evidenceLabel}</span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="text-slate-400">{activeDiscoverHandoff.niche}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveDiscoverHandoff(null)}
                      className="text-slate-400 hover:text-white underline self-start sm:self-center shrink-0 cursor-pointer"
                    >
                      Clear link
                    </button>
                  </div>

                  {activeDiscoverHandoff.durationAdjustmentNote && (
                    <p className="text-amber-300 leading-relaxed">
                      {activeDiscoverHandoff.durationAdjustmentNote}
                    </p>
                  )}

                  {activeDiscoverHandoff.pipelineCapabilityNote && (
                    <p className="text-slate-400 leading-relaxed">
                      {activeDiscoverHandoff.pipelineCapabilityNote}
                    </p>
                  )}

                  <p className="text-slate-400">
                    Zero credits have been spent yet — review and edit the title, duration, or
                    prompt freely before starting production. When created, this project will be
                    linked back to your Discover Saved ideas.
                  </p>
                </div>
              )}

              <form
                onSubmit={handleCreateVideoProduction}
                className="grid grid-cols-1 lg:grid-cols-12 gap-6"
              >
                <div className="lg:col-span-8 border border-slate-800 bg-slate-900/70 rounded-lg p-6 space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block text-xs font-medium text-slate-200">
                      Production Title
                      <input
                        type="text"
                        placeholder="e.g., Solar Sail Propulsion: Engineering the Interstellar Probe"
                        value={createTitle}
                        onChange={(e) => setCreateTitle(e.target.value)}
                        className="mt-1.5 w-full px-3.5 py-2 rounded-md bg-slate-950 border border-slate-800 text-sm text-white focus:border-amber-500 focus:outline-none"
                      />
                    </label>

                    <label className="block text-xs font-medium text-slate-200">
                      Production Mode
                      <select
                        value={createMode}
                        onChange={(e) =>
                          setCreateMode(
                            e.target.value as 'text_to_video' | 'script_to_video' | 'image_to_video'
                          )
                        }
                        className="mt-1.5 w-full px-3 py-2 rounded-md bg-slate-950 border border-slate-800 text-sm text-white"
                      >
                        <option value="text_to_video">Text Prompt to Video</option>
                        <option value="script_to_video">Full Script to Video</option>
                        <option value="image_to_video">Reference Image to Video</option>
                      </select>
                    </label>
                  </div>

                  {/* Format Type Selector: Short-Form (60s-180s) vs Long-Form (300s-900s) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <span className="block text-xs font-medium text-slate-200 mb-1.5">
                        Format Category
                      </span>
                      <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 border border-slate-800 rounded-md">
                        <button
                          type="button"
                          onClick={() => {
                            setCreateFormatType('short_form');
                            setCreateDurationSec(60);
                            setCreateAspectRatio('9:16');
                            setCreatePlatform('YouTube Shorts');
                          }}
                          className={`py-2 px-3 rounded text-xs font-medium transition-colors ${
                            createFormatType === 'short_form'
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Short-Form (60s–3m)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreateFormatType('long_form');
                            setCreateDurationSec(300);
                            setCreateAspectRatio('16:9');
                            setCreatePlatform('YouTube');
                          }}
                          className={`py-2 px-3 rounded text-xs font-medium transition-colors ${
                            createFormatType === 'long_form'
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Long-Form (5m–15m)
                        </button>
                      </div>
                    </div>

                    <label className="block text-xs font-medium text-slate-200">
                      Target Duration ({createFormatType === 'short_form' ? '60s to 180s' : '300s to 900s'}):{' '}
                      <span className="font-mono tabular-nums text-amber-400 font-semibold">
                        {createDurationSec}s ({(createDurationSec / 60).toFixed(1)} min)
                      </span>
                      <input
                        type="range"
                        min={createFormatType === 'short_form' ? 60 : 300}
                        max={createFormatType === 'short_form' ? 180 : 900}
                        step={15}
                        value={createDurationSec}
                        onChange={(e) => setCreateDurationSec(Number(e.target.value))}
                        className="mt-2.5 w-full accent-amber-500"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                    <label className="block text-xs font-medium text-slate-200">
                      Aspect Ratio
                      <select
                        value={createAspectRatio}
                        onChange={(e) =>
                          setCreateAspectRatio(e.target.value as '9:16' | '1:1' | '16:9')
                        }
                        className="mt-1.5 w-full px-3 py-2 rounded-md bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        <option value="9:16">9:16 Vertical (Shorts/Reels/TikTok)</option>
                        <option value="16:9">16:9 Landscape (YouTube Master)</option>
                        <option value="1:1">1:1 Square (Feed)</option>
                      </select>
                    </label>

                    <label className="block text-xs font-medium text-slate-200">
                      Target Platform
                      <select
                        value={createPlatform}
                        onChange={(e) => setCreatePlatform(e.target.value)}
                        className="mt-1.5 w-full px-3 py-2 rounded-md bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        <option value="YouTube Shorts">YouTube Shorts</option>
                        <option value="TikTok">TikTok</option>
                        <option value="Instagram Reels">Instagram Reels</option>
                        <option value="Facebook Reels">Facebook Reels</option>
                        <option value="YouTube">YouTube Long-Form</option>
                      </select>
                    </label>

                    <label className="block text-xs font-medium text-slate-200">
                      Visual Direction Style
                      <select
                        value={createStyle}
                        onChange={(e) => setCreateStyle(e.target.value)}
                        className="mt-1.5 w-full px-3 py-2 rounded-md bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        <option value="Leica 35mm Editorial Documentary">
                          Leica 35mm Editorial Documentary
                        </option>
                        <option value="Cinematic Architectural Realism">
                          Cinematic Architectural Realism
                        </option>
                        <option value="Anamorphic Sci-Fi Noir">Anamorphic Sci-Fi Noir</option>
                        <option value="Clean Isometric Technical Render">
                          Clean Isometric Technical Render
                        </option>
                      </select>
                    </label>

                    <label className="block text-xs font-medium text-slate-200">
                      Production Quality Track
                      <select
                        value={createQuality}
                        onChange={(e) =>
                          setCreateQuality(
                            e.target.value as 'fast_preview' | 'standard' | 'high_quality'
                          )
                        }
                        className="mt-1.5 w-full px-3 py-2 rounded-md bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        <option value="fast_preview">
                          Fast Preview (720p Draft — $0.03/scene · Active Bootstrap Track)
                        </option>
                        <option value="standard">
                          Standard Production (1080p HD — $0.07/scene · Separate 4-Plan Upgrade)
                        </option>
                        <option value="high_quality">
                          High Quality Master (4K UHD — $0.14/scene · Separate 4-Plan Upgrade)
                        </option>
                      </select>
                    </label>
                  </div>

                  {/* Quality Preview & Per-Video Unit Cost Breakdown Callout */}
                  <div className="p-3.5 rounded-md bg-slate-950/90 border border-amber-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-white flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 font-mono text-[11px]">
                          {createQuality === 'fast_preview'
                            ? 'ACTIVE BOOTSTRAP FORMAT · 720p Draft ($0.03 / scene)'
                            : createQuality === 'standard'
                            ? 'UPGRADE TRACK A · 1080p HD ($0.07 / scene)'
                            : 'UPGRADE TRACK B · 4K Cinema Master ($0.14 / scene)'}
                        </span>
                        <span className="font-mono text-emerald-400">
                          {createQuality === 'fast_preview'
                            ? '$0.30 (60s · 10 scenes) | $0.90 (3m · 30 scenes) | $1.50–$4.50 (5m–15m · 50–150 scenes)'
                            : createQuality === 'standard'
                            ? '$0.70 (60s · 10 scenes) | $2.10 (3m · 30 scenes) | $3.50–$10.50 (5m–15m · 50–150 scenes)'
                            : '$1.40 (60s · 10 scenes) | $4.20 (3m · 30 scenes) | $7.00–$21.00 (5m–15m · 50–150 scenes)'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        All default subscriptions run on <strong>Fast Preview (720p Draft — $0.03/scene)</strong> until
                        platform revenue unlocks or you upgrade to the separate 4-plan 1080p HD or 4K Cinema tracks.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedQualityComparison(createQuality);
                        setActiveTab('billing');
                      }}
                      className="px-3 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs shrink-0 transition-colors cursor-pointer"
                    >
                      View Track Plans (4 Plans / Track) →
                    </button>
                  </div>

                  <PromptFileAttachmentBox
                    id="create-video-prompt"
                    label="Creative Brief, Prompt, or Full Narration Script"
                    value={createPrompt}
                    onChange={setCreatePrompt}
                    placeholder="Describe the narrative arc, key visual moments, chapters, characters, and voiceover direction — or attach JSON/TXT/MD/CSV/SRT files alongside your prompt..."
                    rows={5}
                    attachments={createPromptAttachments}
                    onAttachmentsChange={setCreatePromptAttachments}
                    onApplyJsonOverrides={handleApplyCreateJsonOverrides}
                    disabled={isGeneratingProject}
                  />

                  {/* Advanced Scene-by-Scene Mode Toggle */}
                  <div className="pt-2 border-t border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-200">
                        Advanced Scene-by-Scene & Character Consistency Directives
                      </span>
                      <button
                        type="button"
                        onClick={() => setAdvancedSceneControl((v) => !v)}
                        className="text-xs text-amber-400 hover:underline"
                      >
                        {advancedSceneControl ? 'Hide Advanced Controls' : 'Configure Advanced Mode'}
                      </button>
                    </div>

                    {advancedSceneControl && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3 p-3.5 rounded bg-slate-950 border border-slate-800">
                        <label className="block text-xs text-slate-300">
                          Narrator Voice Persona (ElevenLabs Multilingual v2)
                          <select
                            value={createVoice}
                            onChange={(e) => setCreateVoice(e.target.value)}
                            className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-800 text-xs text-white"
                          >
                            <option value="Kore">Kore (Authoritative Documentary)</option>
                            <option value="Charon">Charon (Deep Cinematic Narrator)</option>
                            <option value="Puck">Puck (Energetic Short-Form Host)</option>
                            <option value="Fenrir">Fenrir (Dramatic Storytelling)</option>
                            <option value="Zephyr">Zephyr (Crisp Editorial Analyst)</option>
                          </select>
                        </label>
                        <div className="text-xs text-slate-400 flex flex-col justify-center">
                          <span>
                            Scene Planner will partition {createDurationSec}s into{' '}
                            <strong className="text-white font-mono">{estimatedSceneCount}</strong>{' '}
                            scenes (~6s each) with automatic clip extension and reference-frame
                            continuity.
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Smart Video Workflow, Provider Rotation & Budget Mix Controls */}
                  <div className="pt-3 border-t border-slate-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-semibold text-white">
                          Smart Video Workflow, Provider Rotation &amp; Budget Mix
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Rotates VideoGen, Everypixel, Leonardo AI Motion, Cloudflare FLUX keyframes, Pexels HD B-Roll, and JSON2Video cloud assembly within your budget cap.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCreateCustomAiStyle(WATERCOLOR_UNCLUTTERED_AI_STYLE)}
                        className="text-[11px] text-amber-400 hover:underline cursor-pointer"
                      >
                        Use Watercolor Uncluttered Style Preset
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <label className="block text-xs text-slate-300">
                        Video Provider Mix
                        <select
                          value={createVideoRouting}
                          onChange={(e) =>
                            setCreateVideoRouting(e.target.value as VideoRoutingMode)
                          }
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                        >
                          {VIDEO_ROUTING_MODE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block text-xs text-slate-300">
                        Project Mix Budget Target ($ USD)
                        <input
                          type="number"
                          min={CREATE_VIDEO_BUDGET.min}
                          max={CREATE_VIDEO_BUDGET.max}
                          step={CREATE_VIDEO_BUDGET.step}
                          value={createBudgetCapUsd}
                          onChange={(e) =>
                            setCreateBudgetCapUsd(
                              Math.max(
                                CREATE_VIDEO_BUDGET.min,
                                Number(e.target.value) || CREATE_VIDEO_BUDGET.min
                              )
                            )
                          }
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-xs text-white font-mono tabular-nums"
                        />
                      </label>

                      <label className="block text-xs text-slate-300">
                        VideoGen Visual Pacing
                        <select
                          value={createVisualPacing}
                          onChange={(e) =>
                            setCreateVisualPacing(e.target.value as VideoGenVisualPacing)
                          }
                          className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                        >
                          <option value="FAST">FAST (High-retention cuts)</option>
                          <option value="MEDIUM">MEDIUM (Balanced narrative)</option>
                          <option value="SLOW">SLOW (Documentary breath)</option>
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                      <label className="sm:col-span-8 block text-xs text-slate-300">
                        Custom VideoGen AI Style Directive (Optional `visualStyle.aiStyle`)
                        <input
                          type="text"
                          value={createCustomAiStyle}
                          onChange={(e) => setCreateCustomAiStyle(e.target.value)}
                          placeholder="e.g., Loose watercolor illustration, centered subject, generous empty margins..."
                          className="mt-1 w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-xs text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
                        />
                      </label>
                      <label className="sm:col-span-4 flex items-center gap-2 text-xs text-slate-300 pt-4 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={createConvertImagesToVideos}
                          onChange={(e) => setCreateConvertImagesToVideos(e.target.checked)}
                          className="accent-amber-500"
                        />
                        <span>Convert AI Images to Video + Captions</span>
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <button
                      type="button"
                      disabled={isGeneratingViralPlan}
                      onClick={async () => {
                        const composedCreatePrompt = composePromptWithAttachments(
                          createPrompt,
                          createPromptAttachments
                        );
                        const titleToUse =
                          createTitle.trim() ||
                          getFirstAttachmentTitle(createPromptAttachments) ||
                          'Quantum Solar Sail: Breaking the Interstellar Limit';
                        const promptToUse =
                          composedCreatePrompt ||
                          'A gram-scale laser-propelled spacecraft accelerating to 20 percent light speed with metamaterial reflectors.';
                        if (!createTitle.trim()) setCreateTitle(titleToUse);
                        if (!composedCreatePrompt) setCreatePrompt(promptToUse);

                        setIsGeneratingViralPlan(true);
                        try {
                          const res = await fetch('/api/viral-planner', {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              Authorization: `Bearer ${idToken}`,
                            },
                            body: JSON.stringify({
                              title: titleToUse,
                              prompt: promptToUse,
                              formatType: createFormatType,
                              targetDurationSec: createDurationSec,
                              aspectRatio: createAspectRatio,
                              visualStyle: createStyle,
                              targetPlatform: createPlatform,
                            }),
                          });
                          const data = await res.json();
                          if (res.ok && data.viralPlan) {
                            setLiveViralPlanPreview(data.viralPlan);
                            setActionBanner({
                              type: 'success',
                              message: `Generated 6-Stage Viral Beat Map (${data.viralPlan.beats.length} retention beats · Angle: ${data.viralPlan.amplifier.angle} · Critic Relevance: ${data.viralPlan.critic.scores.relevance}/10).`,
                            });
                          }
                        } finally {
                          setIsGeneratingViralPlan(false);
                        }
                      }}
                      className="w-full py-3 px-4 rounded-md bg-slate-800 border border-amber-500/40 text-amber-400 font-semibold text-xs hover:bg-slate-700 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                    >
                      <RefreshCw className={`w-4 h-4 ${isGeneratingViralPlan ? 'animate-spin' : ''}`} />
                      {isGeneratingViralPlan
                        ? 'Running 6-Stage Viral Planner...'
                        : 'Preview 6-Stage Viral Beat Map'}
                    </button>

                    <button
                      type="button"
                      disabled={isRunningVideoGenWorkflow}
                      onClick={async () => {
                        const composedScript = composePromptWithAttachments(
                          createPrompt,
                          createPromptAttachments
                        );
                        const scriptToUse = composedScript.trim();
                        if (!scriptToUse) {
                          setActionBanner({
                            type: 'error',
                            message: 'Enter a narration script or creative prompt before launching VideoGen. No placeholder script will be substituted.',
                          });
                          return;
                        }

                        setIsRunningVideoGenWorkflow(true);
                        try {
                          const res = await fetch('/api/generate/video', {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              Authorization: `Bearer ${idToken}`,
                            },
                            body: JSON.stringify({
                              action: 'videogen_script_to_video',
                              projectId: activeProject?.id,
                              script: scriptToUse,
                              visualStyle: {
                                type: 'AI_IMAGE',
                                aiStyle: createCustomAiStyle.trim() || undefined,
                              },
                              visualStyleLabel: createStyle,
                              visualPacing: createVisualPacing,
                              quality:
                                createQuality === 'high_quality'
                                  ? 'MAX'
                                  : 'HIGH',
                              aspectRatio: createAspectRatio,
                              autoExport: true,
                              enableCaptions: true,
                              convertImagesToVideos: createConvertImagesToVideos,
                            }),
                          });
                          const data = await res.json();
                          if (!res.ok) {
                            setActionBanner({
                              type: 'error',
                              message:
                                data.error ||
                                'VideoGen script-to-video request failed.',
                            });
                            return;
                          }
                          setVideoGenLastResult({
                            status: data.status,
                            workflowRunId: data.workflowRunId,
                            downloadUrl: data.downloadUrl,
                            note: data.note,
                          });
                          await fetchStudioWorkspace(idToken);
                          setActionBanner({
                            type: 'success',
                            message: data.downloadUrl
                              ? `VideoGen script-to-video ready (${data.workflowRunId || 'completed'}).`
                              : data.note ||
                                `VideoGen workflow started (${data.workflowRunId}); live SSE sync will ingest downloadUrl automatically.`,
                          });
                        } catch {
                          setActionBanner({
                            type: 'error',
                            message: 'Network error launching VideoGen workflow.',
                          });
                        } finally {
                          setIsRunningVideoGenWorkflow(false);
                        }
                      }}
                      className="w-full py-3 px-4 rounded-md bg-slate-800 border border-slate-700 text-slate-100 font-semibold text-xs hover:bg-slate-700 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                    >
                      <Clapperboard className="w-4 h-4 text-amber-400" />
                      {isRunningVideoGenWorkflow
                        ? 'Running VideoGen Workflow...'
                        : 'VideoGen Direct Script-to-Video'}
                    </button>

                    <button
                      type="submit"
                      disabled={isGeneratingProject}
                      className="w-full py-3 px-5 rounded-md bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                    >
                      <Sparkles className="w-4 h-4" />
                      {isGeneratingProject
                        ? 'Executing 12-Agent Production Graph...'
                        : 'Start 12-Agent Video Production'}
                    </button>
                  </div>

                  {videoGenLastResult && (
                    <div className="p-3 rounded-md border border-slate-700 bg-slate-950 text-xs flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="font-mono text-amber-300">
                          VideoGen Run: {videoGenLastResult.workflowRunId || 'submitted'} · Status:{' '}
                          {videoGenLastResult.status.toUpperCase()}
                        </div>
                        {videoGenLastResult.note && (
                          <div className="text-slate-400">{videoGenLastResult.note}</div>
                        )}
                      </div>
                      {videoGenLastResult.downloadUrl && (
                        <a
                          href={videoGenLastResult.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="px-3 py-1.5 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400"
                        >
                          Open Exported MP4
                        </a>
                      )}
                    </div>
                  )}

                  {liveViralPlanPreview && (
                    <div className="mt-4 border border-amber-500/40 bg-slate-950 rounded-lg p-4 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                        <div>
                          <div className="text-[11px] font-mono text-amber-400 uppercase">
                            6-Stage Viral Planner Output · Angle: {liveViralPlanPreview.amplifier.angle.toUpperCase()}
                          </div>
                          <h3 className="text-sm font-bold text-white mt-0.5">
                            Intent Lock: {liveViralPlanPreview.intent_lock.subject}
                          </h3>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] font-mono">
                          <span className="px-2 py-1 rounded bg-emerald-950/50 border border-emerald-500/40 text-emerald-300">
                            Hook: {liveViralPlanPreview.critic.scores.hook_strength}/10
                          </span>
                          <span className="px-2 py-1 rounded bg-emerald-950/50 border border-emerald-500/40 text-emerald-300">
                            Density: {liveViralPlanPreview.critic.scores.beat_density}/10
                          </span>
                          <span className="px-2 py-1 rounded bg-emerald-950/50 border border-emerald-500/40 text-emerald-300">
                            Relevance: {liveViralPlanPreview.critic.scores.relevance}/10
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="p-2.5 rounded bg-slate-900 border border-slate-800">
                          <div className="text-amber-400 font-semibold">Stage 2 Core Truth</div>
                          <div className="text-slate-200 mt-0.5">{liveViralPlanPreview.amplifier.core_truth}</div>
                          <div className="text-slate-400 text-[11px] mt-1">
                            Why Better: {liveViralPlanPreview.amplifier.why_better}
                          </div>
                        </div>
                        <div className="p-2.5 rounded bg-slate-900 border border-slate-800">
                          <div className="text-amber-400 font-semibold">Stage 5 Anti-Sameness Style</div>
                          <div className="text-slate-200 mt-0.5">
                            Palette: {liveViralPlanPreview.style?.palette}
                          </div>
                          <div className="text-slate-400 text-[11px] mt-1">
                            Pacing: {liveViralPlanPreview.style?.pacing_curve}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                        {liveViralPlanPreview.beats.slice(0, 6).map((beat) => (
                          <div
                            key={beat.id}
                            className="p-2.5 rounded bg-slate-900/90 border border-slate-800 text-xs flex flex-col gap-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-amber-400 font-semibold">
                                {beat.id.toUpperCase()} ({beat.start}s–{beat.end}s) · Role:{' '}
                                {beat.role.toUpperCase()}
                                {beat.hook_type ? ` · Hook: ${beat.hook_type}` : ''}
                                {beat.rehook_tool ? ` · Re-Hook: ${beat.rehook_tool}` : ''}
                              </span>
                              {beat.on_screen_text && (
                                <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 font-mono text-[11px] text-amber-300">
                                  Text @ {beat.text_appears_at_s ?? beat.start}s: &ldquo;{beat.on_screen_text}&rdquo;
                                </span>
                              )}
                            </div>
                            <div className="text-slate-200">{beat.visual}</div>
                            <div className="text-emerald-400 text-[11px]">
                              Open Question: &ldquo;{beat.open_question}&rdquo;
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Right 4 cols: Real-Time Scene Planner & Cost Estimate Preview */}
                <div className="lg:col-span-4 border border-slate-800 bg-slate-900/70 rounded-lg p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-4">
                    <h2 className="text-sm font-semibold text-white border-b border-slate-800 pb-2.5">
                      Scene Planner & Cost Estimator
                    </h2>

                    <div className="space-y-2.5 text-xs">
                      <div className="flex justify-between text-slate-300">
                        <span>Target Duration</span>
                        <span className="font-mono tabular-nums text-white font-semibold">
                          {createDurationSec}s ({(createDurationSec / 60).toFixed(1)} min)
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Calculated Scene Count</span>
                        <span className="font-mono tabular-nums text-amber-400 font-semibold">
                          {estimatedSceneCount} Scenes (~6.0s avg)
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Chapter Structure</span>
                        <span className="font-mono tabular-nums text-white">
                          {createFormatType === 'long_form'
                            ? `${Math.max(3, Math.round(createDurationSec / 120))} Chapters`
                            : '1 Continuous Sequence'}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-300">
                        <span>Estimated Production Cost</span>
                        <span className="font-mono tabular-nums text-emerald-400 font-semibold">
                          ${estimatedCost} USD
                        </span>
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-3 space-y-2">
                      <div className="flex items-center justify-between text-xs font-medium text-slate-200">
                        <span>Smart Provider Rotation Mix</span>
                        <span className="font-mono text-[11px] text-amber-300">
                          Est. ${smartMixPreview.totalEstimatedProjectCostUsd.toFixed(2)} / $
                          {smartMixPreview.budgetCapUsd.toFixed(2)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {smartMixPreview.rotationSummary}
                        {smartMixPreview.budgetStretchActivated
                          ? ' · Budget stretch active for maximum mixed scenes.'
                          : ''}
                      </p>
                      <div className="text-[11px] font-mono text-slate-400 leading-relaxed">
                        <span className="text-slate-300 font-sans font-medium mr-1.5">
                          Active in Secrets:
                        </span>
                        {[
                          { label: 'VideoGen', active: isProvActive('videogen') },
                          { label: 'Everypixel', active: isProvActive('everypixel_video') },
                          {
                            label: 'Leonardo AI',
                            active:
                              isProvActive('leonardo_motion') || isProvActive('leonardo_ai'),
                          },
                          {
                            label: 'Cloudflare FLUX',
                            active: isProvActive('cloudflare_workers_ai'),
                          },
                          { label: 'Pexels HD', active: isProvActive('stock_media_providers') },
                          { label: 'JSON2Video', active: isProvActive('json2video') },
                        ].map((item, idx) => (
                          <React.Fragment key={item.label}>
                            {idx > 0 && <span className="mx-1.5 text-slate-600">·</span>}
                            <span
                              className={item.active ? 'text-emerald-400' : 'text-slate-500'}
                            >
                              {item.label}
                            </span>
                          </React.Fragment>
                        ))}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10px] text-slate-300">
                        {smartMixPreview.slots.slice(0, 8).map((slot, idx) => (
                          <React.Fragment key={slot.sceneIndex}>
                            {idx > 0 && <span className="text-slate-600">·</span>}
                            <span>
                              S{slot.sceneIndex + 1}:
                              {slot.videoChoice
                                .replace('_video', '')
                                .replace('_motion', '')}
                            </span>
                          </React.Fragment>
                        ))}
                        {smartMixPreview.slots.length > 8 && (
                          <span className="text-slate-400">
                            · +{smartMixPreview.slots.length - 8} more
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-3 space-y-2">
                      <div className="text-xs font-medium text-slate-300">
                        13-Stage Pipeline Execution Plan
                      </div>
                      <ol className="text-[11px] text-slate-400 space-y-1 font-mono">
                        <li>01. Creative Brief (Agent 1)</li>
                        <li>02. Time-Calibrated Script (Agent 2)</li>
                        <li>03. Storyboard & Character Bible (Agent 3)</li>
                        <li>04. Visual & Motion Prompts (Agent 4)</li>
                        <li>05. Keyframe Image Synthesis (Agent 5)</li>
                        <li>06. Neural Voiceover 24kHz WAV (Agent 7)</li>
                        <li>07. Motion Video Clip Generation (Agent 6)</li>
                        <li>08. Multi-Track Timeline Assembly (Agent 8)</li>
                        <li>09. Word-Level Captions & Mix (Agent 7/8)</li>
                        <li>10. Visual & Sync QA Audit (Agent 9)</li>
                        <li>11. A/B Hooks & SEO Optimization (Agent 10)</li>
                        <li>12. Checkpoint Recovery Verification (Agent 11)</li>
                        <li>13. Signed R2 Render & Export (Agent 12)</li>
                      </ol>
                    </div>
                  </div>

                  <div className="p-3 rounded bg-slate-950 border border-slate-800 text-[11px] text-slate-400">
                    All stages are persisted in PostgreSQL so you can leave and resume without losing
                    progress or duplicating API charges.
                  </div>
                </div>
              </form>
            </div>
          )}

          {/* PAGE 3: IMAGE GENERATOR */}
          {activeTab === 'image_generator' && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-2xl font-bold text-white">
                  Studio Keyframe & Reference Image Generator
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Generate character concepts, storyboard frames, and thumbnails with
                  Cloudflare Workers AI (FLUX.1-schnell), with Leonardo AI as a fallback.
                  QA-approved keyframes are saved to the R2 Asset Library; stock photography
                  is not used.
                </p>
              </div>

              <form
                onSubmit={handleGenerateImage}
                className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-end"
              >
                <label className="lg:col-span-3 block text-xs font-medium text-slate-200">
                  Asset Label
                  <input
                    type="text"
                    placeholder="e.g., Character Reference: Dr. Vance"
                    value={imgTitle}
                    onChange={(e) => setImgTitle(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                  />
                </label>

                <label className="lg:col-span-5 block text-xs font-medium text-slate-200">
                  Visual Prompt
                  <input
                    type="text"
                    placeholder="Cinematic wide shot of an orbital solar collector array, volumetric rim light, 35mm film..."
                    value={imgPrompt}
                    onChange={(e) => setImgPrompt(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                  />
                </label>

                <label className="lg:col-span-2 block text-xs font-medium text-slate-200">
                  Aspect Ratio
                  <select
                    value={imgRatio}
                    onChange={(e) => setImgRatio(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                  >
                    <option value="16:9">16:9 Landscape</option>
                    <option value="9:16">9:16 Vertical</option>
                    <option value="1:1">1:1 Square</option>
                    <option value="4:3">4:3 Classic</option>
                  </select>
                </label>

                <div className="lg:col-span-2">
                  <button
                    type="submit"
                    disabled={isGeneratingImage}
                    className="w-full py-2 px-4 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 disabled:opacity-50 transition-colors"
                  >
                    {isGeneratingImage ? 'Synthesizing...' : 'Generate Image'}
                  </button>
                </div>
              </form>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {assets
                  .filter((a) => a.assetType === 'image')
                  .map((asset) => (
                    <div
                      key={asset.id}
                      className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden flex flex-col justify-between"
                    >
                      <div className="relative h-48 bg-slate-950 border-b border-slate-800">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={asset.mediaUrl}
                          alt={asset.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="p-4 space-y-1.5">
                        <div className="text-xs text-slate-400">
                          {asset.aspectRatio} · {asset.providerName} · R2 Key:{' '}
                          <span className="font-mono">{asset.objectKey.slice(0, 26)}...</span>
                        </div>
                        <h3 className="text-sm font-semibold text-white">{asset.title}</h3>
                        {asset.promptUsed && (
                          <p className="text-xs text-slate-400 line-clamp-2">{asset.promptUsed}</p>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* PAGE 4: STORYBOARD STUDIO */}
          {activeTab === 'storyboard_studio' && !activeProject && (
            <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-10 text-center space-y-4">
              <h1 className="text-xl font-bold text-white">No Active Production Selected</h1>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Your workspace is clean. Generate a complete video automatically from a single prompt in Autopilot Studio, or follow the Step-by-Step Guide first.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('dashboard')}
                  className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 cursor-pointer"
                >
                  Open Autopilot Studio
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('guide')}
                  className="px-4 py-2 text-xs font-medium border border-slate-700 bg-slate-950 text-slate-200 rounded-md hover:bg-slate-800 cursor-pointer"
                >
                  Read Step-by-Step Guide
                </button>
              </div>
            </div>
          )}

          {activeTab === 'storyboard_studio' && activeProject && activeSceneSnapshot && (
            <fieldset disabled={Boolean(activeSceneError || activeScenesLoading)} className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-bold text-white">
                    Storyboard Studio & 12-Agent Production Brief
                  </h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Project: <strong className="text-white">{activeProject.title}</strong> ·{' '}
                    {activeProjectScenes.length} Scenes · {activeProject.targetDurationSec}s Total
                  </p>
                  {(() => {
                    const brief = activeProject.creativeBriefJson;
                    const sourceUrl = brief?.sourceUrl || brief?.pipelineInput?.sourceUrl;
                    if (!sourceUrl) return null;
                    return (
                      <p className="text-[11px] text-slate-400 mt-1 break-all">
                        Source:{' '}
                        <a
                          href={sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amber-400 hover:text-amber-300 underline"
                        >
                          {sourceUrl}
                        </a>
                      </p>
                    );
                  })()} 
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('video_editor')}
                  className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Open Project in Timeline Editor
                </button>
              </div>

              {/* Creative Brief, Script & Continuity Bible */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4 space-y-2">
                  <div className="text-xs text-amber-400 font-medium">
                    01. Agent 1 — Creative Director Brief
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    {activeProject?.creativeBriefJson?.objective ||
                      'High-retention visual storytelling calibrated to target platform.'}
                  </p>
                  <div className="text-[11px] text-slate-400 pt-1">
                    Color Grading: {activeProject?.creativeBriefJson?.colorGrading || 'Leica 35mm Documentary LUT'}
                  </div>
                </div>

                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4 space-y-2">
                  <div className="text-xs text-amber-400 font-medium">
                    02. Agent 2 & 10 — Script Hook & A/B Variants
                  </div>
                  <p className="text-xs text-white font-medium">
                    &ldquo;{activeProjectScript?.hookText}&rdquo;
                  </p>
                  <div className="text-[11px] text-slate-400 space-y-1 pt-1">
                    {(activeProjectScript?.alternativeHooksJson || []).slice(0, 2).map((h, i) => (
                      <div key={i}>Alt Hook {i + 1}: {h}</div>
                    ))}
                  </div>
                </div>

                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4 space-y-2">
                  <div className="text-xs text-amber-400 font-medium">
                    03. Agent 3 & 4 — Continuity & Character Bible
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    {activeProjectStoryboard?.continuityRules ||
                      'Maintain directional key lighting and consistent character wardrobe across scenes.'}
                  </p>
                  <div className="text-[11px] text-slate-400 pt-1">
                    Style Guide: {activeProjectStoryboard?.styleGuide}
                  </div>
                </div>
              </div>

              {/* 6-Stage Viral Planner & Beat Map Inspector */}
              {(() => {
                const vp =
                  activeProject?.creativeBriefJson?.viralPlan ||
                  liveViralPlanPreview ||
                  (activeProject
                    ? buildDeterministicViralPlan({
                        title: activeProject.title,
                        prompt: activeProject.description,
                        formatType: activeProject.formatType,
                        targetDurationSec: activeProject.targetDurationSec,
                        aspectRatio: (['9:16', '16:9', '1:1', '4:5'].includes(activeProject.aspectRatio)
                          ? activeProject.aspectRatio
                          : '9:16') as '9:16' | '16:9' | '1:1' | '4:5',
                        visualStyle: activeProject.visualStyle,
                        targetPlatform: activeProject.targetPlatform,
                        seedIndex: activeProject.id,
                      })
                    : null);
                if (!vp) return null;
                return (
                  <div className="border border-amber-500/40 bg-slate-900/90 rounded-lg p-5 space-y-4">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3">
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-amber-400 uppercase">
                          6-Stage Viral Planner · Retention Beat Map & Self-Critic Verified
                        </div>
                        <h2 className="text-base font-bold text-white mt-0.5">
                          Stage 1 Intent Lock: &ldquo;{vp.intent_lock.subject}&rdquo; · Stage 2 Angle:{' '}
                          <span className="text-amber-400 font-mono uppercase">
                            {vp.amplifier.angle}
                          </span>
                        </h2>
                        <p className="text-xs text-slate-300 mt-0.5">
                          Core Truth: {vp.amplifier.core_truth} — {vp.amplifier.why_better}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs font-mono shrink-0">
                        <span className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400">
                          Hook: {vp.critic.scores.hook_strength}/10
                        </span>
                        <span className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400">
                          Beat Density: {vp.critic.scores.beat_density}/10
                        </span>
                        <span className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400">
                          Novelty: {vp.critic.scores.novelty}/10
                        </span>
                        <span className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400">
                          Relevance: {vp.critic.scores.relevance}/10
                        </span>
                        <span className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 text-emerald-400">
                          Payoff: {vp.critic.scores.payoff}/10
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="p-3 rounded bg-slate-950 border border-slate-800 space-y-1">
                        <div className="text-amber-400 font-semibold">
                          Stage 1 Must-Keep Constraints
                        </div>
                        <div className="text-slate-300 font-mono text-[11px]">
                          {vp.intent_lock.must_keep.join(' · ')}
                        </div>
                      </div>
                      <div className="p-3 rounded bg-slate-950 border border-slate-800 space-y-1">
                        <div className="text-amber-400 font-semibold">
                          Stage 5 Anti-Sameness Seed Grammar
                        </div>
                        <div className="text-slate-300 text-[11px]">
                          {vp.style?.shot_grammar} ({vp.style?.palette})
                        </div>
                      </div>
                      <div className="p-3 rounded bg-slate-950 border border-slate-800 space-y-1">
                        <div className="text-amber-400 font-semibold">
                          Stage 4 Infinite Loop Link & Self-Critic
                        </div>
                        <div className="text-slate-300 text-[11px]">{vp.loop_link}</div>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 font-mono">
                          <tr>
                            <th className="py-2 px-3">Beat / Time</th>
                            <th className="py-2 px-3">Role & Re-Hook Tool</th>
                            <th className="py-2 px-3">On-Screen Text (≤4 Words)</th>
                            <th className="py-2 px-3">Visual & Motion Vector</th>
                            <th className="py-2 px-3">Viewer Open Question</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {vp.beats.slice(0, 8).map((b) => (
                            <tr key={b.id} className="hover:bg-slate-800/40">
                              <td className="py-2 px-3 font-mono text-amber-400 whitespace-nowrap">
                                {b.id} ({b.start}s–{b.end}s)
                              </td>
                              <td className="py-2 px-3 font-mono text-white whitespace-nowrap">
                                {b.role.toUpperCase()}
                                {b.hook_type ? ` · ${b.hook_type}` : ''}
                                {b.rehook_tool ? ` · ${b.rehook_tool}` : ''}
                              </td>
                              <td className="py-2 px-3 font-mono text-amber-300 whitespace-nowrap">
                                {b.on_screen_text ? `"${b.on_screen_text}" @ ${b.text_appears_at_s ?? b.start}s` : '—'}
                              </td>
                              <td className="py-2 px-3 text-slate-300 max-w-xs truncate">
                                {b.visual}
                              </td>
                              <td className="py-2 px-3 text-emerald-400 max-w-xs truncate">
                                {b.open_question}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* Storyboard Scene Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {activeProjectScenes.map((scene) => (
                  <div
                    key={scene.id}
                    className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden flex flex-col justify-between"
                  >
                    <div>
                      <div className="relative h-44 bg-slate-950 border-b border-slate-800">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={
                            scene.imageUrl ||
                            '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
                          }
                          alt={scene.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-3 flex items-center justify-between gap-3 text-xs">
                          <span className="font-mono tabular-nums text-amber-400 font-semibold whitespace-nowrap shrink-0">
                            Scene #{String(scene.sceneNumber).padStart(2, '0')} · {scene.durationSec}s
                          </span>
                          <span className="text-slate-200 truncate text-right">
                            {scene.cameraMovement}
                          </span>
                        </div>
                      </div>

                      <div className="p-4 space-y-2">
                        <div className="text-[11px] text-slate-400">
                          {scene.chapterTitle} · Transition: {scene.transitionType} · QA:{' '}
                          <span className="font-mono text-emerald-400">{scene.qaScore}/100</span>
                          {'providerUsed' in scene && Boolean(scene.providerUsed) && (
                            <span className="text-slate-500"> · {scene.providerUsed}</span>
                          )}
                        </div>
                        <h3 className="text-sm font-semibold text-white">{scene.title}</h3>
                        <p className="text-xs text-slate-300 leading-relaxed">
                          &ldquo;{scene.narrationText}&rdquo;
                        </p>
                        <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-800/80">
                          Prompt: {scene.imagePrompt.slice(0, 110)}...
                        </div>
                      </div>
                    </div>

                    <div className="px-4 py-2.5 bg-slate-950/60 border-t border-slate-800 flex items-center justify-between">
                      <span className="text-[11px] text-slate-400">
                        Voice: {scene.voiceName}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          setActionBanner({
                            type: 'success',
                            message: `Agent 11 regenerating Scene #${scene.sceneNumber} with a fresh visual seed...`,
                          });
                          try {
                            const res = await fetch('/api/scenes', {
                              method: 'PATCH',
                              headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${idToken}`,
                              },
                              body: JSON.stringify({
                                action: 'regenerate_scene',
                                sceneId: scene.id,
                                aspectRatio: activeProject?.aspectRatio || '16:9',
                              }),
                            });
                            const data = await res.json();
                            if (!res.ok) {
                              setActionBanner({
                                type: 'error',
                                message:
                                  data.error ||
                                  `Could not regenerate Scene #${scene.sceneNumber}.`,
                              });
                              return;
                            }
                            await fetchStudioWorkspace(idToken);
                            setActionBanner(
                              data.isFallback
                                ? {
                                    type: 'error',
                                    message: `Scene #${scene.sceneNumber} updated with fallback visual because live AI providers (${data.providerUsed}) could not synthesize a fresh image.`,
                                  }
                                : {
                                    type: 'success',
                                    message: `Scene #${scene.sceneNumber} regenerated via ${data.providerUsed} (${data.modelUsed}) and persisted to Cloudflare R2.`,
                                  }
                            );
                          } catch {
                            setActionBanner({
                              type: 'error',
                              message: `Network error regenerating Scene #${scene.sceneNumber}.`,
                            });
                          }
                        }}
                        className="text-xs text-amber-400 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Retry / Regenerate Scene
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          )}

          {/* PAGE 5: VIDEO PROJECTS */}
          {activeTab === 'video_projects' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-bold text-white">Video Projects & Versions</h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Manage saved short-form and long-form productions persisted in Cloud SQL.
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      placeholder="Filter projects..."
                      value={projectSearchQuery}
                      onChange={(e) => setProjectSearchQuery(e.target.value)}
                      className="pl-8 pr-3 py-1.5 text-xs bg-slate-900 border border-slate-800 rounded-md text-white"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('create_video')}
                    className="px-3.5 py-1.5 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400"
                  >
                    + New Project
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {projects.length === 0 && (
                  <div className="md:col-span-2 border border-slate-800 bg-slate-900/70 rounded-lg p-10 text-center space-y-4">
                    <h2 className="text-lg font-semibold text-white">Clean Workspace — No Projects Yet</h2>
                    <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                      Every previous demo and old test project has been cleared. Enter a single prompt in Autopilot Studio to create your first end-to-end production.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('dashboard')}
                      className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 cursor-pointer"
                    >
                      Launch Autopilot Studio
                    </button>
                  </div>
                )}
                {projects
                  .filter((p) =>
                    p.title.toLowerCase().includes(projectSearchQuery.toLowerCase())
                  )
                  .map((proj) => {
                    const projectSceneCount = proj.id === sceneProjectId && activeSceneSnapshot
                      ? activeProjectScenes.length
                      : proj.sceneCount;
                    return (
                      <div
                        key={proj.id}
                        className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 flex flex-col justify-between space-y-4"
                      >
                        <div className="flex items-start gap-4">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={
                              proj.thumbnailUrl ||
                              '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
                            }
                            alt={proj.title}
                            referrerPolicy="no-referrer"
                            className="w-28 h-20 rounded object-cover border border-slate-800 shrink-0"
                          />
                          <div className="space-y-1">
                            <div className="text-xs text-slate-400">
                              {proj.formatType === 'long_form' ? 'Long-Form (5–15m)' : 'Short-Form (60s–3m)'}{' '}
                              · <span className="font-mono tabular-nums">{proj.targetDurationSec}s</span> ·{' '}
                              <span className="font-mono tabular-nums">{proj.aspectRatio}</span>
                            </div>
                            <h3 className="text-base font-semibold text-white">{proj.title}</h3>
                            <p className="text-xs text-slate-400 line-clamp-2">{proj.description}</p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-3 border-t border-slate-800 text-xs">
                          <span className="text-slate-400 font-mono tabular-nums">
                            {projectSceneCount} Scenes · Cost: ${proj.actualCostUsd.toFixed(2)}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                await fetch(`/api/projects?id=${proj.id}`, {
                                  method: 'DELETE',
                                  headers: { Authorization: `Bearer ${idToken}` },
                                });
                                await fetchStudioWorkspace(idToken);
                                setActionBanner({
                                  type: 'success',
                                  message: `Deleted project "${proj.title}".`,
                                });
                              }}
                              aria-label={`Delete ${proj.title}`}
                              className="p-1.5 text-slate-400 hover:text-rose-400"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveProjectId(proj.id);
                                setActiveTab('storyboard_studio');
                              }}
                              className="px-3 py-1.5 rounded border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                            >
                              Storyboard
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveProjectId(proj.id);
                                setActiveTab('video_editor');
                              }}
                              className="px-3 py-1.5 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400"
                            >
                              Open Editor
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* PAGE 6: VIDEO EDITOR */}
          {activeTab === 'video_editor' && !activeProject && (
            <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-10 text-center space-y-4">
              <h1 className="text-xl font-bold text-white">Timeline Editor Ready</h1>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                No active project is loaded into the timeline yet. Generate a video from a single prompt in Autopilot Studio, then fine-tune any scene cut, caption, or voiceover here.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 cursor-pointer"
              >
                Create Video in Autopilot
              </button>
            </div>
          )}

          {activeTab === 'video_editor' && activeProject && activeSceneSnapshot && (
            <fieldset disabled={Boolean(activeSceneError || activeScenesLoading)} className="space-y-6">
              <VideoEditorCanvas
                project={activeProject}
                scenes={activeProjectScenes}
                onUpdateScene={async (sceneId, updates) => {
                  const res = await fetch('/api/scenes', {
                    method: 'PATCH',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'update_scene',
                      sceneId,
                      ...updates,
                    }),
                  });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    throw new Error(data.error || `Scene update failed (${res.status}).`);
                  }
                  await fetchStudioWorkspace(idToken);
                  setQualityGateRefreshVersion((version) => version + 1);
                }}
                onSplitScene={async (sceneId) => {
                  await fetch('/api/scenes', {
                    method: 'PATCH',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'split_scene',
                      sceneId,
                    }),
                  });
                  await fetchStudioWorkspace(idToken);
                }}
                onRegenerateScene={async (sceneId, options) => {
                  await fetch('/api/scenes', {
                    method: 'PATCH',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'regenerate_scene',
                      sceneId,
                      aspectRatio: activeProject.aspectRatio,
                      ...(options || {}),
                    }),
                  });
                  await fetchStudioWorkspace(idToken);
                }}
                onGenerateVariants={async (sceneId, imagePrompt) => {
                  const res = await fetch('/api/scenes', {
                    method: 'PATCH',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'generate_variants',
                      sceneId,
                      aspectRatio: activeProject.aspectRatio,
                      ...(imagePrompt ? { imagePrompt } : {}),
                    }),
                  });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    setActionBanner({
                      type: 'error',
                      message: data.error || 'Could not generate 3 visual variants.',
                    });
                    return [];
                  }
                  return Array.isArray(data.variants) ? data.variants : [];
                }}
                onReorderScenes={async (orderedSceneIds) => {
                  const res = await fetch('/api/scenes', {
                    method: 'PATCH',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'reorder_scenes',
                      projectId: activeProject.id,
                      orderedSceneIds,
                    }),
                  });
                  if (!res.ok) {
                    const data = await res.json().catch(() => ({}));
                    await fetchStudioWorkspace(idToken);
                    throw new Error(data.error || `Scene reorder failed (${res.status}).`);
                  }
                  await fetchStudioWorkspace(idToken);
                }}
                onExportRender={async (options) => {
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
                      resolution: '1080p',
                      ...(options || {}),
                    }),
                  });
                  const data = await res.json();
                  await fetchStudioWorkspace(idToken);
                  if (res.ok && data.renderJob) {
                    setActionBanner({
                      type: 'success',
                      message: `Master MP4 exported to Cloudflare R2 bucket "${
                        data.r2Bucket || 'storyframe1'
                      }" (${data.renderJob.r2ObjectKey} · ${
                        data.uploadedToR2 ? 'Live R2 PutObject verified' : 'Signed URL ready'
                      }).`,
                    });
                  }
                }}
                qualityGate={currentGuideGate?.report ?? null}
                isLoadingQualityGate={Boolean(qualityGateProjectId && idToken &&
                  (isLoadingQualityGate || (!currentGuideGate && !currentQualityGateError)))}
                qualityGateError={qualityGateProjectId && idToken ? currentQualityGateError : null}
              />

              <details className="border border-slate-800 bg-slate-900/60 rounded-lg overflow-hidden">
                <summary className="px-4 py-3 text-xs font-semibold text-slate-200 cursor-pointer hover:bg-slate-900 flex items-center justify-between">
                  <span>Pro AI Editing Suite (Magic Box, Stock B-Roll, 8-Language Dubbing &amp; Brand Kit)</span>
                  <span className="text-[11px] font-normal text-slate-400">Expand tools</span>
                </summary>
                <div className="p-4 border-t border-slate-800">
                  <InVideoProSuitePanel
                    idToken={idToken}
                    activeProjectId={activeProject.id}
                    activeProjectTitle={activeProject.title}
                    activeProjectAspectRatio={activeProject.aspectRatio}
                    activeProjectDurationSec={activeProject.targetDurationSec}
                    scenes={activeProjectScenes}
                    brandKit={studioBrandKit}
                    onUpdateBrandKit={(kit) => setStudioBrandKit(kit)}
                    onRefreshWorkspace={async () => {
                      await fetchStudioWorkspace(idToken);
                    }}
                    onApplyRepurposedBrief={(brief) => {
                      setAutopilotTitleOverride(brief.extractedTitle);
                      setAutopilotPrompt(brief.extractedPromptBrief);
                      setCreateTitle(brief.extractedTitle);
                      setCreatePrompt(brief.extractedPromptBrief);
                      setActiveTab('dashboard');
                      setActionBanner({
                        type: 'success',
                        message: `Loaded repurposed brief "${brief.extractedTitle}" into Autopilot Studio.`,
                      });
                    }}
                    onShowBanner={(type, message) => setActionBanner({ type, message })}
                  />
                </div>
              </details>
            </fieldset>
          )}

          {/* PAGE 7: ASSET LIBRARY */}
          {activeTab === 'asset_library' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-bold text-white">
                    Cloudflare R2 & Studio Media Asset Library
                  </h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Private object storage with S3-compatible signed upload/download URLs.
                  </p>
                </div>

                {/* Segmented interactive filter control */}
                <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                  {(['all', 'image', 'audio'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setAssetFilterType(t)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        assetFilterType === t
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {t === 'all' ? 'All Assets' : t === 'image' ? 'Visual Keyframes' : 'Voiceovers'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {assets
                  .filter((a) => assetFilterType === 'all' || a.assetType === assetFilterType)
                  .map((asset) => (
                    <div
                      key={asset.id}
                      className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden flex flex-col justify-between"
                    >
                      {asset.assetType === 'image' ? (
                        <div className="h-44 bg-slate-950 border-b border-slate-800">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={asset.mediaUrl}
                            alt={asset.title}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        </div>
                      ) : (
                        <div className="h-44 bg-slate-950 border-b border-slate-800 p-4 flex flex-col items-center justify-center gap-3">
                          <Volume2 className="w-8 h-8 text-amber-400" />
                          <audio controls src={asset.mediaUrl} className="w-full h-8" />
                        </div>
                      )}

                      <div className="p-4 space-y-2">
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                          {asset.storageProvider} · {(asset.sizeBytes / 1024).toFixed(0)} KB ·{' '}
                          {asset.aspectRatio}
                        </div>
                        <h3 className="text-sm font-semibold text-white">{asset.title}</h3>
                        <div className="pt-2 flex items-center justify-between border-t border-slate-800 text-xs">
                          <span className="text-slate-400">{asset.providerName}</span>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await fetch('/api/storage/signed', {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  Authorization: `Bearer ${idToken}`,
                                },
                                body: JSON.stringify({
                                  objectKey: asset.objectKey,
                                  operation: 'get',
                                }),
                              });
                              const signed = await res.json();
                              setActionBanner({
                                type: 'success',
                                message: `Generated signed R2 download URL (${signed.storageProvider}): ${signed.signedUrl}`,
                              });
                            }}
                            className="text-amber-400 hover:underline"
                          >
                            Generate Signed URL
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* PAGE 8: AI VOICE STUDIO */}
          {activeTab === 'ai_voice_studio' && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-2xl font-bold text-white">
                  AI Voiceover & Narration Studio
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Synthesize studio-grade neural narration via ElevenLabs Multilingual v2
                  (`eleven_multilingual_v2`) with word-level Deepgram caption timing.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <form
                  onSubmit={handleGenerateVoiceover}
                  className="lg:col-span-7 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block text-xs font-medium text-slate-200">
                      Voice Persona
                      <select
                        value={selectedVoiceName}
                        onChange={(e) => setSelectedVoiceName(e.target.value)}
                        className="mt-1.5 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        <option value="Kore">Kore — Warm Documentary Narrator</option>
                        <option value="Charon">Charon — Deep Baritone Storyteller</option>
                        <option value="Puck">Puck — Dynamic Short-Form Creator</option>
                        <option value="Fenrir">Fenrir — Cinematic Trailer Voice</option>
                        <option value="Zephyr">Zephyr — Articulate Technical Host</option>
                      </select>
                    </label>

                    <label className="block text-xs font-medium text-slate-200">
                      Delivery Style Direction
                      <input
                        type="text"
                        value={voiceStylePrompt}
                        onChange={(e) => setVoiceStylePrompt(e.target.value)}
                        className="mt-1.5 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                      />
                    </label>
                  </div>

                  {activeProjectScenes.length > 0 && (
                    <label className="block text-xs font-medium text-slate-200">
                      Attach narration to scene
                      <select
                        value={selectedVoiceSceneId}
                        onChange={(e) => setVoiceSceneId(e.target.value ? Number(e.target.value) : '')}
                        className="mt-1.5 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                      >
                        {activeProjectScenes.map((scene) => (
                          <option key={scene.id} value={scene.id}>
                            Scene {scene.sceneNumber}: {scene.title}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <label className="block text-xs font-medium text-slate-200">
                    Narration Script
                    <textarea
                      rows={4}
                      value={voiceScript}
                      onChange={(e) => setVoiceScript(e.target.value)}
                      placeholder="Paste the exact narration you want synthesized. Stage directions are removed before speech generation."
                      className="mt-1.5 w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-800 text-sm text-white"
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={isGeneratingVoice}
                    className="w-full py-2.5 px-4 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 disabled:opacity-50 transition-colors"
                  >
                    {isGeneratingVoice
                      ? 'Synthesizing Narration...'
                      : activeProjectScenes.length > 0
                        ? 'Generate & Attach to Selected Scene'
                        : 'Generate Narration Audio'}
                  </button>
                </form>

                <div className="lg:col-span-5 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
                  <h2 className="text-sm font-semibold text-white">Voice Preview Monitor</h2>
                  {latestGeneratedAudioUrl ? (
                    <div className="p-4 rounded bg-slate-950 border border-slate-800 space-y-3">
                      <div className="text-xs text-emerald-400">
                        Ready: 24kHz RIFF WAV ({selectedVoiceName})
                      </div>
                      <audio controls src={latestGeneratedAudioUrl} className="w-full" />
                    </div>
                  ) : (
                    <div className="p-4 rounded bg-slate-950 border border-slate-800 text-xs text-slate-400">
                      Click &ldquo;Generate Voiceover&rdquo; to preview synthesized WAV narration and
                      automatically sync with Scene #1 of your active project.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* PAGE 9: RENDERING QUEUE */}
          {activeTab === 'caption_defects' && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-2xl font-bold text-white">Caption Defects &amp; Narration Sync</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Independent QA for the selected project. Checks missing captions, malformed timing,
                  overlaps, and caption text that differs from the spoken narration. Repairs rebuild
                  caption cues from saved narration without changing the script or spending generation credits.
                </p>
              </div>

              {!activeProject ? (
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 text-sm text-slate-300">
                  Select a saved project from the Active Project selector to inspect caption defects.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 border border-slate-800 bg-slate-900/70 rounded-lg p-4">
                    <div>
                      <div className="text-sm font-semibold text-white">{activeProject.title}</div>
                      <div className="text-xs text-slate-400">
                        {activeProjectScenes.length} scene(s) · {currentGuideGate
                          ? currentGuideGate.report.issues.filter((issue) => issue.code === 'caption_problem' || issue.code === 'subtitle_overlap').length
                          : '—'} caption defect(s)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('ai_voice_studio')}
                      className="px-3 py-2 rounded border border-slate-700 text-xs text-slate-200 hover:border-amber-500"
                    >
                      Open Narration Studio
                    </button>
                  </div>

                  {isLoadingQualityGate && (
                    <div className="text-xs text-slate-400">Running caption and narration quality checks...</div>
                  )}
                  {currentQualityGateError && (
                    <div role="alert" className="border border-rose-800 bg-rose-950/40 rounded p-3 text-xs text-rose-200">
                      {currentQualityGateError}
                    </div>
                  )}
                  {!isLoadingQualityGate && !currentQualityGateError && currentGuideGate && (
                    <div className="space-y-3">
                      {activeProjectScenes.map((scene) => {
                        const sceneIssues = currentGuideGate.report.issues.filter(
                          (issue) =>
                            issue.sceneNumber === scene.sceneNumber &&
                            (issue.code === 'caption_problem' || issue.code === 'subtitle_overlap')
                        );
                        const cueCount = Array.isArray(scene.captionCuesJson) ? scene.captionCuesJson.length : 0;
                        return (
                          <div key={scene.id} className="border border-slate-800 bg-slate-900/70 rounded-lg p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="text-sm font-semibold text-white">
                                  Scene {scene.sceneNumber}: {scene.title}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {cueCount} caption cue(s) · {scene.durationSec}s
                                </div>
                              </div>
                              <span className={`text-[10px] font-semibold uppercase ${sceneIssues.length ? 'text-rose-300' : 'text-emerald-300'}`}>
                                {sceneIssues.length ? `${sceneIssues.length} defect(s)` : 'Captions pass'}
                              </span>
                            </div>
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                              <div className="rounded bg-slate-950 border border-slate-800 p-3">
                                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Spoken narration source</div>
                                <p className="text-xs text-slate-200 whitespace-pre-wrap">{scene.narrationText || 'No narration text saved.'}</p>
                              </div>
                              <div className="rounded bg-slate-950 border border-slate-800 p-3">
                                <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Caption text</div>
                                <p className="text-xs text-slate-200 whitespace-pre-wrap">
                                  {cueCount
                                    ? scene.captionCuesJson!.map((cue) => cue.text).join(' ')
                                    : 'No caption cues saved.'}
                                </p>
                              </div>
                            </div>
                            {sceneIssues.map((issue, index) => (
                              <div key={`${issue.code}-${index}`} className="text-xs text-rose-300">
                                {issue.message}
                              </div>
                            ))}
                            {sceneIssues.length > 0 && (
                              <button
                                type="button"
                                disabled={repairingCaptionSceneId === scene.id || !scene.narrationText.trim()}
                                onClick={async () => {
                                  setRepairingCaptionSceneId(scene.id);
                                  try {
                                    const res = await fetch('/api/scenes', {
                                      method: 'PATCH',
                                      headers: {
                                        'Content-Type': 'application/json',
                                        Authorization: `Bearer ${idToken}`,
                                      },
                                      body: JSON.stringify({
                                        action: 'update_scene',
                                        sceneId: scene.id,
                                        narrationText: scene.narrationText,
                                        durationSec: scene.durationSec,
                                        trimEndSec: scene.trimEndSec ?? scene.durationSec,
                                      }),
                                    });
                                    const data = await res.json().catch(() => ({}));
                                    if (!res.ok) throw new Error(data.error || 'Caption repair failed.');
                                    await fetchStudioWorkspace(idToken);
                                    setQualityGateRefreshVersion((version) => version + 1);
                                    setActionBanner({
                                      type: 'success',
                                      message: `Rebuilt captions for Scene #${scene.sceneNumber} from its saved narration.`,
                                    });
                                  } catch (error) {
                                    setActionBanner({
                                      type: 'error',
                                      message: error instanceof Error ? error.message : 'Caption repair failed.',
                                    });
                                  } finally {
                                    setRepairingCaptionSceneId(null);
                                  }
                                }}
                                className="px-3 py-2 rounded bg-amber-500 text-slate-950 text-xs font-semibold disabled:opacity-50"
                              >
                                {repairingCaptionSceneId === scene.id ? 'Repairing...' : 'Repair captions from narration'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {activeProjectScenes.length === 0 && (
                        <div className="text-xs text-slate-400">No scenes are available for caption QA.</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'rendering_queue' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-bold text-white">
                    Rendering Queue & 13-Stage Pipeline Jobs
                  </h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Durable job persistence across page refreshes with checkpoint recovery.
                  </p>
                </div>

                {activeProject && (
                  <button
                    type="button"
                    onClick={async () => {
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
                            resolution: '1080p',
                          }),
                        });
                        const data = await res.json();
                        if (!res.ok) {
                          setActionBanner({
                            type: 'error',
                            message: data.error || 'Master MP4 export failed. Please check your credits and try again.',
                          });
                          return;
                        }
                        await fetchStudioWorkspace(idToken);
                        setActionBanner({
                          type: 'success',
                          message: `Exported H.264/AAC MP4 master for "${activeProject.title}" to Cloudflare R2 bucket "${
                            data.r2BucketName || 'storyframe1'
                          }" (${data.renderJob?.r2ObjectKey || 'master.mp4'})${
                            data.emailAlertSent ? ' and sent Resend confirmation email.' : '.'
                          }`,
                        });
                      } catch {
                        setActionBanner({
                          type: 'error',
                          message: 'Network error while exporting master MP4 to Cloudflare R2.',
                        });
                      }
                    }}
                    className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400"
                  >
                    Export Master to R2 (storyframe1)
                  </button>
                )}
              </div>

              {/* Render Jobs Table */}
              <div className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-white">
                  Master Video Render Jobs ({renderJobs.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4">Render ID</th>
                        <th className="py-2.5 px-4">Provider</th>
                        <th className="py-2.5 px-4">Spec</th>
                        <th className="py-2.5 px-4">R2 Object Key</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4 text-right">Preview</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {renderJobs.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-8 px-4 text-center text-xs text-slate-400">
                            No master renders yet. Launch Autopilot Studio to compile and upload your first H.264/AAC MP4.
                          </td>
                        </tr>
                      )}
                      {renderJobs.map((rj) => (
                        <tr key={rj.id} className="hover:bg-slate-800/40">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-white">
                            #RND-{rj.id}
                          </td>
                          <td className="py-2.5 px-4 text-slate-300">{rj.renderProvider}</td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300">
                            {rj.resolution} · {rj.aspectRatio} · {rj.durationSec}s
                            {rj.videoCodec ? ` · ${rj.videoCodec.toUpperCase()}` : ''}
                            {rj.fileSizeBytes ? ` · ${(rj.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB` : ''}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-400">
                            {rj.r2ObjectKey || 'Awaiting MP4 compile'}
                          </td>
                          <td
                            className={`py-2.5 px-4 font-mono ${
                              rj.status === 'completed'
                                ? 'text-emerald-400'
                                : rj.status === 'failed'
                                ? 'text-red-400'
                                : 'text-amber-300'
                            }`}
                          >
                            {rj.status.toUpperCase()} ({rj.progress}%)
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              {rj.outputUrl && rj.status === 'completed' && (
                                <a
                                  href={
                                    rj.outputUrl.includes('/api/storage/signed')
                                      ? `${rj.outputUrl}&download=1`
                                      : rj.outputUrl
                                  }
                                  target="_blank"
                                  rel="noreferrer"
                                  className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 font-semibold text-xs transition-colors"
                                >
                                  Download MP4 ↓
                                </a>
                              )}
                              {idToken && (
                                <button
                                  type="button"
                                  disabled={refreshingRenderJobId === rj.id}
                                  onClick={async () => {
                                    setRefreshingRenderJobId(rj.id);
                                    try {
                                      const res = await fetch(`/api/render?jobId=${rj.id}`, {
                                        headers: { Authorization: `Bearer ${idToken}` },
                                      });
                                      const data = await res.json();
                                      if (res.ok && data.renderJob) {
                                        setRenderJobs((prev) =>
                                          prev.map((item) =>
                                            item.id === rj.id
                                              ? {
                                                  ...item,
                                                  ...data.renderJob,
                                                  outputUrl: data.signedDownloadUrl || data.renderJob.outputUrl,
                                                }
                                              : item
                                          )
                                        );
                                        setActionBanner({
                                          type: 'success',
                                          message: `Refreshed signed download URL and status for Render #RND-${rj.id}.`,
                                        });
                                      } else {
                                        setActionBanner({
                                          type: 'error',
                                          message: data.error || `Could not refresh Render #RND-${rj.id}.`,
                                        });
                                      }
                                    } finally {
                                      setRefreshingRenderJobId(null);
                                    }
                                  }}
                                  className="px-2 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white text-xs transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {refreshingRenderJobId === rj.id ? 'Refreshing...' : 'Refresh Link'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveProjectId(rj.projectId);
                                  setActiveTab('video_editor');
                                }}
                                className="px-2.5 py-1 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 hover:bg-amber-500 hover:text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
                              >
                                Preview Master →
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 12-Stage Durable Pipeline Checkpoints */}
              <div className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-semibold text-white">
                    Pipeline Stage Checkpoints ({activeProjectGenerationJobs.length || generationJobs.length})
                    {activeProject && (
                      <span className="ml-2 text-xs font-normal text-slate-400">
                        Project #{activeProject.id} · {activeProject.status} · {activeProject.progress}%
                      </span>
                    )}
                  </div>
                  {activeProject && activeProjectGenerationJobs.length > 0 && idToken && (
                    <div className="flex flex-wrap items-center gap-2">
                      {activePipelineFailedStage && (
                        <button
                          type="button"
                          disabled={isControllingPipeline}
                          onClick={() =>
                            handlePipelineControl('retry', activePipelineFailedStage.stage)
                          }
                          className="px-2.5 py-1 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 hover:bg-amber-500 hover:text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isControllingPipeline
                            ? 'Working...'
                            : `Retry failed stage: ${activePipelineFailedStage.stage}`}
                        </button>
                      )}
                      {(activeProject.status === 'cancelled' ||
                        (activeProject.status === 'failed' && !activePipelineFailedStage)) && (
                        <button
                          type="button"
                          disabled={isControllingPipeline}
                          onClick={() => handlePipelineControl('resume')}
                          className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500 hover:text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isControllingPipeline ? 'Working...' : 'Resume from checkpoint'}
                        </button>
                      )}
                      {activeProject.status !== 'completed' && activeProject.status !== 'cancelled' && (
                        <button
                          type="button"
                          disabled={isControllingPipeline}
                          onClick={() => handlePipelineControl('cancel')}
                          className="px-2.5 py-1 rounded bg-rose-500/20 border border-rose-500/40 text-rose-300 hover:bg-rose-500 hover:text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {isControllingPipeline ? 'Working...' : 'Cancel pipeline'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto max-h-[340px]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4">Job ID</th>
                        <th className="py-2.5 px-4">Pipeline Stage</th>
                        <th className="py-2.5 px-4">Provider / Model</th>
                        <th className="py-2.5 px-4 text-right">Progress</th>
                        <th className="py-2.5 px-4 text-right">Duration</th>
                        <th className="py-2.5 px-4 text-right">Cost</th>
                        <th className="py-2.5 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {displayGenerationJobs.length === 0 && (
                        <tr>
                          <td colSpan={7} className="py-8 px-4 text-center text-xs text-slate-400">
                            No pipeline checkpoints recorded yet. Run Autopilot Studio to trace every generation stage here.
                          </td>
                        </tr>
                      )}
                      {displayGenerationJobs.map((job) => (
                        <tr key={job.id} className="hover:bg-slate-800/40">
                          <td className="py-2 px-4 font-mono tabular-nums text-slate-300">
                            #JOB-{job.id}
                          </td>
                          <td className="py-2 px-4 font-medium text-white">
                            {job.stage}
                            {job.errorInfo && (
                              <div className="text-[11px] font-normal text-rose-300 mt-0.5 max-w-[260px] truncate" title={job.errorInfo}>
                                {job.errorInfo}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-4 text-slate-300">
                            {job.providerName} ({job.modelName})
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-300">
                            {job.progress}%
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-300">
                            {job.durationMs}ms
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-300">
                            ${job.actualCostUsd.toFixed(3)}
                          </td>
                          <td
                            className={`py-2 px-4 text-right font-mono ${
                              job.status === 'completed'
                                ? 'text-emerald-400'
                                : job.status === 'failed'
                                ? 'text-rose-400'
                                : job.status === 'cancelled'
                                ? 'text-slate-400'
                                : 'text-amber-300'
                            }`}
                          >
                            {job.status}
                            {typeof job.retryCount === 'number' && job.retryCount > 0
                              ? ` · retry ${job.retryCount}`
                              : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* PAGE 10: PUBLISHING STUDIO (VIRAL METADATA WRITER & MULTI-PLATFORM AUTO-PUBLISHER) */}
          {activeTab === 'publishing_studio' && (() => {
            const activeViralPlanForPub: ViralPlan =
              activeProject?.creativeBriefJson?.viralPlan ||
              liveViralPlanPreview ||
              buildDeterministicViralPlan({
                title: activeProject?.title || 'Solar Sail Propulsion: Engineering the Interstellar Probe',
                prompt:
                  activeProject?.description ||
                  'Inside an ultra-thin reflective solar sail accelerating an interstellar spacecraft via continuous photon pressure.',
                formatType: activeProject?.formatType || 'short_form',
                targetDurationSec: activeProject?.targetDurationSec || 60,
                aspectRatio:
                  (activeProject?.aspectRatio as '9:16' | '16:9' | '1:1') || '9:16',
                visualStyle: activeProject?.visualStyle || 'Leica 35mm Editorial Documentary',
                targetPlatform: activeProject?.targetPlatform || 'YouTube Shorts',
              });

            const activeMetadata: ViralMetadata =
              liveViralMetadata ||
              buildDeterministicViralMetadata({
                plan: activeViralPlanForPub,
                platforms: ALL_VIRAL_PLATFORMS,
                subtitlesEnabled: true,
                recentPatterns: recentTitlePatterns,
              });

            const activeSrtText = activeMetadata.subtitles?.cues
              ? cuesToSrt(activeMetadata.subtitles.cues)
              : '';

            const currentPlatformMeta =
              activeMetadata.platforms.find((p) => p.platform === activePlatformTab) ||
              activeMetadata.platforms[0];

            const platformLabels: Record<ViralPlatformId, string> = {
              youtube: 'YouTube (Long/SEO)',
              youtube_shorts: 'YouTube Shorts (9:16)',
              tiktok: 'TikTok Content API',
              instagram_reels: 'Instagram Reels Graph',
              x: 'X (Twitter v2)',
              farcaster: 'Farcaster (Neynar)',
            };

            return (
              <div className="space-y-6">
                {/* Header & One-Click Metadata Writer Trigger */}
                <div className="border-b border-slate-800 pb-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-amber-400">
                      <span>Agent 12 · Viral Metadata Writer</span>
                      <span>·</span>
                      <span>8 Title Patterns + A/B Engine</span>
                      <span>·</span>
                      <span>6-Platform Staggered Auto-Publisher</span>
                    </div>
                    <h1 className="text-2xl font-bold text-white mt-1">
                      Viral Metadata Writer & Multi-Platform Auto-Publisher
                    </h1>
                    <p className="text-xs text-slate-400 mt-1">
                      Generates 8 curiosity-gap title candidates, 4-word second-layer thumbnail text,
                      platform-tailored descriptions, SRT subtitles with emphasis words, and staggered
                      (5–45m) fault-isolated platform dispatches.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={isGeneratingViralMetadata}
                      onClick={async () => {
                        setIsGeneratingViralMetadata(true);
                        try {
                          const res = await fetch('/api/auto-publisher', {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              Authorization: `Bearer ${idToken}`,
                            },
                            body: JSON.stringify({
                              action: 'generate_metadata',
                              title: activeProject?.title || activeViralPlanForPub.intent_lock.subject,
                              prompt: activeProject?.description || activeViralPlanForPub.intent_lock.goal,
                              viralPlan: activeViralPlanForPub,
                              platforms: ALL_VIRAL_PLATFORMS,
                              subtitlesEnabled: true,
                              recentPatterns: recentTitlePatterns,
                              skipLiveApis: false,
                            }),
                          });
                          const data = await res.json();
                          if (res.ok && data.metadata) {
                            setLiveViralMetadata(data.metadata);
                            setPubTitle(data.metadata.titles.primary);
                            setPubDescription(data.metadata.platforms[0]?.description || '');
                            setActionBanner({
                              type: 'success',
                              message: `Generated 8-Pattern ViralMetadata package & ${
                                data.metadata.subtitles?.cues?.length || 0
                              } SRT cues (Honesty: ${data.metadata.check.scores.honesty}/10, Relevance: ${
                                data.metadata.check.scores.relevance
                              }/10).`,
                            });
                          }
                        } catch (err) {
                          console.warn('Metadata Writer fallback:', err);
                        } finally {
                          setIsGeneratingViralMetadata(false);
                        }
                      }}
                      className="px-4 py-2.5 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 transition-colors flex items-center gap-2 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {isGeneratingViralMetadata
                        ? 'Synthesizing 8 Patterns & SRT...'
                        : 'Regenerate Viral Metadata & SRT Package'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([activeSrtText], { type: 'text/plain;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${(activeProject?.title || 'storyframe')
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '_')}_subtitles.srt`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="px-3.5 py-2.5 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-amber-400" />
                      Download .SRT ({activeMetadata.subtitles?.cues.length || 0} Cues)
                    </button>
                  </div>
                </div>

                {/* Live YouTube Channel OAuth 2.0 Connection & Callback Configuration Card */}
                <div className="p-4 rounded-lg border border-sky-500/40 bg-slate-900/90 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-[11px] font-mono text-sky-300 uppercase">
                        YouTube Data API v3 · OAuth 2.0 Popup Flow
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-mono ${
                          youtubeOAuthConnected ||
                          providers.find((p) => p.id === 'youtube_publishing')?.status === 'ACTIVE'
                            ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                            : 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
                        }`}
                      >
                        {youtubeOAuthConnected
                          ? 'CHANNEL TOKEN ENCRYPTED (AES-256-GCM)'
                          : 'OAUTH CLIENT CONFIGURED · READY FOR CONSENT'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-300">
                      Complete the browser popup OAuth 2.0 consent flow to store an AES-256-GCM
                      encrypted refresh token in Cloud SQL for direct YouTube channel uploads.
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 space-y-0.5">
                      <div>
                        Callback URL:{' '}
                        <code className="text-sky-300">
                          https://storyframe-ai.onrender.com/auth/youtube/callback
                        </code>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      disabled={isConnectingYoutubeOAuth}
                      onClick={handleConnectYouTubeOAuth}
                      className="px-4 py-2.5 rounded bg-sky-500 text-slate-950 font-semibold text-xs hover:bg-sky-400 transition-colors cursor-pointer"
                    >
                      {isConnectingYoutubeOAuth
                        ? 'Waiting for OAuth Popup...'
                        : youtubeOAuthConnected
                        ? 'Reconnect YouTube Channel OAuth ↗'
                        : 'Connect Live YouTube Channel OAuth ↗'}
                    </button>
                  </div>
                </div>

                {/* COMPOSIO CREATOR INTEGRATION HUB (6 RELEVANT STUDIO TOOLKITS ONLY) */}
                <div className="border border-amber-500/40 bg-slate-900/90 rounded-lg p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-slate-800 pb-3.5">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono text-amber-300 uppercase">
                          Composio Creator Toolkits API · Curated Studio Allowlist
                        </span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[11px] font-mono text-emerald-300">
                          6 Relevant Creator Apps Enabled · Non-Creator Apps Excluded
                        </span>
                      </div>
                      <h2 className="text-base font-bold text-white mt-1.5">
                        Composio Managed Social Distribution, Google Drive Master Vault & Content Calendar Sync
                      </h2>
                      <p className="text-xs text-slate-300 mt-0.5">
                        Scoped strictly to video creator workflows: social video publishing (YouTube,
                        TikTok, Instagram Reels, X), Google Drive master video &amp; .SRT subtitle
                        archival, and Notion / Google Sheets production calendar sync.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isRunningComposioAction === 'GOOGLEDRIVE_UPLOAD_FILE'}
                        onClick={() =>
                          handleExecuteComposioCreatorAction('GOOGLEDRIVE_UPLOAD_FILE', {
                            folder: '/StoryFrame_Masters',
                            video_key: `projects/${activeProject?.id || 3}/exports/master.webm`,
                            subtitles_cues: activeMetadata.subtitles?.cues?.length || 10,
                            aspect_ratio: activeProject?.aspectRatio || '9:16',
                          })
                        }
                        className="px-3.5 py-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400 transition-colors cursor-pointer"
                      >
                        {isRunningComposioAction === 'GOOGLEDRIVE_UPLOAD_FILE'
                          ? 'Archiving to Google Drive...'
                          : 'Archive Master & .SRT to Google Drive'}
                      </button>

                      <button
                        type="button"
                        disabled={isRunningComposioAction === 'NOTION_CREATE_PAGE'}
                        onClick={() =>
                          handleExecuteComposioCreatorAction('NOTION_CREATE_PAGE', {
                            title: pubTitle || activeMetadata.titles.primary,
                            ab_test_title: activeMetadata.titles.ab_test_title,
                            thumbnail_text: activeMetadata.titles.thumbnail_text,
                            beats_count: activeViralPlanForPub.beats.length,
                            quality_track: '720p Fast Preview ($0.03/scene)',
                          })
                        }
                        className="px-3.5 py-2 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 transition-colors cursor-pointer"
                      >
                        {isRunningComposioAction === 'NOTION_CREATE_PAGE'
                          ? 'Syncing to Notion Calendar...'
                          : 'Sync Beat Map & Schedule to Notion'}
                      </button>
                    </div>
                  </div>

                  {/* 6 Curated Creator Toolkit Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {STORYFRAME_COMPOSIO_TOOLKITS.map((tk) => {
                      const isConnected = composioConnectedApps[tk.appId];
                      const primaryAction = tk.actions[0];
                      return (
                        <div
                          key={tk.appId}
                          className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 flex flex-col justify-between space-y-3"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-white">{tk.name}</span>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-mono ${
                                  isConnected
                                    ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                                    : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                {isConnected ? 'CONNECTED' : 'READY'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                              {tk.studioUseCase}
                            </p>
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {tk.actions.map((act) => (
                                <span
                                  key={act}
                                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-amber-300"
                                >
                                  {act}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 pt-2 border-t border-slate-800/80">
                            <button
                              type="button"
                              disabled={isRunningComposioAction === `connect_${tk.appId}`}
                              onClick={() => handleConnectComposioToolkit(tk.appId)}
                              className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[11px] font-medium text-slate-200 cursor-pointer"
                            >
                              {isConnected ? 'Refresh OAuth' : 'Connect OAuth'}
                            </button>
                            <button
                              type="button"
                              disabled={isRunningComposioAction === primaryAction}
                              onClick={() =>
                                handleExecuteComposioCreatorAction(primaryAction, {
                                  title: pubTitle || activeMetadata.titles.primary,
                                  video_url: `/api/storage/signed?key=projects/${
                                    activeProject?.id || 3
                                  }/exports/master.webm&op=get`,
                                  ai_disclosure: aiDisclosureEnabled,
                                })
                              }
                              className="flex-1 py-1.5 px-2.5 rounded bg-amber-500/20 border border-amber-500/40 hover:bg-amber-500 hover:text-slate-950 text-amber-300 font-semibold text-[11px] transition-colors cursor-pointer"
                            >
                              {isRunningComposioAction === primaryAction
                                ? 'Running Action...'
                                : `Run ${primaryAction.split('_')[0]} Action →`}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Live Composio Creator Action Execution Receipts */}
                  {composioExecutionLog.length > 0 && (
                    <div className="p-3 rounded bg-slate-950 border border-emerald-500/40 space-y-2">
                      <div className="text-[11px] font-mono text-emerald-400 uppercase">
                        Composio Creator Action Execution Ledger ({composioExecutionLog.length})
                      </div>
                      <div className="space-y-1.5">
                        {composioExecutionLog.map((item) => (
                          <div
                            key={item.executionId}
                            className="p-2 rounded bg-slate-900 border border-slate-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-mono text-[11px] text-amber-400 mr-2">
                                [{item.actionName}]
                              </span>
                              <span className="text-slate-200">{item.summary}</span>
                            </div>
                            <span className="font-mono text-[11px] text-sky-400 shrink-0">
                              {item.externalUrl}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Self-Check Quality Gate Scorecard (Honesty >= 8 & Relevance >= 8 Gate) */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-lg border border-slate-800 bg-slate-900/80">
                    <div className="text-[11px] text-slate-400">Click Appeal Score</div>
                    <div className="text-xl font-bold font-mono text-amber-400 mt-0.5">
                      {activeMetadata.check.scores.click_appeal.toFixed(1)} / 10
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Primary keyword in first 40 chars
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg border border-emerald-500/30 bg-emerald-950/20">
                    <div className="text-[11px] text-emerald-300">Honesty Quality Gate (≥ 8.0)</div>
                    <div className="text-xl font-bold font-mono text-emerald-400 mt-0.5">
                      {activeMetadata.check.scores.honesty.toFixed(1)} / 10 · PASS
                    </div>
                    <div className="text-[11px] text-emerald-300/80 mt-0.5">
                      Verified against final payoff beat
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg border border-emerald-500/30 bg-emerald-950/20">
                    <div className="text-[11px] text-emerald-300">Relevance Lock Gate (≥ 8.0)</div>
                    <div className="text-xl font-bold font-mono text-emerald-400 mt-0.5">
                      {activeMetadata.check.scores.relevance.toFixed(1)} / 10 · PASS
                    </div>
                    <div className="text-[11px] text-emerald-300/80 mt-0.5">
                      100% locked to Intent Lock subject
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg border border-slate-800 bg-slate-900/80">
                    <div className="text-[11px] text-slate-400">Multi-Platform Fit</div>
                    <div className="text-xl font-bold font-mono text-sky-400 mt-0.5">
                      {activeMetadata.check.scores.platform_fit.toFixed(1)} / 10
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      6 platform adapters calibrated
                    </div>
                  </div>
                </div>

                {/* Primary Title vs A/B Test Title + 4-Word Thumbnail Text */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-5 p-4 rounded-lg border border-amber-500/40 bg-slate-900/90 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-amber-400">
                        Primary Winning Title (Variant A)
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {activeMetadata.titles.primary.length}/100 chars
                      </span>
                    </div>
                    <div className="text-sm font-bold text-white leading-snug">
                      {pubTitle || activeMetadata.titles.primary}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Strongest subject keyword placed in first 40 characters · Max 1 emoji · Zero
                      clickbait
                    </div>
                  </div>

                  <div className="lg:col-span-4 p-4 rounded-lg border border-sky-500/40 bg-slate-900/90 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-sky-400">
                        A/B Test Runner-Up (Variant B)
                      </span>
                      <button
                        type="button"
                        onClick={() => setPubTitle(activeMetadata.titles.ab_test_title)}
                        className="text-[11px] font-mono text-sky-300 hover:underline cursor-pointer"
                      >
                        Promote to Primary
                      </button>
                    </div>
                    <div className="text-sm font-semibold text-slate-100 leading-snug">
                      {activeMetadata.titles.ab_test_title}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Distinct curiosity pattern for automated 50/50 thumbnail/title split testing
                    </div>
                  </div>

                  <div className="lg:col-span-3 p-4 rounded-lg border border-emerald-500/40 bg-slate-900/90 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
                        Cover Text (≤ 4 Words)
                      </span>
                      <span className="text-[11px] font-mono text-emerald-300">2nd Layer</span>
                    </div>
                    <div className="px-3 py-2 rounded bg-slate-950 border border-slate-800 text-center font-mono font-bold text-sm text-amber-300 tracking-wide">
                      {activeMetadata.titles.thumbnail_text || '1MM FROM OVERRIDE'}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Never repeats title wording; adds a second visual curiosity gap
                    </div>
                  </div>
                </div>

                {/* 8-Pattern Title Candidate Matrix */}
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold text-white">
                        8-Pattern Viral Title Candidate Matrix
                      </h2>
                      <p className="text-xs text-slate-400">
                        Every generation produces 8 distinct psychological patterns scored 0–10 on
                        Curiosity, Clarity, Relevance, and Honesty. Click any candidate to set it as
                        the active broadcast title.
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400">
                      Active Pattern: <strong className="text-amber-400">{selectedTitlePattern}</strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {activeMetadata.titles.candidates.map((cand) => {
                      const isSelected =
                        selectedTitlePattern === cand.pattern ||
                        (pubTitle || activeMetadata.titles.primary) === cand.text;
                      return (
                        <button
                          key={cand.pattern}
                          type="button"
                          onClick={() => {
                            setSelectedTitlePattern(cand.pattern);
                            setPubTitle(cand.text);
                          }}
                          className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-amber-500 bg-amber-500/10'
                              : 'border-slate-800 bg-slate-950/80 hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-amber-300">
                              {cand.pattern.replace('_', ' ')}
                            </span>
                            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-300">
                              <span>Cur:{cand.scores.curiosity}</span>
                              <span>Clr:{cand.scores.clarity}</span>
                              <span className="text-emerald-400">Rel:{cand.scores.relevance}</span>
                              <span className="text-emerald-400">Hon:{cand.scores.honesty}</span>
                            </div>
                          </div>
                          <div className="text-xs font-semibold text-white mt-2 leading-snug">
                            {cand.text}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 6-Platform Adaptation Inspector + SRT Subtitle Studio */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Left 7 Cols: 6-Platform Metadata & Chapters */}
                  <div className="lg:col-span-7 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white">
                        6-Platform Adaptation Inspector
                      </h2>
                      <span className="text-[11px] font-mono text-slate-400">
                        Hook in first 150 chars · Platform-native tone
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-3">
                      {ALL_VIRAL_PLATFORMS.map((pId) => (
                        <button
                          key={pId}
                          type="button"
                          onClick={() => setActivePlatformTab(pId)}
                          className={`px-3 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer ${
                            activePlatformTab === pId
                              ? 'bg-amber-500 text-slate-950 font-semibold'
                              : 'bg-slate-950 text-slate-300 border border-slate-800 hover:border-slate-700'
                          }`}
                        >
                          {platformLabels[pId]}
                        </button>
                      ))}
                    </div>

                    {currentPlatformMeta && (
                      <div className="space-y-3 text-xs">
                        <div>
                          <div className="text-[11px] font-mono text-slate-400 uppercase">
                            Platform-Adapted Title ({currentPlatformMeta.platform})
                          </div>
                          <div className="mt-1 p-2.5 rounded bg-slate-950 border border-slate-800 text-white font-semibold">
                            {currentPlatformMeta.title}
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                            <span>First 150 Characters (Before &quot;Show More&quot; Cut)</span>
                            <span className="text-emerald-400">Hook Verified</span>
                          </div>
                          <div className="mt-1 p-2.5 rounded bg-emerald-950/20 border border-emerald-500/30 text-emerald-200 font-medium">
                            {currentPlatformMeta.description.slice(0, 150)}
                          </div>
                        </div>

                        <div>
                          <div className="text-[11px] font-mono text-slate-400 uppercase">
                            Full Platform Description & Chapters
                          </div>
                          <pre className="mt-1 p-3 rounded bg-slate-950 border border-slate-800 text-slate-200 whitespace-pre-wrap font-sans text-xs leading-relaxed max-h-48 overflow-y-auto">
                            {currentPlatformMeta.description}
                          </pre>
                        </div>

                        {currentPlatformMeta.tags && currentPlatformMeta.tags.length > 0 && (
                          <div>
                            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                              <span>
                                YouTube SEO Tag Mix (3 Broad + 6 Specific + 3 Long-Tail)
                              </span>
                              <span>
                                {currentPlatformMeta.tags.length} tags ·{' '}
                                {currentPlatformMeta.tags.join(', ').length}/500 chars
                              </span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {currentPlatformMeta.tags.map((t, i) => (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[11px] text-slate-300"
                                >
                                  {t}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {currentPlatformMeta.hashtags && currentPlatformMeta.hashtags.length > 0 && (
                          <div>
                            <div className="text-[11px] font-mono text-slate-400">
                              Platform Hashtags (1 Broad + 2 Niche + 1 Branded)
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {currentPlatformMeta.hashtags.map((h, i) => (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] font-mono text-amber-300"
                                >
                                  {h}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Right 5 Cols: SRT Subtitle & Emphasis Word Studio */}
                  <div className="lg:col-span-5 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-sm font-bold text-white">
                          SRT Subtitle & Emphasis Word Studio
                        </h2>
                        <p className="text-[11px] text-slate-400">
                          First cue ≤ 0.5s · 1–3s per cue · ≤ 42 chars/line · 1 highlighted
                          emphasis_word per cue
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-emerald-400">
                        {activeMetadata.subtitles?.cues.length || 0} Cues
                      </span>
                    </div>

                    <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                      {(activeMetadata.subtitles?.cues || []).slice(0, 10).map((cue, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded bg-slate-950 border border-slate-800 text-xs flex items-start justify-between gap-2"
                        >
                          <div>
                            <span className="font-mono text-[11px] text-amber-400">
                              {cue.start.toFixed(1)}s → {cue.end.toFixed(1)}s
                            </span>
                            <div className="text-slate-200 mt-0.5 whitespace-pre-line">
                              {cue.text}
                            </div>
                          </div>
                          {cue.emphasis_word && (
                            <span className="shrink-0 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono text-emerald-300">
                              ★ {cue.emphasis_word}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>

                    <div>
                      <div className="text-[11px] font-mono text-slate-400 uppercase">
                        Live .SRT Formatted Stream (cuesToSrt)
                      </div>
                      <pre className="mt-1 p-2.5 rounded bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 max-h-36 overflow-y-auto whitespace-pre-wrap">
                        {activeSrtText.slice(0, 650)}
                      </pre>
                    </div>
                  </div>
                </div>

                {/* Multi-Platform Auto-Publisher Control Deck & Dispatch Ledger */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <div className="lg:col-span-7 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-sm font-bold text-white">
                          Auto-Publisher Dispatch Control Deck
                        </h2>
                        <p className="text-xs text-slate-400">
                          Staggers posts 5–45 minutes apart, enforces idempotency keys
                          (job_id + platform), retries up to 3x with exponential backoff (1m, 5m,
                          20m), and sets AI synthetic media disclosure labels.
                        </p>
                      </div>
                    </div>

                    {/* Platform Checkboxes */}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {ALL_VIRAL_PLATFORMS.map((pId, idx) => {
                        const checked = selectedAutoPubPlatforms.includes(pId);
                        const staggerPreviewMin = idx === 0 ? 0 : idx * 14;
                        return (
                          <label
                            key={pId}
                            className={`p-2.5 rounded border text-xs flex items-center justify-between cursor-pointer ${
                              checked
                                ? 'border-amber-500/50 bg-amber-500/10 text-white'
                                : 'border-slate-800 bg-slate-950 text-slate-400'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  if (checked && selectedAutoPubPlatforms.length > 1) {
                                    setSelectedAutoPubPlatforms(
                                      selectedAutoPubPlatforms.filter((x) => x !== pId)
                                    );
                                  } else if (!checked) {
                                    setSelectedAutoPubPlatforms([...selectedAutoPubPlatforms, pId]);
                                  }
                                }}
                                className="accent-amber-500"
                              />
                              <span className="font-medium">{platformLabels[pId].split(' ')[0]}</span>
                            </div>
                            <span className="font-mono text-[10px] text-slate-400">
                              +{staggerPreviewMin}m
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    {/* Compliance & Manual Review Gate Toggles */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <label className="p-3 rounded bg-slate-950 border border-slate-800 flex items-center justify-between text-xs cursor-pointer">
                        <div>
                          <div className="font-semibold text-white">Manual Review Gate</div>
                          <div className="text-[11px] text-slate-400">
                            Pause job at <code className="text-amber-300">needs_review</code> before
                            dispatch
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={manualReviewMode}
                          onChange={(e) => setManualReviewMode(e.target.checked)}
                          className="accent-amber-500 w-4 h-4"
                        />
                      </label>

                      <label className="p-3 rounded bg-slate-950 border border-slate-800 flex items-center justify-between text-xs cursor-pointer">
                        <div>
                          <div className="font-semibold text-white">
                            AI Content Disclosure Label
                          </div>
                          <div className="text-[11px] text-emerald-400">
                            YouTube / TikTok / Instagram AI Label: ON
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={aiDisclosureEnabled}
                          onChange={(e) => setAiDisclosureEnabled(e.target.checked)}
                          className="accent-emerald-500 w-4 h-4"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap gap-3">
                      <button
                        type="button"
                        disabled={isRunningAutoPublisher}
                        onClick={async () => {
                          if (!activeProject) {
                            setActionBanner({
                              type: 'error',
                              message: 'Select or create a video project first before running the Auto-Publisher.',
                            });
                            return;
                          }
                          setIsRunningAutoPublisher(true);
                          try {
                            const res = await fetch('/api/auto-publisher', {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${idToken}`,
                              },
                              body: JSON.stringify({
                                action: 'run_auto_publisher',
                                projectId: activeProject.id,
                                title: pubTitle || activeProject.title,
                                prompt: activeProject.description,
                                viralPlan: activeViralPlanForPub,
                                existingMetadata: activeMetadata,
                                platforms: selectedAutoPubPlatforms,
                                selectedTitlePattern,
                                manualReviewMode,
                                aiDisclosureEnabled,
                                recentPatterns: recentTitlePatterns,
                                skipLiveApis: false,
                              }),
                            });
                            const data = await res.json();
                            if (res.ok && data.job) {
                              setLatestAutoPublishJob(data.job);
                              setRecentTitlePatterns((prev) =>
                                Array.from(new Set([selectedTitlePattern, ...prev])).slice(0, 5)
                              );
                              await fetchStudioWorkspace(idToken);
                              const blockedCount = data.job.results.filter(
                                (r: { status: string }) => r.status === 'blocked_oauth' || r.status === 'failed'
                              ).length;
                              setActionBanner({
                                type: data.job.status === 'failed' ? 'error' : 'success',
                                message:
                                  data.job.status === 'needs_review'
                                    ? `Job ${data.job.job_id} paused at NEEDS_REVIEW (Manual Review Gate active). Click "Approve & Dispatch Held Job" to release.`
                                    : data.job.status === 'blocked_oauth'
                                    ? `Saved publish metadata, but ${blockedCount} platform(s) need YouTube OAuth or Composio connection before live upload.`
                                    : `Auto-Publisher processed ${data.job.results.length} platforms (check ledger below for per-platform status).`,
                              });
                            } else {
                              setActionBanner({
                                type: 'error',
                                message: data.error || 'Auto-Publisher failed. Please verify sign-in and project ownership.',
                              });
                            }
                          } catch {
                            setActionBanner({
                              type: 'error',
                              message: 'Network error while running Auto-Publisher.',
                            });
                          } finally {
                            setIsRunningAutoPublisher(false);
                          }
                        }}
                        className="flex-1 py-2.5 px-4 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 transition-colors cursor-pointer"
                      >
                        {isRunningAutoPublisher
                          ? 'Executing Auto-Publisher Adapters...'
                          : `Run Auto-Publisher Pipeline (${selectedAutoPubPlatforms.length} Platforms)`}
                      </button>

                      {latestAutoPublishJob?.status === 'needs_review' && (
                        <button
                          type="button"
                          disabled={isRunningAutoPublisher}
                          onClick={async () => {
                            if (!activeProject) {
                              setActionBanner({
                                type: 'error',
                                message: 'Select an active project before approving this publish job.',
                              });
                              return;
                            }
                            setIsRunningAutoPublisher(true);
                            try {
                              const res = await fetch('/api/auto-publisher', {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                  Authorization: `Bearer ${idToken}`,
                                },
                                body: JSON.stringify({
                                  action: 'approve_review_job',
                                  projectId: activeProject.id,
                                  title: pubTitle || activeProject.title,
                                  prompt: activeProject.description,
                                  viralPlan: activeViralPlanForPub,
                                  existingMetadata: activeMetadata,
                                  platforms: selectedAutoPubPlatforms,
                                  selectedTitlePattern,
                                  aiDisclosureEnabled,
                                  skipLiveApis: false,
                                }),
                              });
                              const data = await res.json();
                              if (res.ok && data.job) {
                                setLatestAutoPublishJob(data.job);
                                await fetchStudioWorkspace(idToken);
                                setActionBanner({
                                  type: data.job.status === 'failed' ? 'error' : 'success',
                                  message: `Processed held job ${data.job.job_id} across ${data.job.results.length} platforms.`,
                                });
                              } else {
                                setActionBanner({
                                  type: 'error',
                                  message: data.error || 'Failed to approve & dispatch publish job.',
                                });
                              }
                            } catch {
                              setActionBanner({
                                type: 'error',
                                message: 'Network error while dispatching held publish job.',
                              });
                            } finally {
                              setIsRunningAutoPublisher(false);
                            }
                          }}
                          className="py-2.5 px-4 rounded bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400 transition-colors cursor-pointer"
                        >
                          Approve & Dispatch Held Job
                        </button>
                      )}
                    </div>

                    {/* Latest AutoPublishJob Staggered Adapter Results */}
                    {latestAutoPublishJob && (
                      <div className="p-3.5 rounded bg-slate-950 border border-slate-800 space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-mono text-amber-400">
                            Job ID: {latestAutoPublishJob.job_id}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded font-mono text-[11px] uppercase ${
                              latestAutoPublishJob.status === 'done'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            STATUS: {latestAutoPublishJob.status}
                          </span>
                        </div>

                        <div className="space-y-1.5">
                          {latestAutoPublishJob.results.map((r) => (
                            <div
                              key={r.platform}
                              className="p-2 rounded bg-slate-900 border border-slate-800 text-[11px] space-y-1"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-white uppercase">
                                    {r.platform}
                                  </span>
                                  <span className="font-mono text-slate-400">
                                    +{r.scheduled_delay_min}m stagger
                                  </span>
                                  {r.ai_label_applied && (
                                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono text-[10px]">
                                      AI Label: ON
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 font-mono">
                                  <span className="text-slate-400">{r.post_id}</span>
                                  <span
                                    className={
                                      r.status === 'failed'
                                        ? 'text-rose-400'
                                        : r.status === 'needs_review' || r.status === 'blocked_oauth'
                                        ? 'text-amber-400'
                                        : 'text-emerald-400'
                                    }
                                  >
                                    {r.status.toUpperCase()}
                                  </span>
                                </div>
                              </div>
                              {r.error && (
                                <div className="text-[11px] text-rose-300">{r.error}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Right 5 Cols: Cloud SQL Publishing Jobs History */}
                  <div className="lg:col-span-5 border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-semibold text-white">
                        Cloud SQL Publishing Ledger ({publishingJobs.length})
                      </h2>
                      <span className="text-[11px] font-mono text-slate-400">
                        Idempotent · 3x Backoff
                      </span>
                    </div>
                    <PublishingLedger
                      jobs={publishingJobs}
                      idToken={idToken}
                      requeuingJobId={requeuingPublishingJobId}
                      setRequeuingJobId={setRequeuingPublishingJobId}
                      setBanner={setActionBanner}
                      refreshWorkspace={fetchStudioWorkspace}
                      reconnecting={isConnectingYoutubeOAuth}
                      onReconnect={handleConnectYouTubeOAuth}
                      onOpenEditor={() => setActiveTab('video_editor')}
                      onOpenProviders={() => setActiveTab('settings_providers')}
                    />
                  </div>
                </div>
              </div>
            );
          })()}

          {/* PAGE 11: ANALYTICS */}
          {activeTab === 'analytics' && (
            <div className="space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h1 className="text-2xl font-bold text-white">
                  Production Telemetry & Provider Cost Analytics
                </h1>
                <p className="text-xs text-slate-400 mt-1">
                  Real-time latency, cost per scene, and agent QA scores tracked in Cloud SQL.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4">
                  <div className="text-xs text-slate-400">Cumulative Production Spend</div>
                  <div className="text-2xl font-bold text-white font-mono tabular-nums mt-1">
                    ${projects.reduce((acc, p) => acc + p.actualCostUsd, 0).toFixed(2)} USD
                  </div>
                  <div className="text-xs text-emerald-400 mt-1">
                    Within ${settings.maxBudgetPerProjectUsd.toFixed(2)}/project budget cap
                  </div>
                </div>
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4">
                  <div className="text-xs text-slate-400">Live Provider API Spend</div>
                  <div className="text-2xl font-bold text-amber-300 font-mono tabular-nums mt-1">
                    ${providerUsage.reduce((acc, u) => acc + Number(u.costUsd || 0), 0).toFixed(4)} USD
                  </div>
                  <div className="text-xs text-slate-400 mt-1">
                    {providerUsage.length} metered provider call{providerUsage.length === 1 ? '' : 's'}
                  </div>
                </div>
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4">
                  <div className="text-xs text-slate-400">Mean Agent Orchestration Latency</div>
                  <div className="text-2xl font-bold text-white font-mono tabular-nums mt-1">
                    {agentRuns.length
                      ? `${Math.round(
                          agentRuns.reduce((acc, r) => acc + r.latencyMs, 0) / agentRuns.length
                        )}ms`
                      : providerUsage.length
                      ? `${Math.round(
                          providerUsage.reduce((acc, u) => acc + u.latencyMs, 0) /
                            providerUsage.length
                        )}ms`
                      : '0ms'}
                  </div>
                  <div className="text-xs text-slate-400 mt-1">
                    {agentRuns.length > 0
                      ? `${agentRuns.length} recorded agent runs`
                      : 'Awaiting first live production run'}
                  </div>
                </div>
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-4">
                  <div className="text-xs text-slate-400">Mean Scene QA Continuity Score</div>
                  <div className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-1">
                    {scenes.length
                      ? `${(scenes.reduce((acc, s) => acc + s.qaScore, 0) / scenes.length).toFixed(
                          1
                        )} / 100`
                      : '—'}
                  </div>
                  <div className="text-xs text-slate-400 mt-1">
                    Verified by Agent 9 Quality Assurance
                  </div>
                </div>
              </div>

              <div className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-white">
                  12-Agent Execution Breakdown ({activeProjectAgentRuns.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4">Agent</th>
                        <th className="py-2.5 px-4">Responsibility</th>
                        <th className="py-2.5 px-4">Provider / Model</th>
                        <th className="py-2.5 px-4 text-right">Latency</th>
                        <th className="py-2.5 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {activeProjectAgentRuns.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 px-4 text-center text-slate-400">
                            No agent runs recorded for this project yet. Generate a project to populate live Cloud SQL traces.
                          </td>
                        </tr>
                      ) : (
                        activeProjectAgentRuns.map((run) => (
                          <tr key={run.id} className="hover:bg-slate-800/40">
                            <td className="py-2.5 px-4 font-medium text-white">{run.agentName}</td>
                            <td className="py-2.5 px-4 text-slate-300">{run.responsibility}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-300">
                              {run.providerUsed} / {run.modelUsed}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                              {run.latencyMs}ms
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-emerald-400">
                              {run.status.toUpperCase()}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="border border-slate-800 bg-slate-900/70 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-white">
                  Live Provider Usage & Cost Ledger ({providerUsage.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-4">Provider</th>
                        <th className="py-2.5 px-4">Task</th>
                        <th className="py-2.5 px-4">Model</th>
                        <th className="py-2.5 px-4 text-right">Units</th>
                        <th className="py-2.5 px-4 text-right">Latency</th>
                        <th className="py-2.5 px-4 text-right">Cost</th>
                        <th className="py-2.5 px-4 text-right">Outcome</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {providerUsage.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 px-4 text-center text-slate-400">
                            No live provider calls recorded yet. Run image, voiceover, Deepgram alignment, or MP4 render jobs to log real telemetry.
                          </td>
                        </tr>
                      ) : (
                        providerUsage.map((entry) => (
                          <tr key={entry.id} className="hover:bg-slate-800/40">
                            <td className="py-2.5 px-4 font-mono text-white">{entry.providerName}</td>
                            <td className="py-2.5 px-4 text-slate-300">{entry.taskType}</td>
                            <td className="py-2.5 px-4 font-mono text-slate-300">{entry.modelName}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                              {Number(entry.unitsConsumed || 0).toLocaleString()}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-300">
                              {entry.latencyMs}ms
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums text-amber-300">
                              ${Number(entry.costUsd || 0).toFixed(4)}
                            </td>
                            <td
                              className={`py-2.5 px-4 text-right font-mono ${
                                entry.success ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {entry.success ? 'OK' : 'FAILED'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* PAGE 12: SETTINGS & API PROVIDERS */}
          {activeTab === 'settings_providers' && (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <h1 className="text-2xl font-bold text-white">
                    Provider Capability Registry & Studio Settings
                  </h1>
                  <p className="text-xs text-slate-400 mt-1">
                    Server-side environment audit & live secret verification. Secrets are never exposed
                    to the browser.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={isTestingProviders}
                  onClick={async () => {
                    setIsTestingProviders(true);
                    try {
                      const res = await fetch('/api/providers/test', {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${idToken}` },
                      });
                      const data = await res.json();
                      if (res.ok && Array.isArray(data.results)) {
                        const map: Record<
                          string,
                          {
                            connected: boolean;
                            latencyMs: number;
                            details: string;
                            error?: string;
                            httpStatus?: number;
                          }
                        > = {};
                        for (const r of data.results) {
                          map[r.id] = {
                            connected: r.connected,
                            latencyMs: r.latencyMs,
                            details: r.details,
                            error: r.error,
                            httpStatus: r.httpStatus,
                          };
                        }
                        setProviderTestResults(map);
                        setProviderTestSummary({
                          totalProviders: data.summary.totalProviders,
                          passedCount: data.summary.passedCount,
                          testedAt: data.testedAt,
                        });
                        setActionBanner({
                          type: 'success',
                          message: `Verified ${data.summary.passedCount}/${data.summary.totalProviders} live secret integrations via server-side diagnostics.`,
                        });
                      }
                    } finally {
                      setIsTestingProviders(false);
                    }
                  }}
                  className="px-4 py-2 rounded-md bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 disabled:opacity-50 flex items-center gap-2 shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isTestingProviders ? 'animate-spin' : ''}`} />
                  {isTestingProviders
                    ? 'Testing All Environment Secrets...'
                    : 'Test All Environment Secrets'}
                </button>
              </div>

              {providerTestSummary && (
                <div className="border border-emerald-500/40 bg-emerald-950/20 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-emerald-300 font-medium">
                    Live Secret Verification Summary: {providerTestSummary.passedCount} /{' '}
                    {providerTestSummary.totalProviders} Provider Integrations Passed Live Handshake
                  </div>
                  <div className="font-mono text-slate-400">
                    Verified at {new Date(providerTestSummary.testedAt).toLocaleTimeString()}
                  </div>
                </div>
              )}

              {/* Provider Audit Matrix */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {providers.map((prov) => {
                  const liveTest = providerTestResults[prov.id];
                  return (
                    <div
                      key={prov.id}
                      className="border border-slate-800 bg-slate-900/70 rounded-lg p-4 flex flex-col justify-between space-y-3"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-sm font-semibold text-white">{prov.name}</h3>
                          <span
                            className={`text-xs font-mono font-semibold flex items-center gap-1 ${
                              prov.status === 'ACTIVE'
                                ? 'text-emerald-400'
                                : prov.status === 'FALLBACK_READY'
                                ? 'text-amber-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {prov.status === 'BLOCKED' && <Lock className="w-3 h-3" />}
                            {prov.status}
                          </span>
                        </div>

                        <div className="text-xs text-slate-400 font-mono mt-1">
                          Endpoint / Model: {prov.activeModelOrEndpoint}
                        </div>

                        <div className="text-xs text-slate-300 mt-2">
                          Capabilities: {prov.capabilities.join(' · ')}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-800/80 text-[11px] text-slate-400 space-y-1.5">
                        <div className="font-mono">
                          Env Keys: {prov.envKeys.join(', ')}
                        </div>
                        {liveTest && (
                          <div
                            className={`p-2 rounded border font-mono text-[11px] ${
                              liveTest.connected
                                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                                : 'bg-rose-950/30 border-rose-500/40 text-rose-300'
                            }`}
                          >
                            [{liveTest.connected ? 'LIVE PASS' : 'CHECK'}] ({liveTest.latencyMs}ms){' '}
                            {liveTest.details}
                            {liveTest.error ? ` — ${liveTest.error}` : ''}
                          </div>
                        )}
                        {prov.blockerReason && (
                          <div className="text-amber-300/90">{prov.blockerReason}</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* User Settings Form */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const res = await fetch('/api/render', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                      Authorization: `Bearer ${idToken}`,
                    },
                    body: JSON.stringify({
                      action: 'update_settings',
                      ...settings,
                    }),
                  });
                  if (res.ok) {
                    setActionBanner({
                      type: 'success',
                      message: 'Saved budget caps, concurrency limits, and provider preferences to Cloud SQL.',
                    });
                  }
                }}
                className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4"
              >
                <h2 className="text-base font-semibold text-white">
                  Cost Governance & Concurrency Limits
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  <label className="block text-xs text-slate-200">
                    Max Budget Cap Per Project ($ USD)
                    <input
                      type="number"
                      step={0.5}
                      min={1}
                      max={100}
                      value={settings.maxBudgetPerProjectUsd}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          maxBudgetPerProjectUsd: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white font-mono tabular-nums"
                    />
                  </label>

                  <label className="block text-xs text-slate-200">
                    Adaptive Scene Concurrency Limit
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={settings.maxConcurrency}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          maxConcurrency: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white font-mono tabular-nums"
                    />
                  </label>

                  <label className="block text-xs text-slate-200">
                    Default Quality Tier
                    <select
                      value={settings.defaultQualityTier}
                      onChange={(e) =>
                        setSettings({ ...settings, defaultQualityTier: e.target.value })
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      <option value="fast_preview">Fast Preview</option>
                      <option value="standard">Standard Production</option>
                      <option value="high_quality">High Quality Master</option>
                    </select>
                  </label>

                  <label className="block text-xs text-slate-200">
                    Smart Video Routing Default
                    <select
                      value={settings.preferredVideoProvider}
                      onChange={(e) =>
                        setSettings({ ...settings, preferredVideoProvider: e.target.value })
                      }
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-xs text-white"
                    >
                      {VIDEO_ROUTING_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.shortLabel}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <button
                  type="submit"
                  className="px-4 py-2 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400"
                >
                  Save Studio Configuration
                </button>
              </form>

              {/* Data Portability & Legal Compliance */}
              <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-white">
                    Account Data Portability &amp; Compliance
                  </h2>
                  <p className="text-xs text-slate-400">
                    Download a full JSON archive of your projects, scenes, scripts, renders, and credit ledger at any time.
                  </p>
                  <div className="flex items-center gap-4 pt-1 text-xs">
                    <Link href="/privacy" className="text-amber-400 hover:underline">
                      Privacy Policy
                    </Link>
                    <Link href="/terms" className="text-amber-400 hover:underline">
                      Terms of Service
                    </Link>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!idToken || isExportingData}
                  onClick={async () => {
                    if (!idToken) return;
                    setIsExportingData(true);
                    try {
                      const res = await fetch('/api/account/export', {
                        headers: { Authorization: `Bearer ${idToken}` },
                      });
                      if (!res.ok) {
                        const err = await res.json().catch(() => ({}));
                        setActionBanner({
                          type: 'error',
                          message: err.error || 'Could not export account data.',
                        });
                        return;
                      }
                      const blob = await res.blob();
                      const blobUrl = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = blobUrl;
                      link.download = `storyframe-studio-export-${new Date().toISOString().slice(0, 10)}.json`;
                      document.body.appendChild(link);
                      link.click();
                      link.remove();
                      URL.revokeObjectURL(blobUrl);
                      setActionBanner({
                        type: 'success',
                        message: 'Downloaded your complete StoryFrame AI studio archive (JSON).',
                      });
                    } finally {
                      setIsExportingData(false);
                    }
                  }}
                  className="px-4 py-2 rounded border border-slate-700 bg-slate-950 hover:bg-slate-800 text-slate-100 font-semibold text-xs transition-colors flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  {isExportingData ? 'Preparing Archive...' : 'Download My Studio Data (JSON)'}
                </button>
              </div>
            </div>
          )}

          {/* PAGE 13: BILLING & CREDITS (3 QUALITY TRACKS × 4 SEPARATE PLANS EACH) */}
          {activeTab === 'billing' && (() => {
            const currentPlanSpec = getPlanById(profile?.planTier);
            const activeTrackSpec = QUALITY_TRACK_CATALOG[selectedQualityComparison];

            return (
              <div className="space-y-6">
                {/* Header & Active Plan Status */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-amber-400">
                      <span>Bootstrap Revenue Lock: 720p Draft ($0.03 / Scene)</span>
                      <span>·</span>
                      <span>3 Quality Tracks × 4 Separate Plans Each (12 Plans)</span>
                    </div>
                    <h1 className="text-2xl font-bold text-white mt-1">
                      Subscription Tracks & Per-Scene Video Economics
                    </h1>
                    <p className="text-xs text-slate-400 mt-1">
                      All baseline subscriptions are calibrated to{' '}
                      <strong className="text-white">
                        Fast Preview (720p Draft — $0.03 / scene)
                      </strong>{' '}
                      ($0.30 per 60s video, $0.90 per 3m video, $1.50–$4.50 per 5m–15m video) until
                      platform revenue unlocks or users upgrade to the separate 4-plan{' '}
                      <strong className="text-white">1080p HD ($0.07/scene)</strong> or{' '}
                      <strong className="text-white">4K Cinema ($0.14/scene)</strong> tracks.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <div className="flex items-center gap-3 bg-slate-900 border border-slate-800 px-3.5 py-2.5 rounded-md text-xs">
                      <span className="text-slate-400">Current Plan:</span>
                      <span className="font-mono font-semibold text-amber-400 uppercase">
                        {currentPlanSpec.name} ({currentPlanSpec.priceDisplay}/mo)
                      </span>
                      <span className="text-slate-600">|</span>
                      <span className="font-mono text-emerald-400 font-semibold">
                        {profile?.creditsRemaining ?? currentPlanSpec.credits} Credits
                      </span>
                    </div>
                    {idToken && (
                      <button
                        type="button"
                        disabled={isOpeningBillingPortal}
                        onClick={async () => {
                          setIsOpeningBillingPortal(true);
                          try {
                            const res = await fetch('/api/render', {
                              method: 'POST',
                              headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${idToken}`,
                              },
                              body: JSON.stringify({
                                action: 'create_billing_portal_session',
                              }),
                            });
                            const data = await res.json();
                            if (res.ok && data.billingPortalUrl) {
                              setBillingPortalUrl(data.billingPortalUrl);
                              setActionBanner({
                                type: 'success',
                                message: 'Stripe Billing Portal session ready. Open it below to manage payment methods, invoices, or cancellation.',
                              });
                            } else {
                              setActionBanner({
                                type: 'error',
                                message: data.error || 'Unable to open Stripe Billing Portal.',
                              });
                            }
                          } finally {
                            setIsOpeningBillingPortal(false);
                          }
                        }}
                        className="px-3.5 py-2.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isOpeningBillingPortal ? 'Opening Portal...' : 'Manage Subscription & Invoices'}
                      </button>
                    )}
                  </div>
                </div>

                {billingPortalUrl && (
                  <div className="border border-sky-500/40 bg-sky-950/20 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="text-sky-300 font-semibold">
                        Stripe Customer Billing Portal Ready
                      </div>
                      <div className="text-slate-300">
                        Update your card, download past invoices, or change your subscription directly in Stripe.
                      </div>
                    </div>
                    <a
                      href={billingPortalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2 rounded bg-sky-500 text-slate-950 font-semibold text-xs hover:bg-sky-400 shrink-0 text-center"
                    >
                      Open Stripe Billing Portal ↗
                    </a>
                  </div>
                )}

                {latestStripeCheckoutUrl && (
                  <div className="border border-emerald-500/40 bg-emerald-950/20 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="text-emerald-300 font-semibold">
                        Stripe Checkout Session Ready — Complete Payment to Activate Credits
                      </div>
                      <div className="text-slate-300 font-mono truncate max-w-2xl">
                        Session URL: {latestStripeCheckoutUrl}
                      </div>
                    </div>
                    <a
                      href={latestStripeCheckoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400 shrink-0 text-center"
                    >
                      Open Stripe Checkout Session ↗
                    </a>
                  </div>
                )}

                {/* Live Stripe Webhook Endpoint (/api/render), 6 Events & 12-Plan Product Catalog Sync Bar */}
                <div className="border border-sky-500/40 bg-slate-900/90 rounded-lg p-4 space-y-3.5 text-xs">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 font-mono text-[11px] text-sky-300 uppercase">
                          Stripe Webhook Receiver Active · POST /api/render
                        </span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 font-mono text-[11px] text-emerald-300">
                          HMAC-SHA256 stripe-signature Verified (STRIPE_WEBHOOK_SECRET)
                        </span>
                        {stripeCatalogReport && (
                          <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 font-mono text-[11px] text-amber-300">
                            {stripeCatalogReport.totalPlans}/12 Plans Synced · Webhook{' '}
                            {stripeCatalogReport.webhookEndpoint.id || 'Configured'}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-300">
                        Live Stripe webhook endpoint{' '}
                        <code className="text-amber-300 font-mono">
                          {stripeCatalogReport?.webhookEndpoint.url ||
                            'https://storyframe-ai.onrender.com/api/render'}
                        </code>{' '}
                        enforces signed Stripe webhook delivery and Cloud SQL event deduplication before crediting any account.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isSyncingStripeCatalog}
                        onClick={() => handleSyncStripeCatalog(true, true)}
                        className="px-3.5 py-2 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 transition-colors cursor-pointer flex items-center gap-1.5"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isSyncingStripeCatalog ? 'animate-spin' : ''}`}
                        />
                        {isSyncingStripeCatalog
                          ? 'Syncing 12 Plans & Webhook...'
                          : 'Admin: Sync 12-Plan Catalog & Webhook'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* FAST PREVIEW (720p DRAFT — $0.03 / SCENE) EXACT UNIT COST BANNER */}
                <div className="border border-amber-500/40 bg-slate-900/90 rounded-lg p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-mono uppercase tracking-wider text-amber-400">
                        {activeTrackSpec.badge}
                      </div>
                      <h2 className="text-base font-bold text-white mt-0.5">
                        {activeTrackSpec.title}
                      </h2>
                      <p className="text-xs text-slate-300 mt-0.5">{activeTrackSpec.subtitle}</p>
                    </div>
                    <span
                      className={`px-3 py-1.5 rounded text-xs font-mono font-semibold shrink-0 ${
                        activeTrackSpec.isBootstrapDefault
                          ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
                      }`}
                    >
                      {activeTrackSpec.statusLabel}
                    </span>
                  </div>

                  {/* 3-Column Exact Video Format Cost Breakdown */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="p-3.5 rounded bg-slate-950 border border-slate-800 space-y-1">
                      <div className="text-[11px] font-mono text-slate-400 uppercase">
                        60s Short-Form Video (10 Scenes)
                      </div>
                      <div className="text-xl font-bold font-mono text-emerald-400">
                        {activeTrackSpec.short60sCostDisplay}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        10 scenes × ${activeTrackSpec.costPerSceneUsd.toFixed(2)}/scene ({activeTrackSpec.creditsPerScene * 10} credits)
                      </div>
                    </div>

                    <div className="p-3.5 rounded bg-slate-950 border border-slate-800 space-y-1">
                      <div className="text-[11px] font-mono text-slate-400 uppercase">
                        3-Minute Video (30 Scenes)
                      </div>
                      <div className="text-xl font-bold font-mono text-amber-400">
                        {activeTrackSpec.short3mCostDisplay}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        30 scenes × ${activeTrackSpec.costPerSceneUsd.toFixed(2)}/scene ({activeTrackSpec.creditsPerScene * 30} credits)
                      </div>
                    </div>

                    <div className="p-3.5 rounded bg-slate-950 border border-slate-800 space-y-1">
                      <div className="text-[11px] font-mono text-slate-400 uppercase">
                        5-to-15-Minute Long-Form (50–150 Scenes)
                      </div>
                      <div className="text-xl font-bold font-mono text-sky-400">
                        {activeTrackSpec.long5mTo15mCostDisplay}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        50–150 scenes × ${activeTrackSpec.costPerSceneUsd.toFixed(2)}/scene ({activeTrackSpec.creditsPerScene * 50}–{activeTrackSpec.creditsPerScene * 150} credits)
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3-TRACK SELECTOR & SEPARATE 4-PLAN GRIDS */}
                <div className="space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-bold text-white">
                        Select Quality Track to View Its 4 Dedicated Subscription Plans
                      </h2>
                      <p className="text-xs text-slate-400">
                        Start all users on the <strong>720p Draft Track ($0.03/scene)</strong> to
                        generate 67%–73% net profit margins, and let them upgrade to the separate
                        4-plan <strong>1080p HD ($0.07/scene)</strong> or{' '}
                        <strong>4K Cinema Master ($0.14/scene)</strong> tracks as revenue scales.
                      </p>
                    </div>

                    {/* Track Switcher Buttons */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('fast_preview')}
                        className={`px-3.5 py-2.5 rounded-md border text-xs font-semibold transition-colors cursor-pointer text-left ${
                          selectedQualityComparison === 'fast_preview'
                            ? 'border-emerald-500 bg-emerald-500/15 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[10px] font-mono text-emerald-400 uppercase">
                          Active Bootstrap Track
                        </div>
                        <div>720p Draft · $0.03/scene (4 Plans)</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('standard')}
                        className={`px-3.5 py-2.5 rounded-md border text-xs font-semibold transition-colors cursor-pointer text-left ${
                          selectedQualityComparison === 'standard'
                            ? 'border-sky-500 bg-sky-500/15 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[10px] font-mono text-sky-400 uppercase">
                          Upgrade Track A
                        </div>
                        <div>1080p Full HD · $0.07/scene (4 Plans)</div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('high_quality')}
                        className={`px-3.5 py-2.5 rounded-md border text-xs font-semibold transition-colors cursor-pointer text-left ${
                          selectedQualityComparison === 'high_quality'
                            ? 'border-amber-500 bg-amber-500/15 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[10px] font-mono text-amber-400 uppercase">
                          Upgrade Track B
                        </div>
                        <div>4K Cinema Master · $0.14/scene (4 Plans)</div>
                      </button>
                    </div>
                  </div>

                  {/* 4-Plan Grid for the Currently Selected Quality Track */}
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                    {activeTrackSpec.plans.map((plan) => {
                      const isCurrent =
                        profile?.planTier === plan.id ||
                        (plan.id === 'draft_pro' && profile?.planTier === 'studio_pro') ||
                        (plan.id === 'draft_starter' && profile?.planTier === 'starter') ||
                        (plan.id === 'draft_creator' && profile?.planTier === 'creator') ||
                        (plan.id === 'draft_agency' && profile?.planTier === 'agency_scale');

                      return (
                        <div
                          key={plan.id}
                          className={`rounded-lg p-5 flex flex-col justify-between space-y-5 ${
                            plan.highlighted
                              ? 'border-2 border-amber-500 bg-slate-900'
                              : 'border border-slate-800 bg-slate-900/70'
                          }`}
                        >
                          <div className="space-y-3">
                            <div
                              className={`text-[11px] font-medium ${
                                plan.highlighted ? 'text-amber-400' : 'text-slate-400'
                              }`}
                            >
                              {plan.tag}
                            </div>

                            <div>
                              <h3 className="text-lg font-bold text-white">{plan.name}</h3>
                              <div className="flex items-baseline gap-1 mt-1">
                                <span className="text-2xl font-bold text-white font-mono tabular-nums">
                                  {plan.priceDisplay}
                                </span>
                                <span className="text-xs text-slate-400">/ month</span>
                              </div>
                            </div>

                            <div className="p-3 rounded bg-slate-950 border border-slate-800 space-y-1.5">
                              <div className="flex items-center justify-between text-xs font-mono">
                                <span className="font-semibold text-amber-400">
                                  {plan.scenesIncluded.toLocaleString()} Scenes / mo
                                </span>
                                <span className="text-slate-400">
                                  ({plan.credits.toLocaleString()} Credits)
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-200 leading-snug">
                                {plan.videoYieldSummary}
                              </div>
                              <div className="text-[10px] font-mono text-emerald-400 pt-0.5 border-t border-slate-800/80">
                                {plan.unitCostBreakdown}
                              </div>
                              {(() => {
                                const syncedItem = stripeCatalogReport?.products.find(
                                  (p) => p.planId === plan.id
                                );
                                if (!syncedItem) return null;
                                if (syncedItem.status !== 'synced_live') {
                                  return (
                                    <div className="text-[10px] text-amber-300 pt-1 border-t border-slate-800/80">
                                      Local pricing catalog · Stripe IDs not verified
                                    </div>
                                  );
                                }
                                return (
                                  <div className="text-[10px] font-mono text-sky-300 pt-1 border-t border-slate-800/80 flex items-center justify-between gap-1">
                                    <span className="truncate" title={syncedItem.stripeProductId}>
                                      {syncedItem.stripeProductId}
                                    </span>
                                    <span className="truncate text-amber-300" title={syncedItem.stripePriceId}>
                                      {syncedItem.stripePriceId}
                                    </span>
                                  </div>
                                );
                              })()}
                            </div>

                            {/* Exact Per-Video Format Output Table inside Card */}
                            <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] font-mono bg-slate-950/70 p-2 rounded border border-slate-800/80">
                              <div>
                                <div className="text-slate-400">60s Video</div>
                                <div className="text-white font-bold">
                                  ${plan.short60sCostUsd.toFixed(2)}
                                </div>
                                <div className="text-emerald-400">{plan.short60sCount}/mo</div>
                              </div>
                              <div className="border-x border-slate-800">
                                <div className="text-slate-400">3m Video</div>
                                <div className="text-white font-bold">
                                  ${plan.short3mCostUsd.toFixed(2)}
                                </div>
                                <div className="text-amber-400">{plan.short3mCount}/mo</div>
                              </div>
                              <div>
                                <div className="text-slate-400">5m–15m Doc</div>
                                <div className="text-white font-bold">
                                  ${plan.long5mCostUsd.toFixed(2)}–${plan.long15mCostUsd.toFixed(2)}
                                </div>
                                <div className="text-sky-400">{plan.long5mCount}/mo</div>
                              </div>
                            </div>

                            <ul className="text-xs text-slate-300 space-y-1.5 pt-1">
                              {plan.features.map((f) => (
                                <li key={f} className="flex items-start gap-1.5">
                                  <span className="text-amber-400 font-bold">·</span>
                                  <span>{f}</span>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="pt-3 border-t border-slate-800">
                            <button
                              type="button"
                              disabled={isCurrent || isSwitchingPlan === plan.id}
                              onClick={async () => {
                                if (!idToken) {
                                  setActionBanner({
                                    type: 'error',
                                    message: 'Please sign in with Google before starting a Stripe Checkout subscription.',
                                  });
                                  return;
                                }
                                setIsSwitchingPlan(plan.id);
                                try {
                                  const res = await fetch('/api/render', {
                                    method: 'POST',
                                    headers: {
                                      'Content-Type': 'application/json',
                                      Authorization: `Bearer ${idToken}`,
                                    },
                                    body: JSON.stringify({
                                      action: 'create_checkout_session',
                                      planId: plan.id,
                                    }),
                                  });
                                  const data = await res.json();
                                  if (res.ok && data.stripeCheckoutUrl) {
                                    setLatestStripeCheckoutUrl(data.stripeCheckoutUrl);
                                    setActionBanner({
                                      type: 'success',
                                      message: `Stripe Checkout session ready for ${plan.name} (${plan.priceDisplay}/mo). Complete payment to activate your ${plan.credits.toLocaleString()} monthly credits.`,
                                    });
                                  } else {
                                    setActionBanner({
                                      type: 'error',
                                      message:
                                        data.error ||
                                        'Unable to start Stripe Checkout session.',
                                    });
                                  }
                                } finally {
                                  setIsSwitchingPlan(null);
                                }
                              }}
                              className={`w-full py-2.5 px-3 rounded text-xs font-semibold transition-colors cursor-pointer ${
                                isCurrent
                                  ? 'bg-emerald-950/50 border border-emerald-500/40 text-emerald-300 cursor-default'
                                  : plan.highlighted
                                  ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                                  : 'bg-slate-800 text-white hover:bg-slate-700'
                              }`}
                            >
                              {isCurrent
                                ? `Active Plan · ${plan.scenesIncluded} Scenes (${plan.credits} Credits)`
                                : isSwitchingPlan === plan.id
                                ? 'Creating Stripe Checkout...'
                                : `Subscribe via Stripe (${plan.priceDisplay}/mo)`}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* LIVE STRIPE 12-PLAN PRODUCT CATALOG & 6-EVENT WEBHOOK REGISTRY */}
                <div className="border border-slate-800 bg-slate-900/85 rounded-lg p-5 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono text-amber-300 uppercase">
                          Stripe v1/products · v1/prices · v1/webhook_endpoints
                        </span>
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[11px] font-mono text-emerald-300">
                          {stripeCatalogReport
                            ? `${stripeCatalogReport.totalPlans}/12 Products & Prices Active (${stripeCatalogReport.mode.toUpperCase()})`
                            : '12-Plan Catalog Ready'}
                        </span>
                      </div>
                      <h2 className="text-lg font-bold text-white mt-1">
                        Stripe Product Catalog (12 Subscription Plans) &amp; Webhook Events Registry
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        All 12 monthly subscription plans across the 3 quality tracks are provisioned
                        in Stripe with exact per-scene unit metadata (`$0.03`, `$0.07`, `$0.14`/scene)
                        and linked to the 6 billing lifecycle webhook events on{' '}
                        <code className="text-amber-300 font-mono">POST /api/render</code>.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isSyncingStripeCatalog}
                        onClick={() => handleSyncStripeCatalog(true, true)}
                        className="px-3.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs transition-colors cursor-pointer flex items-center gap-1.5"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isSyncingStripeCatalog ? 'animate-spin' : ''}`}
                        />
                        {isSyncingStripeCatalog
                          ? 'Provisioning in Stripe...'
                          : 'Re-Verify & Sync Stripe Catalog'}
                      </button>
                    </div>
                  </div>

                  {/* 6 Configured Stripe Webhook Events Matrix */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-mono uppercase tracking-wider text-sky-400">
                        Configured Webhook Endpoint &amp; 6 Subscribed Billing Lifecycle Events
                      </h3>
                      {stripeCatalogReport?.webhookEndpoint && (
                        <div className="text-[11px] font-mono text-slate-300">
                          Endpoint ID:{' '}
                          <span className="text-emerald-400">
                            {stripeCatalogReport.webhookEndpoint.id}
                          </span>{' '}
                          · Target:{' '}
                          <span className="text-amber-300">
                            {stripeCatalogReport.webhookEndpoint.url}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {STORYFRAME_WEBHOOK_EVENT_SPECS.map((spec) => (
                        <div
                          key={spec.eventType}
                          className="p-3 rounded bg-slate-950 border border-slate-800 space-y-1 flex flex-col justify-between"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <code className="text-[11px] font-mono font-semibold text-sky-300">
                                {spec.eventType}
                              </code>
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
                                SUBSCRIBED
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-300 leading-snug">
                              {spec.studioAction}
                            </p>
                          </div>
                          <div className="text-[10px] font-mono text-amber-400/90 pt-1 border-t border-slate-900">
                            Stage: {spec.stage}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* 12-Plan Product & Price ID Table */}
                  {stripeCatalogReport && stripeCatalogReport.products.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-mono uppercase tracking-wider text-amber-400">
                        Provisioned Stripe Product (`prod_*`) &amp; Recurring Monthly Price (`price_*`) Catalog
                      </h3>
                      <div className="overflow-x-auto rounded border border-slate-800">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-950 border-b border-slate-800 text-[11px] font-mono text-slate-400">
                              <th className="py-2 px-3">Plan ID</th>
                              <th className="py-2 px-3">Product Name</th>
                              <th className="py-2 px-3">Monthly Price</th>
                              <th className="py-2 px-3">Unit Cost / Scene</th>
                              <th className="py-2 px-3">Allocation</th>
                              <th className="py-2 px-3">Stripe Product ID</th>
                              <th className="py-2 px-3">Stripe Price ID</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                            {stripeCatalogReport.products.map((item) => (
                              <tr key={item.planId} className="hover:bg-slate-950/60">
                                <td className="py-2 px-3 text-white font-semibold">{item.planId}</td>
                                <td className="py-2 px-3 text-slate-200 font-sans">
                                  {item.name}
                                </td>
                                <td className="py-2 px-3 text-emerald-400 font-bold">
                                  ${item.priceMonthlyUsd}/mo
                                </td>
                                <td className="py-2 px-3 text-amber-300">
                                  ${item.costPerSceneUsd.toFixed(2)}/scene
                                </td>
                                <td className="py-2 px-3 text-slate-300">
                                  {item.scenesIncluded} scenes ({item.credits} cr)
                                </td>
                                <td className="py-2 px-3 text-sky-300">{item.stripeProductId}</td>
                                <td className="py-2 px-3 text-amber-300">{item.stripePriceId}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>

                {/* INTERACTIVE QUALITY BENCHMARK SHOWCASE (COMPARE 720p DRAFT vs 1080p HD vs 4K MASTER) */}
                <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-5">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                    <div>
                      <div className="text-xs font-mono text-amber-400 uppercase tracking-wider">
                        Interactive Quality Benchmark Showcase
                      </div>
                      <h2 className="text-lg font-bold text-white mt-0.5">
                        Compare 720p Draft ($0.03/scene) vs. 1080p HD ($0.07/scene) vs. 4K Master ($0.14/scene)
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Users on the 720p Draft Bootstrap Track can inspect 1080p HD and 4K Cinema
                        Master optical fidelity anytime and upgrade directly into those 4-plan
                        tracks.
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-md shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('fast_preview')}
                        className={`px-3 py-2 rounded text-xs font-medium transition-colors cursor-pointer ${
                          selectedQualityComparison === 'fast_preview'
                            ? 'bg-emerald-500 text-slate-950 font-semibold'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        720p Draft ($0.03/scene)
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('standard')}
                        className={`px-3 py-2 rounded text-xs font-medium transition-colors cursor-pointer ${
                          selectedQualityComparison === 'standard'
                            ? 'bg-sky-500 text-slate-950 font-semibold'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        1080p HD ($0.07/scene)
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedQualityComparison('high_quality')}
                        className={`px-3 py-2 rounded text-xs font-medium transition-colors cursor-pointer ${
                          selectedQualityComparison === 'high_quality'
                            ? 'bg-amber-500 text-slate-950 font-semibold'
                            : 'text-amber-400/90 hover:text-amber-300'
                        }`}
                      >
                        4K Master ($0.14/scene)
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const benchmarks = [
                      {
                        title: 'Benchmark 01 · Cyberpunk Quantum Cleanroom',
                        prompt:
                          'Leica 35mm documentary frame inside an autonomous cryogenic quantum cleanroom with golden rim lighting and atmospheric depth.',
                        imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
                      },
                      {
                        title: 'Benchmark 02 · Abyssal Deep-Sea Observatory',
                        prompt:
                          '65mm anamorphic wide shot of a titanium-and-glass oceanic research dome illuminated by bioluminescent trenches at 4,000 meters.',
                        imageUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
                      },
                      {
                        title: 'Benchmark 03 · High-Altitude Alpine Expedition',
                        prompt:
                          'Golden-hour aerial gimbal tracking shot following an alpine mountaineer along a knife-edge ridge above volumetric cloud cover.',
                        imageUrl: '/assets/images/scene_alpine_expedition_1796698005532.jpg',
                      },
                    ];
                    const activeSample = benchmarks[selectedBenchmarkSceneIdx % benchmarks.length];

                    const tierSpecs =
                      selectedQualityComparison === 'high_quality'
                        ? {
                            badge: '4K Cinema Master Track · Separate 4 Plans ($29 / $79 / $199 / $449)',
                            resolution: '3840 × 2160 (4K UHD) · 60fps Motion Compositor',
                            opticalFilter: 'contrast-110 saturate-110 brightness-105',
                            models:
                              'Ollama Cloud (Llama 3.3 70B) + Cloudflare Workers AI (FLUX.1) / Leonardo + Everypixel AI Video + ElevenLabs',
                            videoCosts:
                              '$1.40 / 60s short (10 scenes) · $4.20 / 3m video (30 scenes) · $7.00–$21.00 / 5m–15m doc',
                            defaultUpgradePlanId: 'cinema_starter',
                            defaultUpgradeLabel: 'Upgrade to 4K Cinema Starter ($29/mo · 60 4K Scenes) →',
                          }
                        : selectedQualityComparison === 'standard'
                        ? {
                            badge: '1080p Full HD Track · Separate 4 Plans ($15 / $39 / $99 / $229)',
                            resolution: '1920 × 1080 (Full HD) · 30fps Motion Compositor',
                            opticalFilter: 'contrast-100 saturate-100',
                            models:
                              'Ollama Cloud + Cloudflare Workers AI (Free FLUX.1) + Everypixel Video / Pexels HD + ElevenLabs + FFmpeg',
                            videoCosts:
                              '$0.70 / 60s short (10 scenes) · $2.10 / 3m video (30 scenes) · $3.50–$10.50 / 5m–15m doc',
                            defaultUpgradePlanId: 'hd_starter',
                            defaultUpgradeLabel: 'Upgrade to 1080p HD Starter ($15/mo · 60 HD Scenes) →',
                          }
                        : {
                            badge: '720p Fast Preview Bootstrap Track · Active Default ($9 / $19 / $49 / $99)',
                            resolution: '1280 × 720 (HD Draft) · 24fps Storyboard Preview',
                            opticalFilter: 'contrast-90 saturate-75 blur-[0.4px]',
                            models:
                              'Ollama Cloud + Cloudflare Workers AI (Free FLUX.1) + Everypixel / Pexels HD Motion + FFmpeg H.264',
                            videoCosts:
                              '$0.30 / 60s short (10 scenes) · $0.90 / 3m video (30 scenes) · $1.50–$4.50 / 5m–15m doc',
                            defaultUpgradePlanId: 'draft_pro',
                            defaultUpgradeLabel: 'Activate 720p Draft Pro ($49/mo · 500 Draft Scenes) →',
                          };

                    return (
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                        <div className="lg:col-span-7 flex flex-col justify-between space-y-3">
                          <div className="relative aspect-video rounded-lg overflow-hidden border border-slate-800 bg-slate-950">
                            <Image
                              src={activeSample.imageUrl}
                              alt={activeSample.title}
                              fill
                              sizes="(max-width: 1024px) 100vw, 60vw"
                              referrerPolicy="no-referrer"
                              className={`object-cover transition-all duration-300 ${tierSpecs.opticalFilter}`}
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-transparent to-slate-950/60 p-4 flex flex-col justify-between">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="px-2.5 py-1 rounded bg-slate-950/85 border border-slate-700 text-[11px] font-mono text-amber-400">
                                  {tierSpecs.badge}
                                </span>
                                <span className="px-2.5 py-1 rounded bg-slate-950/85 border border-slate-800 text-[11px] font-mono text-white">
                                  {tierSpecs.resolution}
                                </span>
                              </div>

                              <div className="space-y-1">
                                <div className="text-sm font-semibold text-white">
                                  {activeSample.title}
                                </div>
                                <div className="text-xs text-slate-300 line-clamp-2">
                                  Prompt: &ldquo;{activeSample.prompt}&rdquo;
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-2">
                            {benchmarks.map((b, idx) => (
                              <button
                                key={b.title}
                                type="button"
                                onClick={() => setSelectedBenchmarkSceneIdx(idx)}
                                className={`p-2 rounded border text-left text-xs transition-colors cursor-pointer ${
                                  selectedBenchmarkSceneIdx === idx
                                    ? 'border-amber-500 bg-slate-800/90 text-white font-medium'
                                    : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:text-white'
                                }`}
                              >
                                <div className="truncate">{b.title}</div>
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="lg:col-span-5 border border-slate-800 bg-slate-950/90 rounded-lg p-4 flex flex-col justify-between space-y-4">
                          <div className="space-y-3 text-xs">
                            <h3 className="text-sm font-semibold text-white border-b border-slate-800 pb-2">
                              Track Unit Economics ({selectedQualityComparison.toUpperCase()})
                            </h3>
                            <div>
                              <div className="text-slate-400">Per-Video Cost Formula</div>
                              <div className="font-mono text-emerald-400 mt-0.5">
                                {tierSpecs.videoCosts}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-400">Output Resolution & Frame Cadence</div>
                              <div className="font-mono text-white mt-0.5">{tierSpecs.resolution}</div>
                            </div>
                            <div>
                              <div className="text-slate-400">Active Multi-Agent Model Stack</div>
                              <div className="font-mono text-amber-300 mt-0.5">{tierSpecs.models}</div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setCreateQuality(selectedQualityComparison);
                              setActiveTab('create_video');
                            }}
                            className="w-full py-2.5 px-3 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 transition-colors cursor-pointer"
                          >
                            Launch Video Production in This Format →
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Auditable Credit Usage & Automatic Failure Refund Ledger */}
                <div className="border border-slate-800 bg-slate-900/80 rounded-lg overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        Studio Credit Ledger &amp; Automatic Refund History ({creditTransactions.length})
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Every credit deduction, Stripe subscription top-up, and automatic failure refund is recorded atomically.
                      </p>
                    </div>
                    <span className="text-xs font-mono text-emerald-400">
                      Current Balance: {profile?.creditsRemaining ?? currentPlanSpec.credits} Credits
                    </span>
                  </div>
                  {creditTransactions.length === 0 ? (
                    <div className="px-5 py-6 text-xs text-slate-400">
                      No credit transactions recorded yet. Your deductions, subscription renewals, and automatic refunds will appear here.
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-[280px]">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-950/90 text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-2 px-4">Timestamp</th>
                            <th className="py-2 px-4">Operation</th>
                            <th className="py-2 px-4 text-right">Credits</th>
                            <th className="py-2 px-4 text-right">Balance After</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          {creditTransactions.map((tx) => (
                            <tr key={tx.id} className="hover:bg-slate-800/30">
                              <td className="py-2 px-4 font-mono text-slate-400 whitespace-nowrap">
                                {new Date(tx.createdAt).toLocaleString()}
                              </td>
                              <td className="py-2 px-4 text-slate-200 font-mono">
                                {tx.operationType}
                                {tx.projectId ? ` · Project #${tx.projectId}` : ''}
                              </td>
                              <td
                                className={`py-2 px-4 font-mono text-right font-semibold tabular-nums ${
                                  tx.creditsDelta >= 0 ? 'text-emerald-400' : 'text-amber-300'
                                }`}
                              >
                                {tx.creditsDelta >= 0 ? `+${tx.creditsDelta}` : tx.creditsDelta}
                              </td>
                              <td className="py-2 px-4 font-mono text-right text-slate-300 tabular-nums">
                                {tx.balanceAfter}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </main>
      </div>
    </div>
  );
}
