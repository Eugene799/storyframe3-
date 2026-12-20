/**
 * Next.js runs this once when the Node server starts. It starts the durable
 * render worker and the due-publishing timer, so both run without a user request.
 *
 * Next.js compiles this file for the Edge runtime too. Keep the Node-only
 * imports inside the NEXT_RUNTIME check so the Edge bundle drops them.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NEXT_PHASE === 'phase-production-build') return;
    if (!process.env.SQL_HOST && !process.env.DATABASE_URL) return;

    try {
      const { startRenderWorker } = await import('./src/lib/render-worker.ts');
      startRenderWorker();
    } catch (error) {
      console.error('[render-worker] Could not start the render queue worker:', error);
    }

    try {
      const { startPublishingWorker } = await import('./src/lib/publishing-worker.ts');
      startPublishingWorker();
    } catch (error) {
      console.error('[publishing-worker] Could not start the publishing timer:', error);
    }
  }
}
