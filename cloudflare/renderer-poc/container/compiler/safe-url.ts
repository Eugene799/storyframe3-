export function validateSafeExternalUrl(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { valid: false, reason: "Only HTTP/HTTPS protocols are permitted." };
    }
    const hostname = parsed.hostname.toLowerCase();
    const blockedHosts = new Set([
      "localhost", "127.0.0.1", "0.0.0.0", "::1",
      "169.254.169.254", "metadata.google.internal", "metadata"
    ]);
    if (blockedHosts.has(hostname)) {
      return { valid: false, reason: "Internal or metadata host is not permitted." };
    }
    if (hostname.startsWith("10.") || hostname.startsWith("192.168.") ||
        hostname.startsWith("169.254.") || /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)) {
      return { valid: false, reason: "Private network IP range is not permitted." };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: "Malformed URL." };
  }
}
