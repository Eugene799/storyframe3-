import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  isStudioAdmin,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import {
  buildVerifiedCatalogReport,
  syncStripeProductCatalogAndWebhook,
} from '@/src/lib/stripe-catalog.ts';

export async function GET() {
  try {
    // Read-only: a public GET must never create Stripe products, prices or webhooks.
    const report = buildVerifiedCatalogReport();
    return NextResponse.json({ ...report, catalog: report });
  } catch (err: unknown) {
    return toApiErrorResponse(err, 'Failed to inspect Stripe catalog');
  }
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    if (!isStudioAdmin(decoded)) {
      throw new ForbiddenError('Only a Studio Admin can sync the Stripe Product Catalog and Webhook endpoint.');
    }

    const body = await req.json().catch(() => ({}));
    const webhookTargetUrl =
      typeof body.webhookTargetUrl === 'string' &&
      body.webhookTargetUrl.startsWith('https://') &&
      body.webhookTargetUrl.endsWith('/api/render')
        ? body.webhookTargetUrl
        : undefined;

    const report = await syncStripeProductCatalogAndWebhook({
      forceRefresh: true,
      webhookTargetUrl,
    });

    return NextResponse.json({ ...report, catalog: report });
  } catch (err: unknown) {
    return toApiErrorResponse(err, 'Stripe catalog sync failed');
  }
}
