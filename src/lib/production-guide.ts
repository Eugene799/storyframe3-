export type GuideMilestoneStatus = 'not_started' | 'in_progress' | 'complete';
export type GuideActionTarget = 'brief' | 'storyboard' | 'pipeline' | 'editor' | 'render' | 'publish';

export function getQualityGateMediaIdentity(value: string | null): string | null {
  if (!value) return value;
  try {
    const url = new URL(value, 'https://storyframe.invalid');
    const localSigned = url.pathname === '/api/storage/signed' || url.pathname === '/api/studio/media';
    const awsSigned = Array.from(url.searchParams.keys()).some(
      (key) => key.toLowerCase() === 'x-amz-signature'
    );
    if (!localSigned && !awsSigned) return value;
    for (const key of Array.from(url.searchParams.keys())) {
      const lower = key.toLowerCase();
      if ((localSigned && (lower === 'exp' || lower === 'sig')) ||
          (awsSigned && ['x-amz-signature', 'x-amz-date', 'x-amz-expires', 'x-amz-credential',
            'x-amz-security-token', 'x-amz-algorithm', 'x-amz-signedheaders'].includes(lower))) {
        url.searchParams.delete(key);
      }
    }
    return value.startsWith('/') ? `${url.pathname}${url.search}${url.hash}` : url.toString();
  } catch {
    return value;
  }
}

interface GuideProject {
  id: number;
  description: string;
  finalVideoUrl: string | null;
}

interface GuideScene {
  projectId: number;
  imageUrl: string | null;
  videoClipUrl: string | null;
  audioClipUrl: string | null;
}

interface GuideJob {
  projectId: number;
  status: string;
}

export function getProductionGuideProgress(input: {
  project: GuideProject | null;
  draftPrompt: string;
  scripts: Array<{ projectId: number; fullNarration: string }>;
  storyboards: Array<{ projectId: number; totalScenes: number }>;
  scenes: GuideScene[];
  renders: Array<GuideJob & { outputUrl: string | null }>;
  publications: GuideJob[];
  qualityGate: {
    projectId: number;
    passed: boolean;
    sceneCount: number;
    visualSceneCount?: number;
    voiceSceneCount?: number;
  } | null;
}) {
  const project = input.project;
  const projectScenes = project ? input.scenes.filter((scene) => scene.projectId === project.id) : [];
  const scripts = project ? input.scripts.filter((script) => script.projectId === project.id) : [];
  const boards = project ? input.storyboards.filter((board) => board.projectId === project.id) : [];
  const renders = project ? input.renders.filter((job) => job.projectId === project.id) : [];
  const publications = project ? input.publications.filter((job) => job.projectId === project.id) : [];
  const hasText = (value: string | null | undefined) => Boolean(value?.trim());
  const loadedVisualSceneCount = projectScenes.filter(
    (scene) => hasText(scene.imageUrl) || hasText(scene.videoClipUrl)
  ).length;
  const loadedVoiceSceneCount = projectScenes.filter((scene) => hasText(scene.audioClipUrl)).length;
  const hasScript = scripts.some((script) => hasText(script.fullNarration));
  const hasStoryboard = boards.some((board) => board.totalScenes > 0);
  const qualityGatePassed = Boolean(
    project && input.qualityGate?.projectId === project.id && input.qualityGate.passed
  );
  const gate = project && input.qualityGate?.projectId === project.id ? input.qualityGate : null;
  const verifiedSceneCount = gate && Number.isInteger(gate.sceneCount) && gate.sceneCount >= 0
    ? gate.sceneCount : null;
  const allScenesLoaded = verifiedSceneCount !== null && verifiedSceneCount === projectScenes.length;
  const validCount = (value: number | undefined): value is number =>
    verifiedSceneCount !== null && Number.isInteger(value) && value !== undefined &&
    value >= 0 && value <= verifiedSceneCount;
  const verifiedVisualCount = validCount(gate?.visualSceneCount) ? gate.visualSceneCount : null;
  const verifiedVoiceCount = validCount(gate?.voiceSceneCount) ? gate.voiceSceneCount : null;
  const mediaCountsVerified = verifiedVisualCount !== null && verifiedVoiceCount !== null;
  const sceneCount = verifiedSceneCount ?? projectScenes.length;
  const visualSceneCount = mediaCountsVerified ? verifiedVisualCount : loadedVisualSceneCount;
  const voiceSceneCount = mediaCountsVerified ? verifiedVoiceCount : loadedVoiceSceneCount;
  const mediaReadyForVerification = mediaCountsVerified || allScenesLoaded;
  const hasRender = Boolean(
    project && (hasText(project.finalVideoUrl) ||
      renders.some((job) => job.status === 'completed' && hasText(job.outputUrl)))
  );
  const published = publications.some((job) => job.status === 'published');
  const status = (done: boolean, started: boolean): GuideMilestoneStatus =>
    done ? 'complete' : started ? 'in_progress' : 'not_started';

  return {
    sceneCount,
    loadedSceneCount: projectScenes.length,
    visualSceneCount,
    voiceSceneCount,
    verifiedSceneCount,
    allScenesLoaded,
    mediaCountsVerified,
    qualityGatePassed,
    hasRenderJob: renders.length > 0,
    hasRender,
    hasPublishJob: publications.length > 0,
    published,
    statuses: [
      status(Boolean(project && hasText(project.description)), Boolean(project || hasText(input.draftPrompt))),
      status(hasScript && hasStoryboard && verifiedSceneCount !== null && sceneCount > 0, hasScript || hasStoryboard || sceneCount > 0),
      status(sceneCount > 0 && mediaReadyForVerification && visualSceneCount === sceneCount && voiceSceneCount === sceneCount, visualSceneCount > 0 || voiceSceneCount > 0),
      status(sceneCount > 0 && qualityGatePassed, sceneCount > 0),
      status(hasRender, renders.length > 0),
      status(published, publications.length > 0),
    ] as GuideMilestoneStatus[],
  };
}

export function getNextProductionAction(input: {
  hasProject: boolean;
  statuses: GuideMilestoneStatus[];
  qualityIssueCount: number;
  sceneCount: number;
}) {
  if (!input.hasProject) {
    return {
      target: 'brief' as GuideActionTarget,
      label: 'Prepare a brief',
      reason: 'Start with an idea and send your brief to Autopilot.',
    };
  }
  const prerequisitesComplete =
    input.statuses[0] === 'complete' &&
    input.statuses[1] === 'complete' &&
    input.statuses[2] === 'complete';
  if (input.qualityIssueCount > 0 && prerequisitesComplete) {
    return {
      target: 'editor' as GuideActionTarget,
      label: 'Review quality blockers',
      reason: `${input.qualityIssueCount} quality issue(s) need review in the timeline.`,
    };
  }
  const firstIncomplete = input.statuses.findIndex((status) => status !== 'complete');
  switch (firstIncomplete) {
    case 0:
      return {
        target: 'storyboard' as GuideActionTarget,
        label: 'Review project brief',
        reason: 'This project has no saved description. Review its production brief.',
      };
    case 1:
      if (input.sceneCount === 0) {
        return {
          target: 'pipeline' as GuideActionTarget,
          label: 'Check production pipeline',
          reason: 'No scenes are loaded. Check the pipeline for progress or a failed stage to retry.',
        };
      }
      return {
        target: 'storyboard' as GuideActionTarget,
        label: 'Review script and storyboard',
        reason: 'The saved script, storyboard or scene plan is incomplete.',
      };
    case 2:
      return {
        target: 'editor' as GuideActionTarget,
        label: 'Review scene media',
        reason: 'Review scene media and refresh the quality check to verify all scenes.',
      };
    case 3:
      return {
        target: 'editor' as GuideActionTarget,
        label: 'Review timeline and quality',
        reason: 'A passing quality check is not currently available.',
      };
    case 4:
      return {
        target: 'render' as GuideActionTarget,
        label: 'Review renders',
        reason: 'No completed video output is recorded for this project.',
      };
    case 5:
      return {
        target: 'publish' as GuideActionTarget,
        label: 'Review publishing',
        reason: 'No successful publication is recorded for this project.',
      };
    default:
      return {
        target: 'publish' as GuideActionTarget,
        label: 'View publishing',
        reason: 'All six recorded milestones are complete.',
      };
  }
}
