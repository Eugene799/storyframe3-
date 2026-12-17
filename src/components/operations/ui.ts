export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export function statusTone(status: string): string {
  if (status === 'completed' || status === 'published' || status === 'pass' || status === 'approved') {
    return 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10';
  }
  if (status === 'failed' || status === 'reject' || status === 'rejected' || status === 'fail') {
    return 'text-rose-300 border-rose-500/40 bg-rose-500/10';
  }
  if (status === 'running' || status === 'uploading' || status === 'warn' || status === 'pending_review' || status === 'changes_requested') {
    return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
  }
  return 'text-slate-300 border-slate-600 bg-slate-800/60';
}

export const inputClass =
  'w-full px-3 py-2 text-xs bg-slate-950 border border-slate-700 rounded text-slate-100';
const buttonClass =
  'px-3 py-2 text-xs font-semibold rounded border transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const primaryButton = `${buttonClass} bg-amber-500 text-slate-950 border-amber-500 hover:bg-amber-400`;
export const secondaryButton = `${buttonClass} bg-slate-800 text-slate-100 border-slate-700 hover:bg-slate-700`;
