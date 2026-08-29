/**
 * @deprecated Webhook dispatch now sets KIT_AGENT_ROLE in the relay.
 * Kept as a thin re-export for any local callers / tests.
 */
export { roleFromLabels } from "../agents/identities.ts";
