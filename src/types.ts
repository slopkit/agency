export interface EpicFrontmatter {
  id: string;
  title: string;
  label: string;
  status: 'planning' | 'implementing' | 'completed' | 'blocked';
  depends_on: string[];
  tasks: string[];
  created: string;
}

export interface TaskFrontmatter {
  id: string;
  title: string;
  epic: string;
  status: 'pending' | 'planning' | 'implementing' | 'review' | 'completed' | 'blocked';
  depends_on: string[];
  created: string;
}

export interface ExecutionFrontmatter {
  id: string;
  status: 'implementing' | 'completed' | 'blocked';
  started: string;
  completed: string | null;
}

export interface MergeRequest {
  iid: number;
  title: string;
  description: string;
  source_branch: string;
  target_branch: string;
  state: 'opened' | 'merged' | 'closed';
  labels: string[];
  web_url: string;
}

export interface Issue {
  iid: number;
  title: string;
  description: string;
  state: 'opened' | 'closed';
  labels: string[];
  web_url: string;
}

export interface GitLabConfig {
  projectId: string;
  apiUrl: string;
  token: string;
}

export interface AgentConfig {
  promptFile: string;
  sessionId?: string;
  model?: string;
  provider?: string;
  directory?: string;
  format?: {
    type: 'json_schema';
    schema: Record<string, unknown>;
    retryCount?: number;
  };
  onMessage?: (part: unknown) => void;
}

export interface AgentResult {
  sessionId: string;
  response: string;
  messages: unknown[];
}

export interface ProjectConfig {
  name: string;
  description?: string;
  opencode: {
    model: string;
    provider: string;
  };
  defaults?: {
    epicPrefix?: string;
    taskPrefix?: string;
  };
  globalPrompt?: string;
}

export type TaskStatus = TaskFrontmatter['status'];
export type EpicStatus = EpicFrontmatter['status'];

export const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'status::pending',
  planning: 'status::planning',
  implementing: 'status::implementing',
  review: 'status::review',
  completed: 'status::completed',
  blocked: 'status::blocked',
};

export const EPIC_STATUS_LABELS: Record<EpicStatus, string> = {
  planning: 'status::planning',
  implementing: 'status::implementing',
  completed: 'status::completed',
  blocked: 'status::blocked',
};

export const STATUS_COLORS: Record<TaskStatus, string> = {
  pending: '#888888',
  planning: '#428BCA',
  implementing: '#69D100',
  review: '#F0AD4E',
  completed: '#5CB85C',
  blocked: '#D9534F',
};

export const EPIC_STATUS_COLORS: Record<EpicStatus, string> = {
  planning: '#428BCA',
  implementing: '#69D100',
  completed: '#5CB85C',
  blocked: '#D9534F',
};

export function parseEpicId(label: string): { number: number; slug: string } | null {
  const match = label.match(/^epic::(\d+)-(.+)$/);
  if (!match) return null;
  return { number: parseInt(match[1], 10), slug: match[2] };
}

export function parseTaskId(id: string): { number: number; slug: string } | null {
  const match = id.match(/^TASK-(\d+)-(.+)$/);
  if (!match) return null;
  return { number: parseInt(match[1], 10), slug: match[2] };
}

export function formatEpicLabel(number: number, slug: string): string {
  return `epic::${String(number).padStart(3, '0')}-${slug}`;
}

export function formatTaskId(number: number, slug: string): string {
  return `TASK-${String(number).padStart(3, '0')}-${slug}`;
}

export function parseBranchName(
  branch: string,
): { type: 'plan' | 'execute'; entityType: 'epic' | 'task'; id: string } | null {
  const match = branch.match(/^(plan|execute)\/(EPIC|TASK)-(\d+)-(.+)$/);
  if (!match) return null;
  return {
    type: match[1] as 'plan' | 'execute',
    entityType: match[2].toLowerCase() as 'epic' | 'task',
    id: `${match[2]}-${match[3]}-${match[4]}`,
  };
}

export function generateBranchName(
  type: 'plan' | 'execute',
  entityType: 'epic' | 'task',
  number: number,
  slug: string,
): string {
  const prefix = type;
  const entityPrefix = entityType === 'epic' ? 'EPIC' : 'TASK';
  const paddedNumber = String(number).padStart(3, '0');
  return `${prefix}/${entityPrefix}-${paddedNumber}-${slug}`;
}

export interface CloneRequest {
  repositoryUrl: string;
  branch?: string;
  commit?: string;
  directory?: string;
  username?: string;
  password?: string;
}

export interface CloneResponse {
  success: boolean;
  directory: string;
  error?: string;
}

export interface PushRequest {
  directory: string;
  branch: string;
  message: string;
  authorName?: string;
  authorEmail?: string;
}

export interface PushResponse {
  success: boolean;
  error?: string;
}
