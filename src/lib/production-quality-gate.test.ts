import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCaptionCues } from './production-quality-gate.ts';

test('caption QA accepts cue text that matches narration despite punctuation and case differences', () => {
  const result = checkCaptionCues(
    [
      { text: 'The river bends', startSec: 0, endSec: 1.2 },
      { text: 'toward the old bridge.', startSec: 1.2, endSec: 2.4 },
    ],
    3,
    'Narrator: The river bends toward the old bridge. [soft wind]'
  );

  assert.equal(result.problems.length, 0);
});

test('caption QA flags captions that do not match the spoken narration', () => {
  const result = checkCaptionCues(
    [{ text: 'A dog barks beside the gift bag.', startSec: 0, endSec: 2 }],
    3,
    'Mara opens the blue parcel beside the fireplace.'
  );

  assert.ok(result.problems.some((problem) => problem.message.includes('does not match')));
});

test('caption QA compares non-Latin narration and rejects cues with no spoken words', () => {
  const nonLatinMismatch = checkCaptionCues(
    [{ text: 'Собака лает у подарочной сумки.', startSec: 0, endSec: 2 }],
    3,
    'Мара открывает синюю посылку у камина.'
  );
  assert.ok(nonLatinMismatch.problems.some((problem) => problem.message.includes('does not match')));

  const emptyCaptionText = checkCaptionCues(
    [{ text: '—', startSec: 0, endSec: 2 }],
    3,
    'A complete spoken sentence.'
  );
  assert.ok(emptyCaptionText.problems.some((problem) => problem.message.includes('does not match')));
});

test('caption QA still reports missing and overlapping cue defects', () => {
  const missing = checkCaptionCues([], 3, 'A complete spoken sentence.');
  assert.ok(missing.problems.some((problem) => problem.message.includes('missing')));

  const overlapping = checkCaptionCues(
    [
      { text: 'A complete', startSec: 0, endSec: 1.5 },
      { text: 'spoken sentence.', startSec: 1.2, endSec: 2.5 },
    ],
    3,
    'A complete spoken sentence.'
  );
  assert.ok(overlapping.problems.some((problem) => problem.code === 'subtitle_overlap'));
});
