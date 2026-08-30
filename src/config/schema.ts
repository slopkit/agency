import * as v from "valibot";
import type { AgentRole } from "../gitlab/labels.ts";

export const agentsSchema = v.object({
  scaffolder: v.optional(v.boolean(), true),
  planner: v.optional(v.boolean(), true),
  developer: v.optional(v.boolean(), true),
  reviewer: v.optional(v.boolean(), true),
  tester: v.optional(v.boolean(), true),
});

export const syncSchema = v.object({
  onPush: v.optional(v.boolean(), true),
  onWebhook: v.optional(v.boolean(), true),
});

export const agentDevenvRoleSchema = v.object({
  includeProject: v.optional(v.boolean()),
});

export const agentDevenvSchema = v.object({
  includeProject: v.optional(v.boolean(), true),
  roles: v.optional(
    v.object({
      scaffolder: v.optional(agentDevenvRoleSchema),
      planner: v.optional(agentDevenvRoleSchema),
      developer: v.optional(agentDevenvRoleSchema),
      reviewer: v.optional(agentDevenvRoleSchema),
      tester: v.optional(agentDevenvRoleSchema),
    }),
  ),
});

/** Partial file shape — model may be omitted (resolved later). */
export const slopkitConfigFileSchema = v.object({
  model: v.optional(v.string()),
  agents: v.optional(agentsSchema),
  previewEnvironments: v.optional(v.boolean()),
  sync: v.optional(syncSchema),
  agentDevenv: v.optional(agentDevenvSchema),
});

export type SlopkitConfigFile = v.InferOutput<typeof slopkitConfigFileSchema>;

export type AgentDevenvConfig = {
  includeProject: boolean;
  roles?: Partial<Record<AgentRole, { includeProject?: boolean }>>;
};

export type SlopkitConfig = {
  model: string;
  agents: {
    scaffolder: boolean;
    planner: boolean;
    developer: boolean;
    reviewer: boolean;
    tester: boolean;
  };
  previewEnvironments: boolean;
  sync: { onPush: boolean; onWebhook: boolean };
  agentDevenv: AgentDevenvConfig;
};
