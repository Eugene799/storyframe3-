/**
 * Returns the full SRT saved on a publishing job. Older rows only stored a
 * preview in tagsJson, so fall back to that preview when the column is empty.
 */
export function resolveScheduledJobSubtitles(row: {
  subtitlesSrt?: string | null;
  tagsJson?: unknown;
}): string {
  if (typeof row.subtitlesSrt === 'string' && row.subtitlesSrt.trim()) {
    return row.subtitlesSrt;
  }
  const meta = (row.tagsJson || {}) as { subtitles_srt_preview?: unknown };
  return typeof meta.subtitles_srt_preview === 'string' ? meta.subtitles_srt_preview : '';
}
