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
}

export default function PublishingJobCard({
  job,
  requeuing,
  onRequeue,
  reconnecting = false,
  onReconnect,
}: PublishingJobCardProps) {
  const canReconnectYouTube =
    job.status === 'blocked_oauth' &&
    job.platform.toLowerCase().includes('youtube') &&
    typeof onReconnect === 'function';

  return (
    <div className="p-3 rounded bg-slate-950 border border-slate-800 text-xs space-y-1">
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
      {job.status === 'blocked_oauth' && job.errorMessage && (
        <p className="text-[11px] text-amber-300/90 leading-snug break-words">
          {job.errorMessage}
        </p>
      )}
      {canReconnectYouTube && (
        <button
          type="button"
          disabled={reconnecting}
          onClick={onReconnect}
          className="mt-1.5 w-full py-1.5 px-3 rounded bg-sky-500/20 border border-sky-500/40 text-sky-300 font-semibold text-[11px] hover:bg-sky-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {reconnecting ? 'Opening YouTube...' : 'Reconnect YouTube'}
        </button>
      )}
      {(job.status === 'failed' || job.status === 'blocked_oauth') && (
        <button
          type="button"
          disabled={requeuing}
          onClick={onRequeue}
          className="mt-1.5 w-full py-1.5 px-3 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold text-[11px] hover:bg-amber-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {requeuing ? 'Requeuing...' : 'Requeue'}
        </button>
      )}
    </div>
  );
}
