import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AUTOPILOT_STAGE_DEFINITIONS,
  analyzePromptReadiness,
  buildAutopilotProductionSpec,
  deriveAutopilotTitle,
} from './autopilot-engine.ts';

test('Autopilot uses the checkpointed production pipeline instead of the legacy engine', () => {
  const routeSource = readFileSync(
    fileURLToPath(new URL('../../app/api/studio/autopilot/route.ts', import.meta.url)),
    'utf8'
  );
  const servicesSource = readFileSync(
    fileURLToPath(new URL('./autopilot-route-services.ts', import.meta.url)),
    'utf8'
  );
  assert.match(routeSource, /from ['"]@\/src\/lib\/autopilot-route-services\.ts['"]/);
  assert.match(servicesSource, /from ['"]\.\/production-pipeline\.ts['"]/);
  assert.doesNotMatch(`${routeSource}\n${servicesSource}`, /multi-agent-engine/);
});

test('AUTOPILOT_STAGE_DEFINITIONS covers all 6 zero-intervention stages in strict order', () => {
  assert.equal(AUTOPILOT_STAGE_DEFINITIONS.length, 6);
  assert.deepEqual(
    AUTOPILOT_STAGE_DEFINITIONS.map((s) => s.id),
    [
      'brief_and_plan',
      'script_and_storyboard',
      'visuals_and_voice',
      'mp4_compile',
      'metadata_and_subtitles',
      'publish_package_ready',
    ]
  );
  AUTOPILOT_STAGE_DEFINITIONS.forEach((stage, idx) => {
    assert.equal(stage.order, idx + 1);
  });
});

test('deriveAutopilotTitle strips filler prompt instructions and caps cleanly', () => {
  assert.equal(
    deriveAutopilotTitle('Create a 60 second video about how solar sails reach 20% light speed.'),
    'How solar sails reach 20% light speed'
  );
  const longTitle = deriveAutopilotTitle(
    'Please generate a documentary explaining the complete metallurgical and thermodynamic engineering tolerances required for orbital reentry heat shields across multiple decades'
  );
  assert.ok(longTitle.length <= 68);
  assert.ok(longTitle.length >= 10);
});

test('buildAutopilotProductionSpec infers short-form vertical vs long-form landscape from prompt alone', () => {
  const shortSpec = buildAutopilotProductionSpec(
    'Make a 90 second TikTok breakdown showing how timber skyscrapers store carbon with crisp architectural shots'
  );
  assert.equal(shortSpec.formatType, 'short_form');
  assert.equal(shortSpec.targetDurationSec, 90);
  assert.equal(shortSpec.aspectRatio, '9:16');
  assert.equal(shortSpec.targetPlatform, 'TikTok');
  assert.equal(shortSpec.visualStyle, 'Cinematic Architectural Realism');
  assert.equal(shortSpec.sceneCount, 15);
  assert.equal(shortSpec.estimatedCreditsRequired, 15 * 5 + 10); // 5 credits/scene fast_preview + 10 MP4 render

  const docSpec = buildAutopilotProductionSpec(
    'Produce a 5 minute YouTube documentary exploring deep ocean hydrothermal vent robotics with sci-fi lighting'
  );
  assert.equal(docSpec.formatType, 'long_form');
  assert.equal(docSpec.targetDurationSec, 300);
  assert.equal(docSpec.aspectRatio, '16:9');
  assert.equal(docSpec.targetPlatform, 'YouTube');
  assert.equal(docSpec.visualStyle, 'Anamorphic Sci-Fi Noir');
  assert.equal(docSpec.voiceName, 'Charon');
  assert.equal(docSpec.sceneCount, 50);
  assert.equal(docSpec.estimatedCreditsRequired, 50 * 5 + 10);

  const hydrationSpec = buildAutopilotProductionSpec(
    'Create a 60-second vertical explainer showing why morning hydration sharpens focus within 20 minutes, pairing calm cellular analogies with high-contrast studio macro imagery.'
  );
  assert.equal(hydrationSpec.formatType, 'short_form');
  assert.equal(hydrationSpec.targetDurationSec, 60);
  assert.equal(hydrationSpec.aspectRatio, '9:16');
  assert.equal(hydrationSpec.sceneCount, 10);
  assert.equal(hydrationSpec.estimatedCreditsRequired, 60);
});

test('buildAutopilotProductionSpec rejects underspecified prompts and honors explicit overrides', () => {
  assert.throws(() => buildAutopilotProductionSpec('hi'), /at least 8 characters/);

  const custom = buildAutopilotProductionSpec(
    'Staying hydrated sharpens afternoon cognitive output and metabolic recovery.',
    {
      title: 'Hydration Science 101',
      aspectRatio: '16:9',
      qualityTier: 'standard',
      targetDurationSec: 60,
      budgetCapUsd: 4.5,
    }
  );
  assert.equal(custom.title, 'Hydration Science 101');
  assert.equal(custom.aspectRatio, '16:9');
  assert.equal(custom.qualityTier, 'standard');
  assert.equal(custom.budgetCapUsd, 4.5);
  assert.equal(custom.estimatedCreditsRequired, 10 * 10 + 10); // standard = 10/scene * 10 + 10 render
});

test('analyzePromptReadiness accurately flags missing visual or goal cues without fake scores', () => {
  const weak = analyzePromptReadiness('Coffee story');
  assert.equal(weak.hasClearSubject, false);
  assert.equal(weak.hasVisualCues, false);
  assert.ok(weak.suggestions.length >= 3);

  const strong = analyzePromptReadiness(
    'Create a 60s vertical reel explaining why espresso extraction pressure changes flavor using cinematic macro studio shots.'
  );
  assert.equal(strong.hasClearSubject, true);
  assert.equal(strong.hasVisualCues, true);
  assert.equal(strong.hasAudienceOrGoal, true);
  assert.equal(strong.hasPacingOrDurationCue, true);
  assert.equal(strong.suggestions.length, 0);

  const stylizedSpec = buildAutopilotProductionSpec(
    'Create a 60s 9:16 3D animated story about a folded paper fox sailing a wooden boat down a sunlit canal.'
  );
  assert.equal(
    stylizedSpec.visualStyle,
    'stylized 3D animated film still, consistent character design, cohesive materials, soft cinematic lighting'
  );
});
