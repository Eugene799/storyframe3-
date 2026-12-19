export interface PublishingActionBanner {
  type: 'success' | 'error';
  message: string;
}

export function isBlockedYouTubeJob(job: { status: string; platform: string }): boolean {
  return job.status === 'blocked_oauth' && job.platform.toLowerCase().includes('youtube');
}

export function countBlockedYouTubeJobs(
  jobs: Array<{ status: string; platform: string }>
): number {
  return jobs.filter(isBlockedYouTubeJob).length;
}

export function buildYouTubeReconnectBanner(blockedYouTubeJobs: number): PublishingActionBanner {
  if (blockedYouTubeJobs > 0) {
    return {
      type: 'success',
      message: `YouTube channel reconnected. Requeue your ${blockedYouTubeJobs} blocked YouTube ${
        blockedYouTubeJobs === 1 ? 'job' : 'jobs'
      } below.`,
    };
  }
  return {
    type: 'success',
    message:
      'YouTube Channel OAuth 2.0 connected and encrypted (AES-256-GCM) in Cloud SQL user_settings.',
  };
}

interface RequeuePublishingJobParams {
  job: { id: number; platform: string };
  idToken: string;
  refreshWorkspace: (idToken: string) => Promise<void>;
  setBanner: (banner: PublishingActionBanner) => void;
  setRequeuingJobId: (jobId: number | null) => void;
}

async function postRequeuePublishingJob(
  jobId: number,
  idToken: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/auto-publisher', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        action: 'requeue_publishing_job',
        jobId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      return { ok: false, error: data.error || 'Failed to requeue publishing job.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Failed to requeue publishing job.' };
  }
}

let requeueInFlight = false;

export async function requeuePublishingJob({
  job,
  idToken,
  refreshWorkspace,
  setBanner,
  setRequeuingJobId,
}: RequeuePublishingJobParams) {
  if (requeueInFlight) return;
  requeueInFlight = true;
  try {
    setRequeuingJobId(job.id);
    const result = await postRequeuePublishingJob(job.id, idToken);
    if (!result.ok) {
      setBanner({ type: 'error', message: result.error });
      return;
    }
    await refreshWorkspace(idToken);
    setBanner({
      type: 'success',
      message: `Requeued ${job.platform} post. It will publish on the next worker pass.`,
    });
  } catch {
    setBanner({
      type: 'error',
      message: 'Failed to requeue publishing job.',
    });
  } finally {
    setRequeuingJobId(null);
    requeueInFlight = false;
  }
}

interface RequeueBlockedYouTubeJobsParams {
  jobs: Array<{ id: number; platform: string; status: string }>;
  idToken: string;
  refreshWorkspace: (idToken: string) => Promise<void>;
  setBanner: (banner: PublishingActionBanner) => void;
  setRequeuingJobId: (jobId: number | null) => void;
}

export async function requeueBlockedYouTubeJobs({
  jobs,
  idToken,
  refreshWorkspace,
  setBanner,
  setRequeuingJobId,
}: RequeueBlockedYouTubeJobsParams) {
  const blockedJobs: Array<{ id: number; platform: string; status: string }> = [];
  const seenJobIds = new Set<number>();
  for (const job of jobs) {
    if (!isBlockedYouTubeJob(job) || seenJobIds.has(job.id)) continue;
    seenJobIds.add(job.id);
    blockedJobs.push(job);
  }
  if (blockedJobs.length === 0 || requeueInFlight) return;

  requeueInFlight = true;
  let requeuedCount = 0;
  const errors: string[] = [];
  try {
    for (const job of blockedJobs) {
      setRequeuingJobId(job.id);
      const result = await postRequeuePublishingJob(job.id, idToken);
      if (result.ok) requeuedCount += 1;
      else errors.push(result.error);
    }
    if (requeuedCount > 0) {
      await refreshWorkspace(idToken);
    }
    if (errors.length === 0) {
      const noun = requeuedCount === 1 ? 'job' : 'jobs';
      const pronoun = requeuedCount === 1 ? 'It' : 'They';
      setBanner({
        type: 'success',
        message: `Requeued ${requeuedCount} blocked YouTube ${noun}. ${pronoun} will publish on the next worker pass.`,
      });
    } else if (requeuedCount > 0) {
      setBanner({
        type: 'error',
        message: `Requeued ${requeuedCount} of ${blockedJobs.length} blocked YouTube jobs. ${errors[0]}`,
      });
    } else {
      setBanner({ type: 'error', message: errors[0] });
    }
  } catch {
    setBanner({
      type: 'error',
      message:
        requeuedCount > 0
          ? `Requeued ${requeuedCount} of ${blockedJobs.length} blocked YouTube jobs, but the workspace refresh failed.`
          : 'Failed to requeue publishing job.',
    });
  } finally {
    setRequeuingJobId(null);
    requeueInFlight = false;
  }
}
