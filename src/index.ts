export { Scaffolder } from './agents/scaffolder.ts';
export { DEFAULT_MODEL, getProjectModel } from './config/model.ts';
export type { ModelResolveInput } from './config/model.ts';
export { defaultSlopkitConfig, loadSlopkitConfig } from './config/load.ts';
export type { SlopkitConfig, SlopkitConfigFile } from './config/schema.ts';
export { ALL_AGENT_ROLES, KIT, parseMrStatus, STATUS } from './gitlab/labels.ts';
export type { AgentRole, MrStatus } from './gitlab/labels.ts';
export {
  canTransition,
  sideEffectsFor,
  STATUS_TRANSITIONS,
  transitionsForRole,
  transitionsFrom,
} from './gitlab/status-machine.ts';
export type { StatusSideEffect, StatusTransition } from './gitlab/status-machine.ts';
export {
  countReviewTestRounds,
  MAX_REVIEW_TEST_ROUNDS,
  shouldBlockForBudget,
} from './gitlab/mr-history.ts';
export type { LabelEvent } from './gitlab/mr-history.ts';
export { createGitLabClient, GitLabClient } from './gitlab/client.ts';
export type { GitLabClientConfig } from './gitlab/client.ts';
