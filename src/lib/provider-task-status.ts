export function getInitialProviderTaskStatus(
  providerUsed: string,
  videoUrl: string | null | undefined
): 'pending' | 'completed' {
  if (providerUsed.includes('videogen_queued') || providerUsed.includes('everypixel_queued')) {
    return 'pending';
  }
  return videoUrl ? 'completed' : 'pending';
}
