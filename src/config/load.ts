import { access } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as v from "valibot";
import type { AgentRole } from "../gitlab/labels.ts";
import { getProjectModel } from "./model.ts";
import {
  type AgentDevenvConfig,
  type SlopkitConfig,
  type SlopkitConfigFile,
  slopkitConfigFileSchema,
} from "./schema.ts";

const CONFIG_CANDIDATES = ["config.ts", "config.mjs", "config.js"] as const;

export type { AgentDevenvConfig, SlopkitConfig, SlopkitConfigFile };

export function defaultSlopkitConfig(): Omit<SlopkitConfig, "model"> & {
  model?: string;
} {
  return {
    agents: {
      scaffolder: true,
      planner: true,
      developer: true,
      reviewer: true,
      tester: true,
    },
    previewEnvironments: false,
    sync: { onPush: true, onWebhook: true },
    agentDevenv: { includeProject: true },
  };
}

/** Per-role override wins over global `includeProject` (default true). */
export function shouldIncludeProjectDevenv(
  agentDevenv: AgentDevenvConfig,
  role: AgentRole,
): boolean {
  const roleOverride = agentDevenv.roles?.[role]?.includeProject;
  if (roleOverride !== undefined) return roleOverride;
  return agentDevenv.includeProject;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function loadConfigModule(projectRoot: string): Promise<unknown> {
  const dir = join(projectRoot, ".slopkit");
  for (const name of CONFIG_CANDIDATES) {
    const path = join(dir, name);
    if (!(await fileExists(path))) continue;
    const mod = await import(pathToFileURL(path).href);
    return mod.default ?? mod;
  }
  return null;
}

export async function loadSlopkitConfig(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SlopkitConfig> {
  const defaults = defaultSlopkitConfig();
  const raw = await loadConfigModule(projectRoot);
  const file: SlopkitConfigFile = raw == null
    ? {}
    : v.parse(slopkitConfigFileSchema, raw);

  const agents = {
    ...defaults.agents,
    ...file.agents,
  };
  const sync = {
    ...defaults.sync,
    ...file.sync,
  };

  const agentDevenv: AgentDevenvConfig = {
    includeProject: file.agentDevenv?.includeProject ??
      defaults.agentDevenv.includeProject,
    roles: file.agentDevenv?.roles,
  };

  const model = getProjectModel({
    env,
    configModel: file.model,
  });

  return {
    model,
    agents,
    previewEnvironments: file.previewEnvironments ??
      defaults.previewEnvironments,
    sync,
    agentDevenv,
    ...(file.runtime ? { runtime: file.runtime } : {}),
  };
}
