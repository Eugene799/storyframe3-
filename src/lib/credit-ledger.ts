import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { creditTransactions, profiles, stripeWebhookEvents, userSettings } from '../db/schema.ts';
import { QUALITY_TRACK_CATALOG, type QualityTrackId, getPlanById } from './pricing-plans.ts';
import { InsufficientCreditsError } from './firebase-admin.ts';

export type CreditOperationType =
  | 'create_project'
  | 'regenerate_scene'
  | 'generate_image'
  | 'generate_video'
  | 'generate_voice'
  | 'magic_box_edit'
  | 'auto_dub_project'
  | 'render_master'
  | 'cloud_mp4_render';

/**
 * Computes exact credit cost for a project or studio operation aligned with pricing-plans.ts.
 */
export function calculateCreditsPerScene(qualityTier?: string | null): number {
  const track: QualityTrackId =
    qualityTier === 'high_quality'
      ? 'high_quality'
      : qualityTier === 'standard'
      ? 'standard'
      : 'fast_preview';
  return QUALITY_TRACK_CATALOG[track].creditsPerScene;
}

export function estimateOperationCreditCost(params: {
  operation: CreditOperationType;
  qualityTier?: string | null;
  sceneCount?: number;
}): number {
  const perScene = calculateCreditsPerScene(params.qualityTier);
  switch (params.operation) {
    case 'create_project':
      return Math.max(perScene, Math.min(150, params.sceneCount || 10) * perScene);
    case 'regenerate_scene':
      return perScene;
    case 'generate_image':
      return 3;
    case 'generate_video':
      return 5;
    case 'generate_voice':
      return 2;
    case 'magic_box_edit':
      return 2;
    case 'auto_dub_project':
      return Math.max(5, Math.min(50, (params.sceneCount || 10) * 2));
    case 'render_master':
      return 10;
    case 'cloud_mp4_render':
      return 15;
  }
}

/**
 * Atomically checks and deducts credits from a user's Cloud SQL profile.
 * Uses conditional UPDATE (`credits_remaining >= creditsRequired`) to eliminate race conditions.
 */
export async function checkAndDeductCredits(params: {
  userUid: string;
  creditsRequired: number;
  operationType: CreditOperationType;
  operationLabel?: string;
  projectId?: number | null;
  metadata?: Record<string, unknown>;
}): Promise<{ creditsDeducted: number; balanceAfter: number }> {
  const cost = Math.max(0, Math.round(params.creditsRequired));
  if (cost === 0) {
    const [existing] = await db.select().from(profiles).where(eq(profiles.uid, params.userUid));
    return { creditsDeducted: 0, balanceAfter: existing?.creditsRemaining ?? 0 };
  }

  // Balance update and audit row commit together, so credits can never vanish
  // without a matching ledger entry.
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(profiles)
      .set({
        creditsRemaining: sql`${profiles.creditsRemaining} - ${cost}`,
        updatedAt: new Date(),
      })
      .where(and(eq(profiles.uid, params.userUid), gte(profiles.creditsRemaining, cost)))
      .returning({
        uid: profiles.uid,
        creditsRemaining: profiles.creditsRemaining,
      });

    if (!row) return null;

    await tx.insert(creditTransactions).values({
      userUid: params.userUid,
      operationType: params.operationType,
      creditsDelta: -cost,
      balanceAfter: row.creditsRemaining,
      projectId: params.projectId ?? null,
      metadataJson: params.metadata ?? null,
    });

    return row;
  });

  if (!updated) {
    const [existing] = await db
      .select({ creditsRemaining: profiles.creditsRemaining })
      .from(profiles)
      .where(eq(profiles.uid, params.userUid));
    throw new InsufficientCreditsError(
      cost,
      existing?.creditsRemaining ?? 0,
      params.operationLabel || params.operationType
    );
  }

  return {
    creditsDeducted: cost,
    balanceAfter: updated.creditsRemaining,
  };
}

/**
 * Atomically refunds credits when a paid AI synthesis or FFmpeg render operation fails
 * after credits were deducted, recording an auditable positive entry in credit_transactions.
 */
export async function refundCreditsOnFailure(params: {
  userUid: string;
  creditsToRefund: number;
  operationType: CreditOperationType;
  projectId?: number | null;
  reason?: string;
}): Promise<{ refunded: number; balanceAfter: number | null }> {
  const amount = Math.max(0, Math.round(params.creditsToRefund));
  if (amount === 0) {
    return { refunded: 0, balanceAfter: null };
  }

  try {
    const [updated] = await db
      .update(profiles)
      .set({
        creditsRemaining: sql`${profiles.creditsRemaining} + ${amount}`,
        updatedAt: new Date(),
      })
      .where(eq(profiles.uid, params.userUid))
      .returning({
        creditsRemaining: profiles.creditsRemaining,
      });

    if (updated) {
      await db.insert(creditTransactions).values({
        userUid: params.userUid,
        operationType: `refund_${params.operationType}`,
        creditsDelta: amount,
        balanceAfter: updated.creditsRemaining,
        projectId: params.projectId ?? null,
        metadataJson: {
          reason: (params.reason || 'Operation failed prior to completion').slice(0, 240),
        },
      });
      return { refunded: amount, balanceAfter: updated.creditsRemaining };
    }
  } catch (refundError) {
    console.error('Failed to issue automatic credit refund:', refundError);
  }

  return { refunded: 0, balanceAfter: null };
}

/**
 * Idempotently processes a verified Stripe webhook event in PostgreSQL so retried webhooks
 * never grant duplicate credits.
 */
export async function processVerifiedStripeWebhookEvent(params: {
  eventId: string;
  eventType: string;
  targetUid: string;
  targetPlanId: string;
}): Promise<{
  duplicate: boolean;
  userFound: boolean;
  planActivated: string;
  trackActivated: string;
  creditsAdded: number;
  profile: typeof profiles.$inferSelect | null;
}> {
  const planSpec = getPlanById(params.targetPlanId);

  // Verify the target user actually exists in profiles before granting entitlements
  const [existingProfile] = await db
    .select()
    .from(profiles)
    .where(eq(profiles.uid, params.targetUid));

  if (!existingProfile) {
    return {
      duplicate: false,
      userFound: false,
      planActivated: planSpec.id,
      trackActivated: planSpec.trackId,
      creditsAdded: 0,
      profile: null,
    };
  }

  // Credits are granted ONLY for a paid invoice. Stripe also fires
  // checkout.session.completed and customer.subscription.created for the same
  // purchase, so granting on those events would credit the account 2-3 times.
  const shouldAddCredits = params.eventType === 'invoice.paid';
  const shouldActivatePlan =
    shouldAddCredits ||
    params.eventType === 'checkout.session.completed' ||
    params.eventType === 'customer.subscription.created' ||
    params.eventType === 'customer.subscription.updated';

  const creditsDelta = shouldAddCredits ? planSpec.credits : 0;

  // Atomic idempotency claim via UNIQUE(event_id)
  const inserted = await db
    .insert(stripeWebhookEvents)
    .values({
      eventId: params.eventId,
      eventType: params.eventType,
      userUid: params.targetUid,
      planId: planSpec.id,
      creditsDelta,
    })
    .onConflictDoNothing({ target: stripeWebhookEvents.eventId })
    .returning({ id: stripeWebhookEvents.id });

  if (inserted.length === 0) {
    return {
      duplicate: true,
      userFound: true,
      planActivated: existingProfile.planTier,
      trackActivated: planSpec.trackId,
      creditsAdded: 0,
      profile: existingProfile,
    };
  }

  if (shouldActivatePlan) {
    const [updatedProfile] = await db
      .update(profiles)
      .set({
        planTier: planSpec.id,
        ...(creditsDelta > 0
          ? { creditsRemaining: sql`${profiles.creditsRemaining} + ${creditsDelta}` }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(profiles.uid, params.targetUid))
      .returning();

    await db
      .update(userSettings)
      .set({
        defaultQualityTier: planSpec.trackId,
        updatedAt: new Date(),
      })
      .where(eq(userSettings.userUid, params.targetUid));

    if (updatedProfile && creditsDelta > 0) {
      await db.insert(creditTransactions).values({
        userUid: params.targetUid,
        operationType: `stripe_${params.eventType}`,
        creditsDelta,
        balanceAfter: updatedProfile.creditsRemaining,
        metadataJson: { eventId: params.eventId, planId: planSpec.id },
      });
    }

    return {
      duplicate: false,
      userFound: true,
      planActivated: planSpec.id,
      trackActivated: planSpec.trackId,
      creditsAdded: creditsDelta,
      profile: updatedProfile || existingProfile,
    };
  }

  if (params.eventType === 'customer.subscription.deleted') {
    const fallbackPlan = getPlanById('draft_starter');
    const [updatedProfile] = await db
      .update(profiles)
      .set({
        planTier: fallbackPlan.id,
        updatedAt: new Date(),
      })
      .where(eq(profiles.uid, params.targetUid))
      .returning();

    await db
      .update(userSettings)
      .set({
        defaultQualityTier: 'fast_preview',
        updatedAt: new Date(),
      })
      .where(eq(userSettings.userUid, params.targetUid));

    return {
      duplicate: false,
      userFound: true,
      planActivated: fallbackPlan.id,
      trackActivated: 'fast_preview',
      creditsAdded: 0,
      profile: updatedProfile || existingProfile,
    };
  }

  return {
    duplicate: false,
    userFound: true,
    planActivated: existingProfile.planTier,
    trackActivated: planSpec.trackId,
    creditsAdded: 0,
    profile: existingProfile,
  };
}
