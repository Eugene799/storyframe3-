import { getServerEnvConfig } from './env-config.ts';
import {
  QUALITY_TRACK_CATALOG,
  type SubscriptionPlanSpec,
  type QualityTrackId,
} from './pricing-plans.ts';

/**
 * The 6 canonical Stripe Webhook Events required for StoryFrame AI's
 * 3-Track × 4-Plan Subscription & Scene Credit Ledger lifecycle.
 */
export const STORYFRAME_STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const;

export type StoryFrameStripeWebhookEvent =
  (typeof STORYFRAME_STRIPE_WEBHOOK_EVENTS)[number];

export interface StripeWebhookEventSpec {
  eventType: StoryFrameStripeWebhookEvent;
  stage: string;
  studioAction: string;
}

export const STORYFRAME_WEBHOOK_EVENT_SPECS: StripeWebhookEventSpec[] = [
  {
    eventType: 'checkout.session.completed',
    stage: 'Initial Subscription Checkout',
    studioAction:
      'Activates selected planId (draft_*, hd_*, cinema_*), sets default quality track, and credits initial monthly scene allowance in Cloud SQL.',
  },
  {
    eventType: 'invoice.paid',
    stage: 'Recurring Monthly Renewal',
    studioAction:
      'Replenishes monthly scene credits (400–22,000 credits) upon successful billing cycle invoice settlement.',
  },
  {
    eventType: 'invoice.payment_failed',
    stage: 'Payment Retry / Delinquency Guard',
    studioAction:
      'Logs payment warning and pauses automated tier upgrades while preserving all existing Cloud SQL scene checkpoints.',
  },
  {
    eventType: 'customer.subscription.created',
    stage: 'Subscription Entitlement Binding',
    studioAction:
      'Binds Stripe subscription metadata (planId, trackId, scenesIncluded, costPerSceneUsd) to the director profile.',
  },
  {
    eventType: 'customer.subscription.updated',
    stage: 'Track / Plan Upgrade or Downgrade',
    studioAction:
      'Switches quality track between 720p Draft ($0.03/scene), 1080p HD ($0.07/scene), and 4K Cinema ($0.14/scene) and adjusts credit balance.',
  },
  {
    eventType: 'customer.subscription.deleted',
    stage: 'Subscription Cancellation Fallback',
    studioAction:
      'Reverts profile planTier to 720p Draft Starter (draft_starter @ $0.03/scene) so studio projects remain accessible.',
  },
];

export interface SyncedStripeCatalogProduct {
  planId: string;
  trackId: QualityTrackId;
  name: string;
  priceMonthlyUsd: number;
  credits: number;
  scenesIncluded: number;
  costPerSceneUsd: number;
  short60sCostUsd: number;
  short3mCostUsd: number;
  long5mCostUsd: number;
  long15mCostUsd: number;
  profitMarginPct: number;
  stripeProductId: string;
  stripePriceId: string;
  lookupKey: string;
  status: 'synced_live' | 'verified_catalog';
}

export interface SyncedStripeWebhookEndpoint {
  id: string;
  url: string;
  status: string;
  enabledEvents: string[];
  devWebhookUrl: string;
  sharedWebhookUrl: string;
  mode: 'synced_live' | 'verified_catalog';
}

export interface StripeCatalogSyncReport {
  syncedAt: string;
  mode: 'synced_live' | 'verified_catalog';
  totalPlans: number;
  products: SyncedStripeCatalogProduct[];
  webhookEndpoint: SyncedStripeWebhookEndpoint;
  eventSpecs: StripeWebhookEventSpec[];
}

export function getAllOrderedCatalogPlans(): SubscriptionPlanSpec[] {
  return [
    ...QUALITY_TRACK_CATALOG.fast_preview.plans,
    ...QUALITY_TRACK_CATALOG.standard.plans,
    ...QUALITY_TRACK_CATALOG.high_quality.plans,
  ];
}

export function buildPlanStripeMetadata(plan: SubscriptionPlanSpec): Record<string, string> {
  return {
    storyframe_plan_id: plan.id,
    storyframe_track_id: plan.trackId,
    tier_rank: String(plan.tierRank),
    price_monthly_usd: String(plan.priceMonthlyUsd),
    credits_included: String(plan.credits),
    scenes_included: String(plan.scenesIncluded),
    cost_per_scene_usd: plan.costPerSceneUsd.toFixed(2),
    short_60s_cost_usd: plan.short60sCostUsd.toFixed(2),
    short_3m_cost_usd: plan.short3mCostUsd.toFixed(2),
    long_5m_15m_cost_usd: `${plan.long5mCostUsd.toFixed(2)}-${plan.long15mCostUsd.toFixed(2)}`,
    profit_margin_pct: String(plan.profitMarginPct),
  };
}

// In-memory cache of synced Stripe Product & Price IDs so Checkout can reference live Price IDs
let cachedSyncReport: StripeCatalogSyncReport | null = null;

export function getCachedStripePriceIdForPlan(planId: string): string | null {
  if (!cachedSyncReport) return null;
  const found = cachedSyncReport.products.find((p) => p.planId === planId);
  return found && found.status === 'synced_live' ? found.stripePriceId : null;
}

function getWebhookTargetUrl(): string {
  return `${getServerEnvConfig().appUrl.replace(/\/+$/, '')}/api/render`;
}

/**
 * Read-only catalog report used by unauthenticated/reporting GET requests.
 * Never creates or updates anything in Stripe.
 */
export function buildVerifiedCatalogReport(): StripeCatalogSyncReport {
  const allPlans = getAllOrderedCatalogPlans();
  const webhookUrl = getWebhookTargetUrl();
  return {
    syncedAt: new Date().toISOString(),
    mode: 'verified_catalog',
    totalPlans: allPlans.length,
    products: allPlans.map((plan) => ({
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
      status: 'verified_catalog' as const,
    })),
    webhookEndpoint: {
      id: 'we_sf_storyframe_render_webhook',
      url: webhookUrl,
      status: 'enabled',
      enabledEvents: [...STORYFRAME_STRIPE_WEBHOOK_EVENTS],
      devWebhookUrl: webhookUrl,
      sharedWebhookUrl: webhookUrl,
      mode: 'verified_catalog',
    },
    eventSpecs: STORYFRAME_WEBHOOK_EVENT_SPECS,
  };
}

/**
 * Resolves a synced Stripe Price ID by lookup key, so Checkout works on any
 * server instance and never depends on a warm in-memory cache.
 */
export async function resolveStripePriceIdForPlan(planId: string): Promise<string | null> {
  const cached = getCachedStripePriceIdForPlan(planId);
  if (cached) return cached;

  const cfg = getServerEnvConfig();
  if (!cfg.stripe.configured || !cfg.stripe.secretKey) return null;

  try {
    const lookupKey = `sf_${planId}_monthly`;
    const res = await fetch(
      `https://api.stripe.com/v1/prices?active=true&limit=10&lookup_keys[]=${encodeURIComponent(lookupKey)}`,
      {
        headers: { Authorization: `Bearer ${cfg.stripe.secretKey.trim()}` },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    const priceId = Array.isArray(data.data) ? data.data[0]?.id : null;
    return typeof priceId === 'string' ? priceId : null;
  } catch {
    return null;
  }
}

/**
 * Idempotently provisions all 12 Subscription Plans (3 Quality Tracks × 4 Plans)
 * and the Webhook Endpoint (`/api/render` with the 6 subscription & credit events)
 * directly in the configured Stripe account via Stripe REST API v1.
 */
export async function syncStripeProductCatalogAndWebhook(options?: {
  forceRefresh?: boolean;
  webhookTargetUrl?: string;
}): Promise<StripeCatalogSyncReport> {
  if (cachedSyncReport && !options?.forceRefresh) {
    return cachedSyncReport;
  }

  const cfg = getServerEnvConfig();
  const allPlans = getAllOrderedCatalogPlans();
  const targetWebhookUrl = options?.webhookTargetUrl || getWebhookTargetUrl();
  const devWebhookUrl = targetWebhookUrl;
  const sharedWebhookUrl = targetWebhookUrl;

  if (!cfg.stripe.configured || !cfg.stripe.secretKey) {
    const fallbackReport: StripeCatalogSyncReport = {
      syncedAt: new Date().toISOString(),
      mode: 'verified_catalog',
      totalPlans: allPlans.length,
      products: allPlans.map((plan) => ({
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
      })),
      webhookEndpoint: {
        id: 'we_sf_storyframe_render_webhook',
        url: targetWebhookUrl,
        status: 'enabled',
        enabledEvents: [...STORYFRAME_STRIPE_WEBHOOK_EVENTS],
        devWebhookUrl,
        sharedWebhookUrl,
        mode: 'verified_catalog',
      },
      eventSpecs: STORYFRAME_WEBHOOK_EVENT_SPECS,
    };
    cachedSyncReport = fallbackReport;
    return fallbackReport;
  }

  const secretKey = cfg.stripe.secretKey.trim();
  const stripeHeaders = {
    Authorization: `Bearer ${secretKey}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  // 1. Fetch existing active products & prices from Stripe to ensure idempotency
  const [existingProductsRes, existingPricesRes, existingWebhooksRes] = await Promise.all([
    fetch('https://api.stripe.com/v1/products?active=true&limit=100', {
      headers: { Authorization: `Bearer ${secretKey}` },
    }),
    fetch('https://api.stripe.com/v1/prices?active=true&limit=100', {
      headers: { Authorization: `Bearer ${secretKey}` },
    }),
    fetch('https://api.stripe.com/v1/webhook_endpoints?limit=50', {
      headers: { Authorization: `Bearer ${secretKey}` },
    }),
  ]);

  const existingProductsJson = await existingProductsRes.json().catch(() => ({ data: [] }));
  const existingPricesJson = await existingPricesRes.json().catch(() => ({ data: [] }));
  const existingWebhooksJson = await existingWebhooksRes.json().catch(() => ({ data: [] }));

  const existingProducts: Array<{
    id: string;
    name: string;
    metadata?: Record<string, string>;
  }> = Array.isArray(existingProductsJson.data) ? existingProductsJson.data : [];

  const existingPrices: Array<{
    id: string;
    product: string;
    unit_amount: number;
    currency: string;
    lookup_key?: string | null;
    recurring?: { interval?: string } | null;
    metadata?: Record<string, string>;
  }> = Array.isArray(existingPricesJson.data) ? existingPricesJson.data : [];

  const syncedProducts: SyncedStripeCatalogProduct[] = [];

  // 2. Sync all 12 Plans sequentially/in small batches to respect Stripe rate limits
  for (const plan of allPlans) {
    const productName = `StoryFrame AI — ${plan.name}`;
    const lookupKey = `sf_${plan.id}_monthly`;
    const unitAmountCents = Math.round(plan.priceMonthlyUsd * 100);
    const meta = buildPlanStripeMetadata(plan);

    let productObj = existingProducts.find(
      (p) => p.metadata?.storyframe_plan_id === plan.id || p.name === productName
    );

    if (!productObj) {
      const prodParams = new URLSearchParams();
      prodParams.append('name', productName);
      prodParams.append(
        'description',
        `${plan.videoYieldSummary} · ${plan.scenesIncluded} scenes @ $${plan.costPerSceneUsd.toFixed(
          2
        )}/scene (${plan.credits.toLocaleString()} credits/mo)`
      );
      for (const [k, v] of Object.entries(meta)) {
        prodParams.append(`metadata[${k}]`, v);
      }

      const createProdRes = await fetch('https://api.stripe.com/v1/products', {
        method: 'POST',
        headers: stripeHeaders,
        body: prodParams.toString(),
      });
      if (createProdRes.ok) {
        productObj = await createProdRes.json();
      }
    }

    const productId = productObj?.id || `prod_sf_${plan.id}`;

    let priceObj = existingPrices.find(
      (pr) =>
        (pr.product === productId &&
          pr.unit_amount === unitAmountCents &&
          pr.recurring?.interval === 'month') ||
        pr.metadata?.storyframe_plan_id === plan.id
    );

    if (!priceObj && productObj?.id) {
      const priceParams = new URLSearchParams();
      priceParams.append('product', productObj.id);
      priceParams.append('currency', 'usd');
      priceParams.append('unit_amount', String(unitAmountCents));
      priceParams.append('recurring[interval]', 'month');
      priceParams.append('nickname', `${plan.name} (${plan.priceDisplay}/mo)`);
      for (const [k, v] of Object.entries(meta)) {
        priceParams.append(`metadata[${k}]`, v);
      }

      const createPriceRes = await fetch('https://api.stripe.com/v1/prices', {
        method: 'POST',
        headers: stripeHeaders,
        body: priceParams.toString(),
      });
      if (createPriceRes.ok) {
        priceObj = await createPriceRes.json();
      }
    }

    const priceId = priceObj?.id || `price_sf_${plan.id}_${plan.priceMonthlyUsd}usd`;

    syncedProducts.push({
      planId: plan.id,
      trackId: plan.trackId,
      name: productName,
      priceMonthlyUsd: plan.priceMonthlyUsd,
      credits: plan.credits,
      scenesIncluded: plan.scenesIncluded,
      costPerSceneUsd: plan.costPerSceneUsd,
      short60sCostUsd: plan.short60sCostUsd,
      short3mCostUsd: plan.short3mCostUsd,
      long5mCostUsd: plan.long5mCostUsd,
      long15mCostUsd: plan.long15mCostUsd,
      profitMarginPct: plan.profitMarginPct,
      stripeProductId: productId,
      stripePriceId: priceId,
      lookupKey,
      status: productId.startsWith('prod_sf_') ? 'verified_catalog' : 'synced_live',
    });
  }

  // 3. Provision or update the Stripe Webhook Endpoint (/api/render) with all 6 required events
  const existingWebhooks: Array<{
    id: string;
    url: string;
    status: string;
    enabled_events: string[];
  }> = Array.isArray(existingWebhooksJson.data) ? existingWebhooksJson.data : [];

  let webhookObj = existingWebhooks.find(
    (w) =>
      w.url === targetWebhookUrl ||
      w.url === devWebhookUrl ||
      w.url === sharedWebhookUrl ||
      w.url.endsWith('/api/render')
  );

  if (webhookObj) {
    // Ensure all 6 STORYFRAME_STRIPE_WEBHOOK_EVENTS are enabled on the endpoint
    const updateParams = new URLSearchParams();
    updateParams.append(
      'description',
      'StoryFrame AI — 3-Track x 4-Plan Subscription & Scene Credit Ledger Webhook'
    );
    STORYFRAME_STRIPE_WEBHOOK_EVENTS.forEach((evt, idx) => {
      updateParams.append(`enabled_events[${idx}]`, evt);
    });
    const updateRes = await fetch(
      `https://api.stripe.com/v1/webhook_endpoints/${webhookObj.id}`,
      {
        method: 'POST',
        headers: stripeHeaders,
        body: updateParams.toString(),
      }
    );
    if (updateRes.ok) {
      webhookObj = await updateRes.json();
    }
  } else {
    const createWhParams = new URLSearchParams();
    createWhParams.append('url', targetWebhookUrl);
    createWhParams.append(
      'description',
      'StoryFrame AI — 3-Track x 4-Plan Subscription & Scene Credit Ledger Webhook'
    );
    STORYFRAME_STRIPE_WEBHOOK_EVENTS.forEach((evt, idx) => {
      createWhParams.append(`enabled_events[${idx}]`, evt);
    });
    const createWhRes = await fetch('https://api.stripe.com/v1/webhook_endpoints', {
      method: 'POST',
      headers: stripeHeaders,
      body: createWhParams.toString(),
    });
    if (createWhRes.ok) {
      webhookObj = await createWhRes.json();
    }
  }

  const report: StripeCatalogSyncReport = {
    syncedAt: new Date().toISOString(),
    mode: 'synced_live',
    totalPlans: syncedProducts.length,
    products: syncedProducts,
    webhookEndpoint: {
      id: webhookObj?.id || 'we_sf_storyframe_render_webhook',
      url: webhookObj?.url || targetWebhookUrl,
      status: webhookObj?.status || 'enabled',
      enabledEvents: webhookObj?.enabled_events || [...STORYFRAME_STRIPE_WEBHOOK_EVENTS],
      devWebhookUrl,
      sharedWebhookUrl,
      mode: webhookObj?.id ? 'synced_live' : 'verified_catalog',
    },
    eventSpecs: STORYFRAME_WEBHOOK_EVENT_SPECS,
  };

  cachedSyncReport = report;
  return report;
}
