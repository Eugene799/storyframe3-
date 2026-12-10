import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth, DecodedIdToken } from 'firebase-admin/auth';
import { NextResponse } from 'next/server';
import firebaseConfig from '../../firebase-applet-config.json';
import { RateLimitError } from './rate-limit.ts';

if (!getApps().length) {
  initializeApp({
    projectId: firebaseConfig.projectId,
  });
}

export const adminAuth = getAuth();

export const INITIAL_STUDIO_ADMIN_EMAIL = 'eugenemcmillian9@gmail.com';

export class UnauthorizedError extends Error {
  public readonly statusCode = 401;
  constructor(message = 'Authentication required. Please sign in with your Google account.') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends Error {
  public readonly statusCode = 403;
  constructor(message = 'Forbidden: you do not have permission to access this resource.') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export class InsufficientCreditsError extends Error {
  public readonly statusCode = 402;
  public readonly requiredCredits: number;
  public readonly availableCredits: number;
  constructor(requiredCredits: number, availableCredits: number, operationLabel?: string) {
    super(
      `Insufficient Studio Credits${operationLabel ? ` for ${operationLabel}` : ''}: requires ${requiredCredits} credits, but your balance is ${availableCredits} credits. Please upgrade your plan in Billing.`
    );
    this.name = 'InsufficientCreditsError';
    this.requiredCredits = requiredCredits;
    this.availableCredits = availableCredits;
  }
}

/**
 * Strictly verifies a Firebase Auth ID token from the Authorization: Bearer <token> header.
 * Never falls back to an unauthenticated/default account.
 */
export async function verifyBearerToken(authHeader: string | null): Promise<DecodedIdToken> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError(
      'Missing Authorization Bearer token. Please sign in with Google to continue.'
    );
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token === 'studio-session-token' || token === 'null' || token === 'undefined') {
    throw new UnauthorizedError(
      'Invalid or placeholder session token. Please sign in with your Google account.'
    );
  }

  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    throw new UnauthorizedError(
      'Your sign-in session is invalid or expired. Please sign in again with Google.'
    );
  }
}

/**
 * Checks whether the verified Firebase user is an authorized Studio Admin.
 */
export function isStudioAdmin(decoded: DecodedIdToken, profileRole?: string | null): boolean {
  const email = (decoded.email || '').trim().toLowerCase();
  if (email && email === INITIAL_STUDIO_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  if (profileRole === 'admin') {
    return true;
  }
  return false;
}

/**
 * Maps auth, permission, billing, and rate-limit errors to accurate HTTP status responses.
 */
export function toApiErrorResponse(
  error: unknown,
  fallbackMessage = 'Request failed'
): NextResponse {
  if (error instanceof UnauthorizedError) {
    return NextResponse.json({ error: error.message, code: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (error instanceof ForbiddenError) {
    return NextResponse.json({ error: error.message, code: 'FORBIDDEN' }, { status: 403 });
  }
  if (error instanceof InsufficientCreditsError) {
    return NextResponse.json(
      {
        error: error.message,
        code: 'INSUFFICIENT_CREDITS',
        requiredCredits: error.requiredCredits,
        availableCredits: error.availableCredits,
      },
      { status: 402 }
    );
  }
  if (error instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: error.message,
        code: 'RATE_LIMITED',
        retryAfterSec: error.retryAfterSec,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(error.retryAfterSec),
        },
      }
    );
  }
  const message = error instanceof Error ? error.message : fallbackMessage;
  return NextResponse.json({ error: message }, { status: 500 });
}
