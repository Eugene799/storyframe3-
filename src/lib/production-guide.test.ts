import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNextProductionAction, getProductionGuideProgress, getQualityGateMediaIdentity } from './production-guide.ts';

const empty = {
  project: null,
  draftPrompt: '',
  scripts: [],
  storyboards: [],
  scenes: [],
  renders: [],
  publications: [],
  qualityGate: null,
};

test('a draft does not mark a saved production milestone complete', () => {
  const result = getProductionGuideProgress({ ...empty, draftPrompt: 'A new idea' });
  assert.deepEqual(result.statuses, [
    'in_progress', 'not_started', 'not_started', 'not_started', 'not_started', 'not_started',
  ]);
});

test('progress is scoped to the active project and does not treat partial work as complete', () => {
  const result = getProductionGuideProgress({
    ...empty,
    project: { id: 1, description: 'A saved brief', finalVideoUrl: null },
    scripts: [{ projectId: 2, fullNarration: 'Other project' }],
    storyboards: [{ projectId: 1, totalScenes: 2 }],
    scenes: [
      { projectId: 1, imageUrl: '/one.jpg', videoClipUrl: null, audioClipUrl: '/one.wav' },
      { projectId: 1, imageUrl: ' ', videoClipUrl: null, audioClipUrl: null },
      { projectId: 2, imageUrl: '/other.jpg', videoClipUrl: null, audioClipUrl: '/other.wav' },
    ],
    renders: [
      { projectId: 1, status: 'completed', outputUrl: null },
      { projectId: 2, status: 'completed', outputUrl: '/other.mp4' },
    ],
    publications: [
      { projectId: 1, status: 'failed' },
      { projectId: 2, status: 'published' },
    ],
    qualityGate: { projectId: 2, passed: true, sceneCount: 1 },
  });
  assert.deepEqual(result.statuses, [
    'complete', 'in_progress', 'in_progress', 'in_progress', 'in_progress', 'in_progress',
  ]);
  assert.equal(result.visualSceneCount, 1);
  assert.equal(result.voiceSceneCount, 1);
  assert.equal(result.qualityGatePassed, false);
});

test('actual project artifacts and successful publication complete their milestones', () => {
  const result = getProductionGuideProgress({
    ...empty,
    project: { id: 1, description: 'A brief', finalVideoUrl: 'https://storage.example/master' },
    scripts: [{ projectId: 1, fullNarration: 'Narration' }],
    storyboards: [{ projectId: 1, totalScenes: 1 }],
    scenes: [{ projectId: 1, imageUrl: null, videoClipUrl: '/clip.mp4', audioClipUrl: '/voice.wav' }],
    publications: [{ projectId: 1, status: 'published' }],
    qualityGate: { projectId: 1, passed: true, sceneCount: 1 },
  });
  assert.deepEqual(result.statuses, Array(6).fill('complete'));
});

test('a project with no scenes recommends checking its pipeline despite a quality issue', () => {
  const progress = getProductionGuideProgress({
    ...empty,
    project: { id: 1, description: 'A new project', finalVideoUrl: null },
    qualityGate: { projectId: 1, passed: false, sceneCount: 0 },
  });
  assert.equal(getNextProductionAction({
    hasProject: true, statuses: progress.statuses, qualityIssueCount: 1, sceneCount: progress.sceneCount,
  }).target, 'pipeline');
});

test('missing scene media takes priority over quality issues', () => {
  const progress = getProductionGuideProgress({
    ...empty,
    project: { id: 1, description: 'A brief', finalVideoUrl: null },
    scripts: [{ projectId: 1, fullNarration: 'Narration' }],
    storyboards: [{ projectId: 1, totalScenes: 1 }],
    scenes: [{ projectId: 1, imageUrl: null, videoClipUrl: null, audioClipUrl: '/voice.wav' }],
    qualityGate: { projectId: 1, passed: false, sceneCount: 1 },
  });
  assert.equal(getNextProductionAction({
    hasProject: true, statuses: progress.statuses, qualityIssueCount: 1, sceneCount: progress.sceneCount,
  }).label, 'Review scene media');
});

test('quality blockers take priority after the earlier milestones are complete', () => {
  const progress = getProductionGuideProgress({
    ...empty,
    project: { id: 1, description: 'A brief', finalVideoUrl: null },
    scripts: [{ projectId: 1, fullNarration: 'Narration' }],
    storyboards: [{ projectId: 1, totalScenes: 1 }],
    scenes: [{ projectId: 1, imageUrl: '/visual.jpg', videoClipUrl: null, audioClipUrl: '/voice.wav' }],
    qualityGate: { projectId: 1, passed: false, sceneCount: 1 },
  });
  assert.equal(getNextProductionAction({
    hasProject: true, statuses: progress.statuses, qualityIssueCount: 2, sceneCount: progress.sceneCount,
  }).label, 'Review quality blockers');
  assert.equal(getNextProductionAction({
    hasProject: true, statuses: progress.statuses, qualityIssueCount: 0, sceneCount: progress.sceneCount,
  }).label, 'Review timeline and quality');
  assert.equal(getNextProductionAction({
    hasProject: false, statuses: progress.statuses, qualityIssueCount: 2, sceneCount: progress.sceneCount,
  }).target, 'brief');
});

test('next actions move to the earliest unfinished recorded milestone', () => {
  assert.equal(getNextProductionAction({
    hasProject: true,
    statuses: ['complete', 'in_progress', 'not_started', 'not_started', 'not_started', 'not_started'],
    qualityIssueCount: 0,
    sceneCount: 1,
  }).target, 'storyboard');
  assert.equal(getNextProductionAction({
    hasProject: true,
    statuses: ['complete', 'complete', 'complete', 'complete', 'not_started', 'not_started'],
    qualityIssueCount: 0,
    sceneCount: 1,
  }).target, 'render');
  assert.equal(getNextProductionAction({
    hasProject: true,
    statuses: ['complete', 'complete', 'complete', 'complete', 'complete', 'not_started'],
    qualityIssueCount: 0,
    sceneCount: 1,
  }).target, 'publish');
});

test('partial scene lists do not imply all media is ready without verified counts', () => {
  const project = { id: 1, description: 'A brief', finalVideoUrl: null };
  const input = {
    ...empty,
    project,
    scripts: [{ projectId: 1, fullNarration: 'Narration' }],
    storyboards: [{ projectId: 1, totalScenes: 2 }],
    scenes: [{ projectId: 1, imageUrl: '/visual.jpg', videoClipUrl: null, audioClipUrl: '/voice.wav' }],
  };
  const partial = getProductionGuideProgress({
    ...input, qualityGate: { projectId: 1, passed: false, sceneCount: 2 },
  });
  assert.equal(partial.allScenesLoaded, false);
  assert.equal(partial.verifiedSceneCount, 2);
  assert.deepEqual(partial.statuses.slice(1, 3), ['complete', 'in_progress']);
  const unverified = getProductionGuideProgress(input);
  assert.equal(unverified.allScenesLoaded, false);
  assert.deepEqual(unverified.statuses.slice(1, 3), ['in_progress', 'in_progress']);
});

test('verified media counts cover scenes omitted from the workspace', () => {
  const input = {
    ...empty,
    project: { id: 1, description: 'A brief', finalVideoUrl: null },
    scripts: [{ projectId: 1, fullNarration: 'Narration' }],
    storyboards: [{ projectId: 1, totalScenes: 401 }],
    scenes: [{ projectId: 1, imageUrl: '/visual.jpg', videoClipUrl: null, audioClipUrl: '/voice.wav' }],
  };
  const complete = getProductionGuideProgress({
    ...input,
    qualityGate: { projectId: 1, passed: true, sceneCount: 401, visualSceneCount: 401, voiceSceneCount: 401 },
  });
  assert.equal(complete.sceneCount, 401);
  assert.equal(complete.loadedSceneCount, 1);
  assert.equal(complete.mediaCountsVerified, true);
  assert.deepEqual(complete.statuses.slice(1, 4), ['complete', 'complete', 'complete']);
  const missing = getProductionGuideProgress({
    ...input,
    qualityGate: { projectId: 1, passed: false, sceneCount: 401, visualSceneCount: 401, voiceSceneCount: 400 },
  });
  assert.equal(missing.voiceSceneCount, 400);
  assert.equal(missing.statuses[2], 'in_progress');
  const invalid = getProductionGuideProgress({
    ...input,
    qualityGate: { projectId: 1, passed: true, sceneCount: 401, visualSceneCount: 402, voiceSceneCount: 401 },
  });
  assert.equal(invalid.mediaCountsVerified, false);
  assert.equal(invalid.statuses[2], 'in_progress');
});

test('quality gate media identities ignore renewed signatures but retain actual media changes', () => {
  const inline = (exp: string) => `/api/studio/media?table=scenes&col=image_url&id=1&uid=u&exp=${exp}&sig=${exp}`;
  const local = (exp: string) => `/api/storage/signed?key=scene%2Fone.mp4&op=get&exp=${exp}&sig=${exp}`;
  const r2 = (date: string) => `https://r2.example/scene/one.mp4?X-Amz-Date=${date}&X-Amz-Signature=${date}`;
  for (const url of [inline, local, r2]) {
    assert.equal(getQualityGateMediaIdentity(url('1')), getQualityGateMediaIdentity(url('2')));
  }
  assert.notEqual(getQualityGateMediaIdentity(local('1')), getQualityGateMediaIdentity(local('1').replace('one', 'two')));
  assert.notEqual(getQualityGateMediaIdentity('/image.jpg?version=1'), getQualityGateMediaIdentity('/image.jpg?version=2'));
});
