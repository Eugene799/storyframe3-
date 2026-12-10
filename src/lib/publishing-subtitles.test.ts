import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveScheduledJobSubtitles } from './publishing-subtitles.ts';

test('scheduled jobs use the saved SRT and keep the legacy preview fallback', () => {
  const saved = '1\n00:00:00,000 --> 00:00:02,000\nSaved subtitle line';

  assert.equal(resolveScheduledJobSubtitles({ subtitlesSrt: saved }), saved);
  assert.equal(
    resolveScheduledJobSubtitles({
      subtitlesSrt: '',
      tagsJson: { subtitles_srt_preview: 'Legacy preview line' },
    }),
    'Legacy preview line'
  );
  assert.equal(resolveScheduledJobSubtitles({ subtitlesSrt: null }), '');
});
