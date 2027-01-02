import { isIP } from 'node:net';
import { Buffer } from 'node:buffer';
import { lookup as dnsLookup } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';

function isBlockedIpv4Address(address: string): boolean {
  const [a, b, c] = address.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function ipv6Words(address: string): number[] | null {
  let normalized = address.toLowerCase();
  const dottedTail = normalized.match(/([0-9]{1,3}(?:[.][0-9]{1,3}){3})$/);
  if (dottedTail) {
    const octets = dottedTail[1].split('.').map(Number);
    if (octets.some((part) => part < 0 || part > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = normalized.slice(0, -dottedTail[1].length) + high + ':' + low;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function isBlockedIpv6Address(address: string): boolean {
  const words = ipv6Words(address);
  if (!words) return true;
  const first = words[0];
  if (
    words.slice(0, 7).every((word) => word === 0) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xff00) === 0xff00 ||
    (first === 0x2001 && ((words[1] & 0xfe00) === 0 || words[1] === 0x0db8)) ||
    (first === 0x0064 && words[1] === 0xff9b && (words[2] === 1 || (words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0))) ||
    (first === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) ||
    (first === 0x3fff && (words[1] & 0xf000) === 0) ||
    first === 0x2002
  ) return true;

  const ipv4Compatible = words.slice(0, 6).every((word) => word === 0);
  if (ipv4Compatible) {
    const address4 = [
      words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
    ].join('.');
    return isBlockedIpv4Address(address4);
  }

  const ipv4Mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  if (ipv4Mapped) {
    const address4 = [
      words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
    ].join('.');
    return isBlockedIpv4Address(address4);
  }
  return false;
}

export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes: number
): Promise<Buffer | null> {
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
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Only HTTP/HTTPS protocols are permitted.' };
    }
    if (parsed.username || parsed.password || parsed.port) {
      return { valid: false, reason: 'Embedded credentials and custom ports are not permitted.' };
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (
      hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') || hostname.endsWith('.internal') ||
      hostname === 'metadata' || hostname === 'metadata.google.internal'
    ) {
      return { valid: false, reason: 'Internal or metadata host is not permitted.' };
    }
    const ipVersion = isIP(hostname);
    if (
      (ipVersion === 4 && isBlockedIpv4Address(hostname)) ||
      (ipVersion === 6 && isBlockedIpv6Address(hostname))
    ) {
      return { valid: false, reason: 'Private or special-use IP address is not permitted.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Malformed URL.' };
  }
}

type SafeDnsAddress = { address: string; family: number };
type SafeDnsCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | SafeDnsAddress[],
  family?: number
) => void;

export function createSafeExternalDnsLookup(
  resolver: (
    hostname: string,
    options: { all: true; verbatim: true },
    callback: (error: NodeJS.ErrnoException | null, addresses: SafeDnsAddress[]) => void
  ) => void = dnsLookup as unknown as (
    hostname: string,
    options: { all: true; verbatim: true },
    callback: (error: NodeJS.ErrnoException | null, addresses: SafeDnsAddress[]) => void
  ) => void
) {
  return (
    hostname: string,
    options: { all?: boolean } | number,
    callback: SafeDnsCallback
  ) => {
    resolver(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(error, '');
      if (!addresses.length || addresses.some(({ address }) => {
        const version = isIP(address);
        return version === 0 ||
          (version === 4 && isBlockedIpv4Address(address)) ||
          (version === 6 && isBlockedIpv6Address(address));
      })) {
        const blocked = new Error('DNS resolution returned a private or special-use address.') as NodeJS.ErrnoException;
        blocked.code = 'EACCES';
        return callback(blocked, '');
      }
      if (typeof options === 'object' && options.all === true) {
        return callback(null, addresses);
      }
      const selected = addresses[0];
      return callback(null, selected.address, selected.family);
    });
  };
}

const safeExternalDispatcher = new Agent({
  connections: 4,
  connect: { lookup: createSafeExternalDnsLookup() },
});

export async function fetchSafeExternalUrl(
  rawUrl: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
  const validation = validateSafeExternalUrl(url.toString());
  if (!validation.valid) {
    throw new Error(`URL is not allowed: ${validation.reason || 'unsafe address'}`);
  }
  if (init.redirect === 'follow') {
    throw new Error('Automatic redirects are not permitted for safe external fetches.');
  }
  const safeFetch = undiciFetch as unknown as (
    input: URL,
    options: RequestInit & { dispatcher: Agent }
  ) => Promise<Response>;
  return safeFetch(url, {
    ...init,
    redirect: init.redirect ?? 'error',
    dispatcher: safeExternalDispatcher,
  } as RequestInit & { dispatcher: Agent });
}
