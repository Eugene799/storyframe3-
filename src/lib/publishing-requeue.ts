export interface PublishingActionBanner {
  type: 'success' | 'error';
  message: string;
}

interface RequeuePublishingJobParams {
  job: { id: number; platform: string };
  idToken: string;
  refreshWorkspace: (idToken: string) => Promise<void>;
  setBanner: (banner: PublishingActionBanner) => void;
  setRequeuingJobId: (jobId: number | null) => void;
}

export async function requeuePublishingJob({
  job,
  idToken,
  refreshWorkspace,
  setBanner,
  setRequeuingJobId,
}: RequeuePublishingJobParams) {
  setRequeuingJobId(job.id);
  try {
    const res = await fetch('/api/auto-publisher', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        action: 'requeue_publishing_job',
        jobId: job.id,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      setBanner({
        type: 'error',
        message: data.error || 'Failed to requeue publishing job.',
      });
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
  }
}
