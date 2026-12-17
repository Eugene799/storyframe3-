import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  adminAuth,
  verifyBearerToken,
  toApiErrorResponse,
} from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { profiles, userSettings } from '@/src/db/schema.ts';
import { revokeSavedYouTubeOAuthToken } from '@/src/lib/youtube-oauth.ts';
import { cancelActiveStripeSubscriptionsForAccount } from '@/src/lib/stripe-account-cleanup.ts';

export const dynamic = 'force-dynamic';

const ACCOUNT_PROFILE_NOT_FOUND = 'ACCOUNT_PROFILE_NOT_FOUND';
const ACCOUNT_AUTH_DELETION_FAILED = 'ACCOUNT_AUTH_DELETION_FAILED';
const DELETE_ATTEMPTS = 2;

class AccountDeletionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AccountDeletionError';
    this.code = code;
  }
}

function getErrorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}

/**
 * DELETE /api/account
 * Authenticated self-service account deletion. Cancels active Stripe
 * subscriptions and revokes the saved YouTube OAuth token first, so the
 * deleted user cannot keep getting billed or publishing. Then deletes the
 * user's profile row (which cascades to all workspace records) and the
 * Firebase Auth user in one database transaction. If Firebase Auth deletion
 * fails, the SQL delete rolls back and an error is returned, so the account is
 * not left half-deleted. If billing or YouTube cleanup fails, deletion stops
 * before any database or sign-in data is removed, so the user can retry.
 */
export async function DELETE(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'account_delete',
      maxRequests: 3,
      windowMs: 60 * 60_000,
      label: 'account deletion',
    });

    const [profile] = await db
      .select({ email: profiles.email })
      .from(profiles)
      .where(eq(profiles.uid, decoded.uid))
      .limit(1);

    if (profile) {
      const [settings] = await db
        .select({ encryptedYoutubeToken: userSettings.encryptedYoutubeToken })
        .from(userSettings)
        .where(eq(userSettings.userUid, decoded.uid))
        .limit(1);

      try {
        await cancelActiveStripeSubscriptionsForAccount({
          emails: [profile.email, decoded.email],
        });
      } catch (error) {
        console.error(
          'Account deletion was stopped because Stripe subscriptions could not be canceled.',
          error instanceof Error ? error.message : String(error)
        );
        return NextResponse.json(
          {
            error:
              'Account deletion failed because we could not cancel your Stripe subscription. Your studio data and sign-in account were not deleted. Please try again.',
            code: 'ACCOUNT_DELETION_FAILED',
          },
          { status: 500 }
        );
      }

      const revocation = await revokeSavedYouTubeOAuthToken(
        settings?.encryptedYoutubeToken
      );
      if (revocation.attempted && !revocation.revoked) {
        console.error(
          'Account deletion was stopped because the YouTube token could not be revoked.',
          revocation.error || 'Unknown YouTube token revocation error.'
        );
        return NextResponse.json(
          {
            error:
              'Account deletion failed because we could not revoke your YouTube access. Your studio data and sign-in account were not deleted. Please try again.',
            code: 'ACCOUNT_DELETION_FAILED',
          },
          { status: 500 }
        );
      }
    }

    for (let attempt = 1; attempt <= DELETE_ATTEMPTS; attempt++) {
      try {
        await db.transaction(async (tx) => {
          const deleted = await tx
            .delete(profiles)
            .where(eq(profiles.uid, decoded.uid))
            .returning({ uid: profiles.uid });

          if (deleted.length === 0) {
            throw new AccountDeletionError(
              ACCOUNT_PROFILE_NOT_FOUND,
              'Account profile not found.'
            );
          }

          try {
            await adminAuth.deleteUser(decoded.uid);
          } catch (error) {
            if (getErrorCode(error) === 'auth/user-not-found') {
              // The sign-in account is already gone. Commit the SQL delete.
              return;
            }
            throw new AccountDeletionError(
              ACCOUNT_AUTH_DELETION_FAILED,
              error instanceof Error ? error.message : 'Firebase Auth user deletion failed.'
            );
          }
        });

        return NextResponse.json({ deleted: true, uid: decoded.uid });
      } catch (error) {
        const code = getErrorCode(error);

        if (code === ACCOUNT_PROFILE_NOT_FOUND) {
          if (attempt > 1) {
            // A previous attempt deleted the profile and the auth user, then
            // the commit result was lost. Treat the retry as already deleted.
            return NextResponse.json({ deleted: true, uid: decoded.uid });
          }
          return NextResponse.json({ error: 'Account profile not found.' }, { status: 404 });
        }

        if (code === ACCOUNT_AUTH_DELETION_FAILED) {
          console.error(
            'Account deletion was rolled back because Firebase Auth user deletion failed.',
            error instanceof Error ? error.message : String(error)
          );
          return NextResponse.json(
            {
              error:
                'Account deletion failed. Your studio data and sign-in account were not deleted. Please try again.',
              code: 'ACCOUNT_DELETION_FAILED',
            },
            { status: 500 }
          );
        }

        // A database error may happen after the Firebase user was deleted.
        // Retry once so the second transaction finishes the SQL delete even
        // when Firebase now reports auth/user-not-found.
        if (attempt < DELETE_ATTEMPTS) {
          continue;
        }
        throw error;
      }
    }

    throw new Error('Account deletion did not complete.');
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to delete account');
  }
}
