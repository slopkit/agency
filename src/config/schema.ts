import * as v from "valibot";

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

/** Partial file shape — model may be omitted (resolved later). */
export const slopkitConfigFileSchema = v.object({
  model: v.optional(v.string()),
  agents: v.optional(agentsSchema),
  previewEnvironments: v.optional(v.boolean()),
  sync: v.optional(syncSchema),
});

export type SlopkitConfigFile = v.InferOutput<typeof slopkitConfigFileSchema>;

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
};
