import Link from 'next/link';
import { Film, ArrowLeft } from 'lucide-react';

export default function StudioNotFoundPage() {
  return (
    <div className="min-h-screen bg-[#07090F] text-[#F1F5F9] flex items-center justify-center p-6">
      <div className="w-full max-w-md border border-white/10 bg-[#0F1420] p-8 text-center shadow-2xl">
        <div className="w-12 h-12 mx-auto mb-5 bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
          <Film className="w-6 h-6" />
        </div>
        <p className="text-[11px] uppercase tracking-[0.25em] text-amber-400 font-semibold mb-2">
          404 · Reel Not Found
        </p>
        <h1 className="text-2xl font-semibold text-white mb-3">
          This studio route does not exist
        </h1>
        <p className="text-sm text-slate-400 leading-relaxed mb-7">
          The page or production link you requested could not be found. Head back to
          StoryFrame AI Studio to access your projects and timeline editor.
        </p>
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Return to StoryFrame Studio
        </Link>
      </div>
    </div>
  );
}
