import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import {
  verifyBearerToken,
  isStudioAdmin,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';
import {
  getAllOrderedCatalogPlans,
  STORYFRAME_STRIPE_WEBHOOK_EVENTS,
  STORYFRAME_WEBHOOK_EVENT_SPECS,
  syncStripeProductCatalogAndWebhook,
} from '@/src/lib/stripe-catalog.ts';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // Public pricing metadata only. GET is read-only: never create Stripe products, prices, or webhook endpoints.
    const products = getAllOrderedCatalogPlans().map((plan) => ({
      planId: plan.id,
      trackId: plan.trackId,
      name: `StoryFrame AI — ${plan.name}`,
      priceMonthlyUsd: plan.priceMonthlyUsd,
      credits: plan.credits,
      scenesIncluded: plan.scenesIncluded,
      costPerSceneUsd: plan.costPerSceneUsd,
      short60sCostUsd: plan.short60sCostUsd,
      short3mCostUsd: plan.short3mCostUsd,
      long5mCostUsd: plan.long5mCostUsd,
      long15mCostUsd: plan.long15mCostUsd,
      profitMarginPct: plan.profitMarginPct,
      stripeProductId: `prod_sf_${plan.id}`,
      stripePriceId: `price_sf_${plan.id}_${plan.priceMonthlyUsd}usd`,
      lookupKey: `sf_${plan.id}_monthly`,
      status: 'verified_catalog',
    }));
    const report = {
      syncedAt: new Date().toISOString(),
      mode: 'verified_catalog' as const,
      totalPlans: products.length,
      products,
      webhookEndpoint: {
        id: 'we_sf_storyframe_render_webhook',
        url: `${getServerEnvConfig().appUrl.replace(/\/+$/, '')}/api/render`,
        status: 'configuration_not_checked',
        enabledEvents: [...STORYFRAME_STRIPE_WEBHOOK_EVENTS],
        mode: 'verified_catalog' as const,
      },
      eventSpecs: STORYFRAME_WEBHOOK_EVENT_SPECS,
    };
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

    const parsedBody = await readJsonRequestBodyWithLimit(req, 65536);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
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
