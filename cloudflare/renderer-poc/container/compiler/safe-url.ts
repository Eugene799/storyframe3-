import { isIP } from 'node:net';
import { Buffer } from 'node:buffer';

function isBlockedIpv4(host: string): boolean {
  const [a, b, c] = host.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}


export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes: number
): Promise<Buffer | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !response.body) return null;
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const declared = Number(declaredLength);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) return null;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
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
      chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
  return totalBytes > 0 ? Buffer.concat(chunks, totalBytes) : null;
}

export function validateSafeExternalUrl(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { valid: false, reason: "Only HTTP/HTTPS protocols are permitted." };
    }
    if (parsed.username || parsed.password || parsed.port) {
      return { valid: false, reason: "Embedded credentials and custom ports are not permitted." };
    }
    const rawHostname = parsed.hostname.toLowerCase();
    const hostname = (rawHostname.startsWith("[") && rawHostname.endsWith("]")
      ? rawHostname.slice(1, -1)
      : rawHostname).replace(/\.$/, "");
    if (hostname === "localhost" || hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") || hostname.endsWith(".internal") ||
        hostname === "metadata" || hostname === "metadata.google.internal") {
      return { valid: false, reason: "Internal or metadata host is not permitted." };
    }
    const ipVersion = isIP(hostname);
    if (ipVersion === 4 && isBlockedIpv4(hostname)) {
      return { valid: false, reason: "Private or special-use IP address is not permitted." };
    }
    if (ipVersion === 6 && (
      hostname === "::" || hostname === "::1" ||
      hostname.startsWith("fc") || hostname.startsWith("fd") ||
      /^fe[89ab]/.test(hostname) || hostname.startsWith("ff") ||
      hostname.startsWith("::ffff:") || hostname.startsWith("2001:db8:") ||
      hostname.startsWith("2001:0:") || hostname.startsWith("2002:")
    )) {
      return { valid: false, reason: "Private or special-use IP address is not permitted." };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: "Malformed URL." };
  }
}
