import PublishingJobCard, { type PublishingJob } from './PublishingJobCard.tsx';
import {
  countBlockedYouTubeJobs,
  isBlockedYouTubeJob,
  requeueBlockedYouTubeJobs,
  requeuePublishingJob,
  type PublishingActionBanner,
} from '@/src/lib/publishing-requeue.ts';

interface PublishingLedgerProps {
  jobs: PublishingJob[];
  idToken: string;
  requeuingJobId: number | null;
  setRequeuingJobId: (jobId: number | null) => void;
  setBanner: (banner: PublishingActionBanner) => void;
  refreshWorkspace: (idToken: string) => Promise<void>;
  reconnecting?: boolean;
  onReconnect?: () => void;
  onOpenEditor?: () => void;
  onOpenProviders?: () => void;
}

export default function PublishingLedger({
  jobs,
  idToken,
  requeuingJobId,
  setRequeuingJobId,
  setBanner,
  refreshWorkspace,
  reconnecting,
  onReconnect,
  onOpenEditor,
  onOpenProviders,
}: PublishingLedgerProps) {
  const blockedYouTubeCount = countBlockedYouTubeJobs(jobs);
  const failedCount = jobs.filter((j) => j.status === 'failed' || j.status === 'blocked_oauth').length;
  const bulkRequeuing =
    requeuingJobId !== null &&
    jobs.some((job) => job.id === requeuingJobId && isBlockedYouTubeJob(job));

  return (
    <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
      {failedCount > 0 && (
        <div className="rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 flex items-center justify-between gap-2">
          <span>
            Auto-Diagnostics: {failedCount} job(s) need attention — see exact fix actions below.
          </span>
          {blockedYouTubeCount > 0 && onReconnect && (
            <button
              type="button"
              disabled={reconnecting}
              onClick={onReconnect}
              className="shrink-0 font-bold text-sky-300 hover:underline cursor-pointer"
            >
              {reconnecting ? 'Opening...' : 'Refresh YouTube'}
            </button>
          )}
        </div>
      )}

      {blockedYouTubeCount > 0 && (
        <button
          type="button"
          disabled={requeuingJobId !== null}
          onClick={() =>
            requeueBlockedYouTubeJobs({
              jobs,
              idToken,
              refreshWorkspace,
              setBanner,
              setRequeuingJobId,
            })
          }
          className="w-full py-1.5 px-3 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 font-semibold text-[11px] hover:bg-amber-500/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {bulkRequeuing ? 'Requeuing blocked YouTube jobs...' : 'Requeue all blocked YouTube jobs'}
        </button>
      )}
      {jobs.map((job) => (
        <PublishingJobCard
          key={job.id}
          job={job}
          requeuing={requeuingJobId === job.id}
          reconnecting={reconnecting}
          onReconnect={onReconnect}
          onOpenEditor={onOpenEditor}
          onOpenProviders={onOpenProviders}
          onRequeue={() =>
            requeuePublishingJob({
              job,
              idToken,
              refreshWorkspace,
              setBanner,
              setRequeuingJobId,
            })
          }
        />
      ))}
    </div>
  );
}
