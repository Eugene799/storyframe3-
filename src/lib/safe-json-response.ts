/**
 * Reads and parses an upstream JSON response without exceeding a byte budget.
 * This module intentionally uses only Web APIs so it is safe to import from client code.
 * Oversized, empty, unreadable, and malformed responses return null; JSON is never truncated.
 */
export async function readJsonResponseWithLimit<T = unknown>(
  response: Response,
  maxBytes: number
): Promise<T | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !response.body) return null;

  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const declared = Number(declaredLength);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return null;
    }
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value.slice());
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return null;
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}
