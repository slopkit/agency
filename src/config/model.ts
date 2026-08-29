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
  const fromEnv = env.FLUE_MODEL?.trim();
  const fromConfig = input.configModel?.trim();
  const fromAgent = input.agentModel?.trim();
  return fromAgent || fromConfig || fromEnv || DEFAULT_MODEL;
}
