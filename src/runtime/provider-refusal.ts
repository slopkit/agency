/**
 * One reading of what a model-provider refusal means, shared by the relay's
 * retry and the steward watch.
 *
 * A provider answer arrives as ordinary error text from the runtime. Two kinds
 * are worth acting on differently from an ordinary failure:
 *
 * - `replaceable`: the provider is not configured for this session, or the
 *   session lost its filesystem. A fresh session can work, so the relay
 *   replaces this one once.
 * - `billing`: the account refused for insufficient balance. A fresh session
 *   uses the same key and fails the same way, so the wait ends at once and
 *   names the provider's answer.
 *
 * Everything else is `ordinary` and keeps the caller's existing behaviour.
 */
import { errorMessage } from "../errors.ts";

export type ProviderRefusal = "replaceable" | "billing" | "ordinary";

const BILLING = /insufficient_balance_error|insufficient balance/i;
const REPLACEABLE = /provider is not configured|has no filesystem/i;

export function classifyProviderRefusal(error: unknown): ProviderRefusal {
  const message = errorMessage(error);
  if (BILLING.test(message)) return "billing";
  if (REPLACEABLE.test(message)) return "replaceable";
  return "ordinary";
}
