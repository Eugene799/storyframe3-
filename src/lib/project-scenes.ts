interface ProjectScene {
  id: number;
  projectId: number;
  sceneNumber: number;
}

export async function fetchProjectScenes<T extends ProjectScene>(
  projectId: number,
  token: string,
  signal: AbortSignal,
  request: typeof fetch = fetch
): Promise<T[]> {
  const result: T[] = [];
  let afterId = 0;
  for (;;) {
    const response = await request(`/api/scenes?projectId=${projectId}&afterId=${afterId}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    const data: { scenes?: T[]; nextAfterId?: number | null; error?: string } =
      await response.json();
    if (!response.ok) throw new Error(data.error || `Scene request failed (${response.status}).`);
    if (!Array.isArray(data.scenes) || data.nextAfterId === undefined) {
      throw new Error('The project scene response was incomplete.');
    }
    let lastId = afterId;
    for (const scene of data.scenes) {
      if (scene.projectId !== projectId || !Number.isSafeInteger(scene.id) || scene.id <= lastId) {
        throw new Error('The project scene response contained invalid or out-of-order scenes.');
      }
      result.push(scene);
      lastId = scene.id;
    }
    if (data.nextAfterId === null) break;
    if (data.nextAfterId !== lastId || lastId <= afterId) {
      throw new Error('The project scene response contained an invalid cursor.');
    }
    afterId = lastId;
  }
  return result.sort((a, b) => a.sceneNumber - b.sceneNumber || a.id - b.id);
}
