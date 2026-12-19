'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('StoryFrame global error boundary caught:', error);
  }, [error]);

  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#07090F] text-[#F1F5F9] flex items-center justify-center p-6 antialiased">
        <div className="w-full max-w-lg border border-white/10 bg-[#0F1420] p-8 shadow-2xl space-y-5">
          <div>
            <p className="text-[11px] uppercase tracking-[0.2em] text-amber-400 font-semibold">
              StoryFrame AI Recovery
            </p>
            <h1 className="text-xl font-semibold text-white mt-1">
              Studio Session Interrupted
            </h1>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed">
            A temporary runtime error interrupted rendering. Click below to reload the workspace cleanly.
          </p>
          {error?.digest && (
            <div className="px-3 py-2 bg-black/40 border border-white/10 text-xs font-mono text-slate-400">
              Reference ID: {error.digest}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
            >
              Reload Workspace
            </button>
            <button
              type="button"
              onClick={() => window.location.assign('/')}
              className="px-4 py-2.5 border border-white/15 hover:bg-white/5 text-slate-200 font-medium text-sm transition-colors cursor-pointer"
            >
              Return Home
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
