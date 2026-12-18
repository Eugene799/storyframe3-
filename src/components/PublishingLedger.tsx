import PublishingJobCard, { type PublishingJob } from './PublishingJobCard.tsx';
import {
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
}

export default function PublishingLedger({
  jobs,
  idToken,
  requeuingJobId,
  setRequeuingJobId,
  setBanner,
  refreshWorkspace,
}: PublishingLedgerProps) {
  return (
    <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
      {jobs.map((job) => (
        <PublishingJobCard
          key={job.id}
          job={job}
          requeuing={requeuingJobId === job.id}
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
