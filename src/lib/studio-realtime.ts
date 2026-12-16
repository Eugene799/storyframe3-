export interface StudioFingerprintInput {
  creditsRemaining?: number | null;
  planTier?: string | null;
  projectsCount: number;
  latestProjectUpdatedAt?: string | null;
  renderJobsSignature: string;
  publishingJobsSignature: string;
  generationJobsCount: number;
  generationJobsSignature?: string;
  assetsCount: number;
  providerUsageCount: number;
  creditTransactionsCount: number;
}

/**
 * Produces a deterministic lightweight state signature so the SSE stream only
 * emits `workspace_update` payloads when real Cloud SQL records change.
 */
export function computeStudioStateFingerprint(input: StudioFingerprintInput): string {
  return [
    String(input.creditsRemaining ?? 0),
    String(input.planTier || 'draft_starter'),
    String(input.projectsCount),
    String(input.latestProjectUpdatedAt || ''),
    input.renderJobsSignature,
    input.publishingJobsSignature,
    String(input.generationJobsCount),
    input.generationJobsSignature || '',
    String(input.assetsCount),
    String(input.providerUsageCount),
    String(input.creditTransactionsCount),
  ].join('|');
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

/**
 * Incremental Server-Sent Events parser for `fetch()` ReadableStream consumers.
 * Handles arbitrary chunk boundaries and keepalive comments (`: ...`).
 */
export function consumeSseBuffer(
  buffer: string
): { events: ParsedSseEvent[]; remainder: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: ParsedSseEvent[] = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join('\n') });
    }
  }

  return { events, remainder };
}
