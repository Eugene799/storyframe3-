'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';

export default function StudioErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('StoryFrame Studio runtime boundary caught error:', error);
  }, [error]);

  return (
    <div className="min-h-screen bg-[#07090F] text-[#F1F5F9] flex items-center justify-center p-6">
      <div className="w-full max-w-lg border border-white/10 bg-[#0F1420] p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.2em] text-amber-400 font-semibold">
              StoryFrame AI Recovery
            </p>
            <h1 className="text-xl font-semibold text-white">
              Workspace Interrupted
            </h1>
          </div>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed mb-6">
          Something unexpected interrupted this view. Your projects, scenes, and saved
          renders remain safely stored in the studio database.
        </p>

        {error?.digest && (
          <div className="mb-6 px-3 py-2 bg-black/40 border border-white/10 text-xs font-mono text-slate-400">
            Reference ID: {error.digest}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Retry Workspace
          </button>
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-4 py-2.5 border border-white/15 hover:bg-white/5 text-slate-200 font-medium text-sm transition-colors"
          >
            <Home className="w-4 h-4" />
            Return to Studio
          </Link>
        </div>
      </div>
    </div>
  );
}
