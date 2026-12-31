import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchProjectScenes } from './project-scenes.ts';

test('loads every page and sorts by scene order instead of ID', async () => {
  const urls: string[] = [];
  const request: typeof fetch = async (input, init) => {
    urls.push(String(input));
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer token');
    const page = urls.length === 1
      ? { scenes: [{ id: 1, projectId: 7, sceneNumber: 2 }], nextAfterId: 1 }
      : { scenes: [{ id: 2, projectId: 7, sceneNumber: 1 }], nextAfterId: null };
    return Response.json(page);
  };
  const result = await fetchProjectScenes(7, 'token', new AbortController().signal, request);
  assert.deepEqual(result.map((scene) => scene.id), [2, 1]);
  assert.deepEqual(urls, ['/api/scenes?projectId=7&afterId=0', '/api/scenes?projectId=7&afterId=1']);
});

test('does not expose partial or foreign-project pages on failure', async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls += 1;
    return Response.json(calls === 1
      ? { scenes: [{ id: 1, projectId: 7, sceneNumber: 1 }], nextAfterId: 1 }
      : { scenes: [{ id: 2, projectId: 8, sceneNumber: 2 }], nextAfterId: null });
  };
  await assert.rejects(fetchProjectScenes(7, 'token', new AbortController().signal, request), /invalid or out-of-order/);
});

test('rejects invalid cursors rather than looping', async () => {
  const request: typeof fetch = async () => Response.json({ scenes: [], nextAfterId: 1 });
  await assert.rejects(fetchProjectScenes(7, 'token', new AbortController().signal, request), /invalid cursor/);
});
