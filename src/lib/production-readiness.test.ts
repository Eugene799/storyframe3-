import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessSceneMedia,
  summarizeSceneAssessments,
} from './production-readiness.ts';
import { compileRealMp4MasterFromScenes } from './media-compiler.ts';

test('production readiness accepts stored keyframes and real narration', () => {
  const assessment = assessSceneMedia(
    {
      sceneNumber: 1,
      imageObjectKey: 'projects/1/scenes/scene_01_keyframe.png',
      audioObjectKey: 'projects/1/audio/scene_01_narration.wav',
    },
    {
      imageProviders: ['cloudflare_workers_ai'],
      audioProviders: ['elevenlabs'],
    }
  );

  assert.equal(assessment.visualSource, 'stored');
  assert.equal(assessment.voiceSource, 'stored');
  assert.equal(assessment.productionReady, true);
  assert.deepEqual(assessment.blockers, []);
});

test('production readiness accepts real remote media', () => {
  const assessment = assessSceneMedia({
    sceneNumber: 2,
    imageUrl: 'https://images.example.com/scene-2.jpg',
    audioClipUrl: 'https://audio.example.com/scene-2.mp3',
  });

  assert.equal(assessment.visualSource, 'remote');
  assert.equal(assessment.voiceSource, 'remote');
  assert.equal(assessment.productionReady, true);
});

test('production readiness rejects bundled keyframes and synthetic voice', () => {
  const assessment = assessSceneMedia(
    {
      sceneNumber: 3,
      imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
      audioObjectKey: 'projects/1/audio/scene_03_narration.wav',
    },
    { audioProviders: ['storyframe_dsp_fallback'] }
  );

  assert.equal(assessment.visualSource, 'bundled_placeholder');
  assert.equal(assessment.voiceSource, 'synthetic_placeholder');
  assert.equal(assessment.productionReady, false);
  assert.match(assessment.blockers.join(' '), /bundled placeholder keyframe/);
  assert.match(assessment.blockers.join(' '), /synthetic placeholder voice/);
});

test('project readiness lists every scene that blocks the render', () => {
  const readiness = summarizeSceneAssessments([
    assessSceneMedia(
      {
        sceneNumber: 1,
        imageObjectKey: 'projects/1/scenes/scene_01_keyframe.png',
        audioObjectKey: 'projects/1/audio/scene_01_narration.wav',
      },
      { imageProviders: ['pexels'], audioProviders: ['elevenlabs'] }
    ),
    assessSceneMedia(
      {
        sceneNumber: 2,
        imageObjectKey: 'projects/1/scenes/scene_02_keyframe.png',
        audioObjectKey: 'projects/1/audio/scene_02_narration.wav',
      },
      { imageProviders: ['pexels'], audioProviders: ['storyframe_dsp_fallback'] }
    ),
    assessSceneMedia({ sceneNumber: 3 }),
  ]);

  assert.equal(readiness.ready, false);
  assert.equal(readiness.sceneCount, 3);
  assert.deepEqual(readiness.syntheticVoiceScenes, [2]);
  assert.deepEqual(readiness.missingVisualScenes, [3]);
  assert.deepEqual(readiness.missingVoiceScenes, [2, 3]);
  assert.equal(readiness.blockers.length, 3);
});

test('an empty project cannot pass the production gate', () => {
  const readiness = summarizeSceneAssessments([]);

  assert.equal(readiness.ready, false);
  assert.deepEqual(readiness.blockers, [
    'The project has no scenes. Add scenes before rendering.',
  ]);
});

test('production compiler rejects a bundled placeholder visual', async () => {
  await assert.rejects(
    compileRealMp4MasterFromScenes({
      scenes: [
        {
          sceneNumber: 1,
          title: 'Placeholder Scene',
          durationSec: 2,
          cameraMovement: 'Slow Dolly In',
          imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
        },
      ],
      requireSceneMedia: true,
    }),
    /bundled placeholder|production keyframe/
  );
});
