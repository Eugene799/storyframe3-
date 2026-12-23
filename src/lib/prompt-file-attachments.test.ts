import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composePromptWithAttachments,
  detectPromptFileFormat,
  formatAttachmentBytes,
  getFirstAttachmentTitle,
  hasApplicableFormOverrides,
  MAX_COMPOSED_PROMPT_CHARS,
  MAX_PROMPT_ATTACHMENT_BYTES,
  parsePromptFileContent,
  summarizeJsonOverrides,
} from './prompt-file-attachments.ts';

test('parses structured JSON storyboard with overrides, story bible, and scenes', () => {
  const sampleJson = JSON.stringify({
    title: 'Solid-State Batteries Explained',
    prompt: 'A high-retention vertical explainer comparing liquid lithium-ion cells to ceramic solid electrolytes.',
    formatType: 'short',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: {
      label: 'Cinematic Documentary',
      aiStyle: 'Clean studio macro photography with warm tungsten rim light',
    },
    targetPlatform: 'YouTube Shorts',
    voiceName: 'kore',
    visualPacing: 'fast',
    budgetCapUsd: 2.5,
    story_bible: {
      protagonist: 'Transparent battery cutaway model on brushed aluminum workbench',
      palette: 'Deep slate, warm copper, clean ice blue',
    },
    scenes: [
      {
        title: 'Hook',
        narration: 'Why do phone batteries catch fire when punctured?',
        visual_prompt: 'Close-up macro shot of glowing battery cell cross-section',
      },
      {
        title: 'Breakthrough',
        narration: 'Solid ceramic separators stop dendrites before a short circuit can start.',
        visual_prompt: 'Crystalline white ceramic barrier blocking metallic filaments',
      },
    ],
  });

  const result = parsePromptFileContent({
    name: 'battery-brief.json',
    content: sampleJson,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.attachment.format, 'json');
  assert.equal(result.attachment.sceneCount, 2);
  assert.equal(result.attachment.hasStoryBible, true);
  assert.equal(result.attachment.overrides?.title, 'Solid-State Batteries Explained');
  assert.equal(result.attachment.overrides?.formatType, 'short_form');
  assert.equal(result.attachment.overrides?.targetDurationSec, 60);
  assert.equal(result.attachment.overrides?.aspectRatio, '9:16');
  assert.equal(result.attachment.overrides?.visualStyle, 'Cinematic Documentary');
  assert.equal(
    result.attachment.overrides?.customAiStyle,
    'Clean studio macro photography with warm tungsten rim light'
  );
  assert.equal(result.attachment.overrides?.voiceName, 'Kore');
  assert.equal(result.attachment.overrides?.visualPacing, 'FAST');
  assert.equal(result.attachment.overrides?.budgetCapUsd, 2.5);
  assert.equal(hasApplicableFormOverrides(result.attachment.overrides), true);
  assert.ok(summarizeJsonOverrides(result.attachment.overrides).includes('9:16'));
  assert.match(result.attachment.extractedText, /Story Bible:/);
  assert.match(result.attachment.extractedText, /Scene 1: \[Hook\]/);
  assert.equal(getFirstAttachmentTitle([result.attachment]), 'Solid-State Batteries Explained');
});

test('returns a clear error when JSON syntax is malformed', () => {
  const result = parsePromptFileContent({
    name: 'broken.json',
    content: '{ "title": "Oops", invalid }',
  });

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, /Could not parse "broken\.json" as JSON/);
});

test('parses top-level JSON scene arrays cleanly', () => {
  const result = parsePromptFileContent({
    name: 'beats.json',
    content: JSON.stringify([
      { title: 'Opening', narration: 'Rain hits the studio glass.', visual: 'Wide window at dusk' },
      { title: 'Turn', narration: 'One sketch changes the blueprint.', visual: 'Hands sketching on vellum' },
    ]),
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.attachment.sceneCount, 2);
  assert.match(result.attachment.extractedText, /Scene 1: \[Opening\]/);
  assert.match(result.attachment.extractedText, /Scene 2: \[Turn\]/);
});

test('parses SRT and VTT captions by stripping timestamps and keeping spoken narration', () => {
  const srt = [
    '1',
    '00:00:00,000 --> 00:00:03,200',
    '<i>Every ocean wave</i> carries energy from miles away.',
    '',
    '2',
    '00:00:03,200 --> 00:00:06,500',
    'Engineers are now turning that rhythm into clean power.',
  ].join('\n');

  const result = parsePromptFileContent({
    name: 'narration.srt',
    content: srt,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.attachment.format, 'srt');
  assert.equal(result.attachment.summary, '2 caption cues');
  assert.equal(
    result.attachment.extractedText,
    'Every ocean wave carries energy from miles away. Engineers are now turning that rhythm into clean power.'
  );
});

test('parses CSV storyboards with quoted commas cleanly', () => {
  const csv = [
    'Scene,Narration,Visual',
    '1,"First, show the empty workshop",Wide shot of wooden workbench',
    '2,"Then, spark the lathe",Close-up macro sparks flying',
  ].join('\n');

  const result = parsePromptFileContent({
    name: 'shotlist.csv',
    content: csv,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.attachment.format, 'csv');
  assert.equal(result.attachment.summary, '2 rows');
  assert.match(result.attachment.extractedText, /Row 1: Scene: 1 \| Narration: First, show the empty workshop/);
});

test('supports markdown, text, yaml, and xml and rejects unsupported or oversized files', () => {
  assert.equal(detectPromptFileFormat('notes.md'), 'markdown');
  assert.equal(detectPromptFileFormat('config.yml'), 'yaml');
  assert.equal(detectPromptFileFormat('outline.xml'), 'xml');
  assert.equal(detectPromptFileFormat('movie.mp4', 'video/mp4'), null);

  const unsupported = parsePromptFileContent({
    name: 'archive.zip',
    content: 'PK\u0003\u0004',
  });
  assert.equal(unsupported.ok, false);

  const oversized = parsePromptFileContent({
    name: 'huge.txt',
    content: 'a'.repeat(100),
    sizeBytes: MAX_PROMPT_ATTACHMENT_BYTES + 1,
  });
  assert.equal(oversized.ok, false);
  assert.equal(formatAttachmentBytes(1536), '1.5 KB');
});

test('composes typed prompt alongside attached files and supports file-only prompts', () => {
  const jsonParsed = parsePromptFileContent({
    name: 'brief.json',
    content: JSON.stringify({ title: 'Deep Sea Vent', prompt: 'Explore hydrothermal ecosystems.' }),
  });
  const txtParsed = parsePromptFileContent({
    name: 'notes.txt',
    content: 'Keep pacing calm and cinematic.',
  });

  assert.equal(jsonParsed.ok, true);
  assert.equal(txtParsed.ok, true);
  if (!jsonParsed.ok || !txtParsed.ok) return;

  const combined = composePromptWithAttachments('Make this a 45-second vertical reel.', [
    jsonParsed.attachment,
    txtParsed.attachment,
  ]);
  assert.match(combined, /^Make this a 45-second vertical reel\./);
  assert.match(combined, /\[Attached JSON File: brief\.json\]/);
  assert.match(combined, /\[Attached TEXT File: notes\.txt\]/);
  assert.ok(combined.length <= MAX_COMPOSED_PROMPT_CHARS + 100);

  const fileOnly = composePromptWithAttachments('', [jsonParsed.attachment]);
  assert.match(fileOnly, /^\[Attached JSON File: brief\.json\]/);
});
