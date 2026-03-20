export type {
  AgentConfig,
  AgentResult,
  EpicFrontmatter,
  EpicStatus,
  ExecutionFrontmatter,
  GitLabConfig,
  Issue,
  MergeRequest,
  ProjectConfig,
  TaskFrontmatter,
  TaskStatus,
} from './types.ts';

export {
  formatEpicLabel,
  formatTaskId,
  parseBranchName,
  parseEpicId,
  parseTaskId,
  STATUS_COLORS,
  STATUS_LABELS,
} from './types.ts';

export {
  getBranchName,
  getGitLabAgencyDir,
  getGitLabConfig,
  getMergeRequestIid,
  getOpenCodeConfig,
  getProjectDir,
  loadConfig,
} from './config.ts';

export {
  getOrCreateSession,
  initializeAgent,
  loadContextFromArtifact,
  resumeAgent,
  runAgent,
  shutdownAgent,
} from './agent.ts';

export { createGitLabClient, GitLabClient } from './gitlab.ts';

export {
  buildTaskCommitMessage,
  getStatusLabel,
  getTaskStatus,
  saveTaskFile,
  setTaskStatus,
  updateTaskStatus,
} from '../scripts/task-status.ts';

export {
  buildPrompt,
  loadEpicFile,
  loadFileContent,
  loadPrompt,
  loadSharedContext,
  loadTaskFile,
  parseFrontmatter,
  prompts,
  serializeFrontmatter,
} from './prompts.ts';

export type { TemplateContext, TemplateData } from './templates.ts';

export {
  formatDate,
  generateMrLink,
  loadTemplate,
  renderTemplate,
  renderTemplateFile,
} from './templates.ts';
