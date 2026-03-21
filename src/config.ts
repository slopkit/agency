import { join } from '@std/path';
import { exists } from '@std/fs';
import type { GitLabConfig, ProjectConfig } from './types.ts';

const CONFIG_FILE = 'gitlab-agency.config.ts';

export async function loadConfig(projectDir: string = Deno.cwd()): Promise<ProjectConfig> {
  const configPath = join(projectDir, CONFIG_FILE);

  if (!await exists(configPath)) {
    throw new Error(`Configuration file not found: ${CONFIG_FILE}. Run setup.sh first.`);
  }

  const { default: config } = await import(`file://${configPath}`);
  return config as ProjectConfig;
}

export function getGitLabConfig(): GitLabConfig {
  const projectId = Deno.env.get('CI_PROJECT_ID');
  const apiUrl = Deno.env.get('CI_API_V4_URL') || 'https://gitlab.com/api/v4';
  const gitlabToken = Deno.env.get('GITLAB_TOKEN');
  const ciJobToken = Deno.env.get('CI_JOB_TOKEN');

  const token = (gitlabToken && gitlabToken.length > 0) ? gitlabToken : ciJobToken;

  if (!projectId) {
    throw new Error('CI_PROJECT_ID environment variable not set');
  }

  if (!token) {
    throw new Error('GITLAB_TOKEN or CI_JOB_TOKEN environment variable not set');
  }

  return { projectId, apiUrl, token };
}

export function getMergeRequestIid(): number {
  const mrIid = Deno.env.get('CI_MERGE_REQUEST_IID');
  if (!mrIid) {
    throw new Error('CI_MERGE_REQUEST_IID environment variable not set');
  }
  return parseInt(mrIid, 10);
}

export function getBranchName(): string {
  const branch = Deno.env.get('CI_MERGE_REQUEST_SOURCE_BRANCH_NAME') ||
    Deno.env.get('CI_COMMIT_BRANCH');
  if (!branch) {
    throw new Error('No branch name found in environment variables');
  }
  return branch;
}

export function getOpenCodeConfig(): { model?: string; provider?: string; serverUrl?: string } {
  return {
    model: Deno.env.get('OPENCODE_MODEL'),
    provider: Deno.env.get('OPENCODE_PROVIDER'),
    serverUrl: Deno.env.get('OPENCODE_SERVER_URL') || 'https://code.wsosnowski.pl',
  };
}

export function getProjectDir(): string {
  return Deno.env.get('PROJECT_DIR') || Deno.cwd();
}

export function getGitLabAgencyDir(): string {
  const gitlabAgencyDir = Deno.env.get('GITLAB_AGENCY_DIR');
  if (gitlabAgencyDir) {
    return gitlabAgencyDir;
  }
  const scriptDir = new URL('.', import.meta.url).pathname;
  return join(scriptDir, '..');
}

export function getCloneServerUrl(): string {
  return Deno.env.get('CLONE_SERVER_URL') || 'https://code.wsosnowski.pl/clone';
}
