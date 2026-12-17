export type OpsTab =
  | 'pipeline'
  | 'versions'
  | 'preflight'
  | 'reviews'
  | 'creative'
  | 'providers'
  | 'export_presets'
  | 'observability';

export interface StudioOperationsPanelProps {
  idToken: string;
  activeProjectId: number | null;
  activeProjectTitle: string;
  onRefreshWorkspace: () => Promise<void> | void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
}

export interface PipelineStage {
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

export interface PipelineState {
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

export interface VersionSummary {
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

export interface PreflightCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface PreflightReport {
  passed: boolean;
  checks: PreflightCheck[];
  summary: { checks: number; pass: number; warn: number; fail: number; totalDurationSec: number; targetDurationSec: number; sceneCount: number };
  checkedAt: string;
}

export interface ReviewItem {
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

export interface ReviewComment {
  id: number;
  reviewItemId: number | null;
  targetType: string;
  targetId: number | null;
  authorUid: string;
  body: string;
  createdAt: string;
}

export interface ReviewAudit {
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

export interface CreativeControlsData {
  brandKits: Array<{ id: number; name: string; isDefault: boolean; brandKitJson: Record<string, unknown> }>;
  styleReferences: Array<{ id: number; name: string; description: string; visualStylePrompt: string; isDefault: boolean }>;
  voicePresets: Array<{ id: number; name: string; voiceName: string; stylePrompt: string; isDefault: boolean }>;
  defaults: { brandKit: Record<string, unknown>; voiceProfile: Record<string, unknown> | null };
}

export interface ContinuityReport {
  passed: boolean;
  score: number;
  issues: Array<{ code: string; severity: string; message: string; sceneNumber?: number | null }>;
}

export interface ProviderTransparency {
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

export interface ExportPreset {
  id: string;
  name: string;
  platform: string;
  aspectRatio: string;
  resolution: string;
  minDurationSec: number;
  maxDurationSec: number;
  isBuiltIn: boolean;
}

export interface ExportPackage {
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

export interface ObservabilityOverview {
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

export interface ReviewWorkflowData {
  reviewItems: ReviewItem[];
  comments: ReviewComment[];
  auditTrail: ReviewAudit[];
}

export const TABS: Array<{ id: OpsTab; label: string }> = [
  { id: 'pipeline', label: 'Pipeline & Jobs' },
  { id: 'versions', label: 'Versions' },
  { id: 'preflight', label: 'Preflight' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'creative', label: 'Creative Controls' },
  { id: 'providers', label: 'Provider Transparency' },
  { id: 'export_presets', label: 'Export Presets' },
  { id: 'observability', label: 'Observability' },
];
