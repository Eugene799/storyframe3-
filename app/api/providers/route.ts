import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { getProviderAuditReport } from '@/src/lib/env-config.ts';
import { r2Storage } from '@/src/lib/crypto-and-storage.ts';
import {
  unifiedProviderRegistry,
  type ProviderCapability,
} from '@/src/lib/unified-provider-registry.ts';

const VALID_CAPABILITIES = new Set<ProviderCapability>([
  'text',
  'image',
  'video',
  'voice',
  'transcription',
  'rendering',
  'storage',
  'notifications',
]);

/**
 * GET /api/providers?capability=image
 * Returns server-side provider audit status, unified model capabilities,
 * live API rate/concurrency limits, automatic failover chains, and Cloudflare R2 storage diagnostics.
 */
export async function GET(req: NextRequest) {
  try {
    await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const capabilityParam = (searchParams.get('capability') || '').trim() as ProviderCapability;
    const filterCapability = VALID_CAPABILITIES.has(capabilityParam) ? capabilityParam : null;

    const auditProviders = getProviderAuditReport();
    const snapshot = unifiedProviderRegistry.getRegistrySnapshot();
    const filteredProviders = filterCapability
      ? snapshot.providers.filter((p) => p.capability === filterCapability)
      : snapshot.providers;

    return NextResponse.json({
      providers: auditProviders,
      registry: {
        ...snapshot,
        providers: filteredProviders,
      },
      storage: r2Storage.getDiagnostics(),
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to load unified provider registry');
  }
}
