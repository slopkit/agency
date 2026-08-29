export const DEFAULT_MODEL = "deepseek/deepseek-v4-flash";

export type ModelResolveInput = {
  /** Optional per-agent override (wins last). */
  agentModel?: string | null;
  /** Optional project config model (after env, before agent). */
  configModel?: string | null;
  env?: NodeJS.ProcessEnv;
};

/**
 * Resolve model: hardcoded default → FLUE_MODEL → config → agent override.
 * Global default/env apply first; agents may still override.
 */
export function getProjectModel(input: ModelResolveInput = {}): string {
  const env = input.env ?? process.env;
  const fromEnv = usableModel(env.FLUE_MODEL);
  const fromConfig = usableModel(input.configModel);
  const fromAgent = usableModel(input.agentModel);
  return fromAgent || fromConfig || fromEnv || DEFAULT_MODEL;
}

/** Reject empty / unexpanded CI placeholders like `${FLUE_MODEL}`. */
function usableModel(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^\$\{[A-Z0-9_]+\}$/.test(trimmed)) return undefined;
  return trimmed;
}
