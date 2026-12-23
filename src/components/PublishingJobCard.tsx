import { diagnosePublishingJobFailure } from '@/src/lib/retention-and-publish-diagnostics.ts';

export interface PublishingJob {
  id: number;
  platform: string;
  title: string;
  privacyStatus: string;
  publishedUrl?: string | null;
  status: string;
  errorMessage?: string | null;
}

interface PublishingJobCardProps {
  job: PublishingJob;
  requeuing: boolean;
  onRequeue: () => void;
  reconnecting?: boolean;
  onReconnect?: () => void;
  onOpenEditor?: () => void;
  onOpenProviders?: () => void;
}

export default function PublishingJobCard({
  job,
  requeuing,
  onRequeue,
  reconnecting = false,
  onReconnect,
  onOpenEditor,
  onOpenProviders,
}: PublishingJobCardProps) {
  const diagnosis = diagnosePublishingJobFailure(job);
  const canReconnectYouTube =
    (job.status === 'blocked_oauth' || diagnosis?.fixAction === 'reconnect_youtube') &&
    job.platform.toLowerCase().includes('youtube') &&
    typeof onReconnect === 'function';

  return (
    <div className="p-3 rounded bg-slate-950 border border-slate-800 text-xs space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-white">{job.platform}</span>
        <span
          className={`font-mono text-[11px] ${
            job.status === 'blocked_oauth' || job.status === 'needs_review'
              ? 'text-amber-400'
              : job.status === 'failed'
              ? 'text-rose-400'
              : 'text-emerald-400'
          }`}
        >
          {job.status.toUpperCase()}
        </span>
      </div>
      <div className="text-slate-200 font-medium truncate">{job.title}</div>
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>Privacy: {job.privacyStatus}</span>
        {job.publishedUrl && (
          <span className="font-mono text-sky-400 truncate max-w-[180px]">
            {job.publishedUrl}
          </span>
        )}
      </div>

      {/* Auto-Diagnosed Failure Cause + Actionable Fix Guidance */}
      {diagnosis && (
        <div
          className={`rounded border p-2 space-y-1 text-[11px] ${
            job.status === 'blocked_oauth'
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="font-semibold">{diagnosis.headline}</div>
          <p className="text-[11px] opacity-90 leading-snug">{diagnosis.explanation}</p>
          {job.errorMessage && (
            <p className="font-mono text-[10px] opacity-75 break-words">
              Detail: {job.errorMessage}
            </p>
          )}
        </div>
      )}

      {canReconnectYouTube && (
        <button
          type="button"
          disabled={reconnecting}
          onClick={onReconnect}
          className="mt-1 w-full py-1.5 px-3 rounded bg-sky-500/20 border border-sky-500/40 text-sky-300 font-semibold text-[11px] hover:bg-sky-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {reconnecting ? 'Opening YouTube...' : 'Reconnect YouTube & Refresh Token'}
        </button>
      )}

      {diagnosis?.fixAction === 'open_editor' && onOpenEditor && (
        <button
          type="button"
          onClick={onOpenEditor}
          className="mt-1 w-full py-1.5 px-3 rounded bg-violet-500/20 border border-violet-500/40 text-violet-200 font-semibold text-[11px] hover:bg-violet-500/30 transition-colors cursor-pointer"
        >
          {diagnosis.fixButtonLabel}
        </button>
      )}

      {diagnosis?.fixAction === 'open_providers' && onOpenProviders && (
        <button
          type="button"
          onClick={onOpenProviders}
          className="mt-1 w-full py-1.5 px-3 rounded bg-sky-500/20 border border-sky-500/40 text-sky-200 font-semibold text-[11px] hover:bg-sky-500/30 transition-colors cursor-pointer"
        >
          {diagnosis.fixButtonLabel}
        </button>
      )}

      {(job.status === 'failed' || job.status === 'blocked_oauth') && (
        <button
          type="button"
          disabled={requeuing}
          onClick={onRequeue}
          className="mt-1 w-full py-1.5 px-3 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold text-[11px] hover:bg-amber-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {requeuing ? 'Requeuing...' : 'Requeue & Retry Now'}
        </button>
      )}
    </div>
  );
}
