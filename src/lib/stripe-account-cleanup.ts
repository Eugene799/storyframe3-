import { readJsonResponseWithLimit } from './crypto-and-storage.ts';
import { getServerEnvConfig } from './env-config.ts';

export class StripeAccountCleanupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StripeAccountCleanupError';
  }
}

interface StripeCustomer {
  id?: string;
}

interface StripeSubscription {
  id?: string;
  status?: string;
}

interface StripeErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

const CANCELED_SUBSCRIPTION_STATUSES = new Set(['canceled', 'incomplete_expired']);

async function parseStripeResponse<T>(res: Response, action: string): Promise<T> {
  const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as T & StripeErrorPayload;
  if (!res.ok) {
    const message = data?.error?.message || `Stripe API returned HTTP ${res.status}.`;
    throw new StripeAccountCleanupError(`${action} failed: ${message}`);
  }
  return data;
}

async function stripeFetch(
  secretKey: string,
  path: string,
  init: RequestInit
): Promise<Response> {
  try {
    return await fetch(`https://api.stripe.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new StripeAccountCleanupError(
      error instanceof Error
        ? `Unable to reach Stripe: ${error.message}`
        : 'Unable to reach Stripe.'
    );
  }
}

async function listCustomerIdsByEmail(
  secretKey: string,
  email: string
): Promise<string[]> {
  const customerIds: string[] = [];
  let startingAfter: string | undefined;

  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ email, limit: '100' });
    if (startingAfter) {
      params.set('starting_after', startingAfter);
    }
    const res = await stripeFetch(secretKey, `/v1/customers?${params.toString()}`, {
      method: 'GET',
    });
    const data = await parseStripeResponse<{
      data?: StripeCustomer[];
      has_more?: boolean;
    }>(res, 'Stripe customer lookup');

    const customers = Array.isArray(data.data) ? data.data : [];
    for (const customer of customers) {
      if (customer.id) {
        customerIds.push(customer.id);
      }
    }

    if (!data.has_more || customers.length === 0) {
      break;
    }
    const lastId = customers[customers.length - 1]?.id;
    if (!lastId || lastId === startingAfter) {
      break;
    }
    startingAfter = lastId;
  }

  return customerIds;
}

async function listOpenSubscriptionIds(
  secretKey: string,
  customerId: string
): Promise<string[]> {
  const subscriptionIds: string[] = [];
  let startingAfter: string | undefined;

  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      customer: customerId,
      status: 'all',
      limit: '100',
    });
    if (startingAfter) {
      params.set('starting_after', startingAfter);
    }
    const res = await stripeFetch(secretKey, `/v1/subscriptions?${params.toString()}`, {
      method: 'GET',
    });
    const data = await parseStripeResponse<{
      data?: StripeSubscription[];
      has_more?: boolean;
    }>(res, 'Stripe subscription lookup');

    const subscriptions = Array.isArray(data.data) ? data.data : [];
    for (const subscription of subscriptions) {
      if (
        subscription.id &&
        !CANCELED_SUBSCRIPTION_STATUSES.has(String(subscription.status || ''))
      ) {
        subscriptionIds.push(subscription.id);
      }
    }

    if (!data.has_more || subscriptions.length === 0) {
      break;
    }
    const lastId = subscriptions[subscriptions.length - 1]?.id;
    if (!lastId || lastId === startingAfter) {
      break;
    }
    startingAfter = lastId;
  }

  return subscriptionIds;
}

async function cancelSubscription(
  secretKey: string,
  subscriptionId: string
): Promise<void> {
  const res = await stripeFetch(
    secretKey,
    `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
    { method: 'DELETE' }
  );
  if (res.status === 404) {
    return;
  }
  await parseStripeResponse<Record<string, unknown>>(
    res,
    `Stripe subscription cancellation (${subscriptionId})`
  );
}

/**
 * Finds Stripe customers by email and immediately cancels every subscription
 * that is not already canceled or expired, so a deleted account cannot be
 * billed again. Returns an empty result when Stripe is not configured.
 */
export async function cancelActiveStripeSubscriptionsForAccount(params: {
  emails: Array<string | null | undefined>;
}): Promise<{ checkedCustomerCount: number; canceledSubscriptionIds: string[] }> {
  const cfg = getServerEnvConfig();
  const secretKey = (cfg.stripe.secretKey || '').trim();
  if (!secretKey) {
    return { checkedCustomerCount: 0, canceledSubscriptionIds: [] };
  }

  const emails = Array.from(
    new Set(
      params.emails
        .map((email) => (email || '').trim())
        .filter(Boolean)
    )
  );
  if (emails.length === 0) {
    return { checkedCustomerCount: 0, canceledSubscriptionIds: [] };
  }

  const customerIds = new Set<string>();
  for (const email of emails) {
    const ids = await listCustomerIdsByEmail(secretKey, email);
    for (const id of ids) {
      customerIds.add(id);
    }
  }

  const canceledSubscriptionIds: string[] = [];
  for (const customerId of customerIds) {
    const subscriptionIds = await listOpenSubscriptionIds(secretKey, customerId);
    for (const subscriptionId of subscriptionIds) {
      await cancelSubscription(secretKey, subscriptionId);
      canceledSubscriptionIds.push(subscriptionId);
    }
  }

  return {
    checkedCustomerCount: customerIds.size,
    canceledSubscriptionIds,
  };
}
