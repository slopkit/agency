import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';

export type TriggerVars = Record<string, string>;

/**
 * Map a GitLab webhook payload to pipeline trigger variables.
 * Returns null when the event should be ignored.
 */
export function mapWebhookToTriggerVars(event: unknown): TriggerVars | null {
  if (!event || typeof event !== 'object') return null;
  const body = event as Record<string, unknown>;
  const objectKind = body.object_kind;

  if (objectKind === 'issue') {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    return {
      KIT_EVENT: 'issue',
      KIT_ACTION: String(attrs.action ?? ''),
      KIT_IID: String(attrs.iid ?? ''),
      KIT_MESSAGE: `Sync issue #${attrs.iid} (${attrs.action})`,
    };
  }

  if (objectKind === 'merge_request') {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    return {
      KIT_EVENT: 'merge_request',
      KIT_ACTION: String(attrs.action ?? ''),
      KIT_MR_IID: String(attrs.iid ?? ''),
      KIT_IID: String(attrs.iid ?? ''),
      KIT_MESSAGE: `Sync MR !${attrs.iid} (${attrs.action})`,
    };
  }

  if (objectKind === 'note') {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    const mr = body.merge_request as Record<string, unknown> | undefined;
    const issue = body.issue as Record<string, unknown> | undefined;
    if (!attrs) return null;
    if (mr) {
      return {
        KIT_EVENT: 'note',
        KIT_ACTION: 'note',
        KIT_MR_IID: String(mr.iid ?? ''),
        KIT_IID: String(mr.iid ?? ''),
        KIT_MESSAGE: `MR note on !${mr.iid}`,
      };
    }
    if (issue) {
      return {
        KIT_EVENT: 'note',
        KIT_ACTION: 'note',
        KIT_IID: String(issue.iid ?? ''),
        KIT_MESSAGE: `Issue note on #${issue.iid}`,
      };
    }
  }

  return null;
}

export async function triggerPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const url = `${opts.gitlabUrl}/api/v4/projects/${encodeURIComponent(opts.projectId)}/trigger/pipeline`;
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: opts.token,
      ref: opts.ref,
      variables: opts.variables,
    }),
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createRelayHandler(env: NodeJS.ProcessEnv = process.env) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST' || req.url !== '/hooks/gitlab') {
      res.writeHead(404).end('not found');
      return;
    }
    try {
      const raw = await readBody(req);
      const event = JSON.parse(raw);
      const variables = mapWebhookToTriggerVars(event);
      if (!variables) {
        res.writeHead(204).end();
        return;
      }
      const gitlabUrl = env.GITLAB_URL || `https://${env.GITLAB_HOST || 'gitlab.techtailors.net'}`;
      const projectId = env.GITLAB_PROJECT_ID || '';
      const token = env.PIPELINE_TRIGGER_TOKEN || '';
      const ref = env.KIT_TRIGGER_REF || 'main';
      if (!projectId || !token) {
        res.writeHead(500).end('GITLAB_PROJECT_ID and PIPELINE_TRIGGER_TOKEN required');
        return;
      }
      const upstream = await triggerPipeline({
        gitlabUrl,
        projectId,
        token,
        ref,
        variables,
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(text);
    } catch (error) {
      res.writeHead(400).end(error instanceof Error ? error.message : String(error));
    }
  };
}

import { pathToFileURL } from 'node:url';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8787);
  createServer(createRelayHandler()).listen(port, () => {
    console.log(`slopkit webhook relay on :${port}`);
  });
}
