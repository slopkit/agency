import { createOpencode } from '@opencode-ai/sdk';
import type { AgentConfig, AgentResult } from './types.ts';
import { join } from '@std/path';
import { ensureDir } from '@std/fs';

let opencodeInstance: Awaited<ReturnType<typeof createOpencode>> | null = null;

export async function initializeAgent(
  config?: { hostname?: string; port?: number },
): Promise<void> {
  if (!opencodeInstance) {
    opencodeInstance = await createOpencode({
      hostname: config?.hostname || '127.0.0.1',
      port: config?.port || 4096,
    });
  }
}

export function shutdownAgent() {
  if (opencodeInstance) {
    opencodeInstance.server.close();
    opencodeInstance = null;
  }
}

export async function runAgent(config: AgentConfig): Promise<AgentResult> {
  const { client, server } = await createOpencode({
    hostname: '127.0.0.1',
    port: 4096,
  });

  try {
    const session = config.sessionId
      ? await client.session.get({ path: { id: config.sessionId } })
      : await client.session.create({
        body: { title: `Agent: ${config.promptFile}` },
      });

    if (!session.data) {
      throw new Error('Failed to create or get session');
    }

    const sessionId = session.data.id;

    const promptContent = await Deno.readTextFile(config.promptFile);

    const model = config.model
      ? { providerID: config.provider || 'opencode', modelID: config.model }
      : undefined;

    const result = await client.session.prompt({
      path: { id: sessionId },
      body: {
        parts: [{ type: 'text', text: promptContent }],
        model,
      },
    });

    const messages = await client.session.messages({
      path: { id: sessionId },
    });

    const artifactsDir = join(Deno.cwd(), 'artifacts');
    await ensureDir(artifactsDir);
    const artifactPath = join(artifactsDir, `${sessionId}.json`);

    await Deno.writeTextFile(
      artifactPath,
      JSON.stringify(
        {
          sessionId,
          promptFile: config.promptFile,
          timestamp: new Date().toISOString(),
          messages: messages.data,
        },
        null,
        2,
      ),
    );

    let responseText = '';
    if (result.data && 'parts' in result.data) {
      const parts = result.data.parts || [];
      responseText = parts
        .filter((p: unknown) =>
          p && typeof p === 'object' && 'type' in p && (p as { type: string }).type === 'text'
        )
        .map((p: unknown) => (p as { text: string }).text)
        .join('\n');
    }

    return {
      sessionId,
      response: responseText,
      messages: messages.data || [],
    };
  } finally {
    server.close();
  }
}

export async function resumeAgent(
  sessionId: string,
  newPrompt: string,
  config?: { model?: string; provider?: string },
): Promise<AgentResult> {
  const { client, server } = await createOpencode({
    hostname: '127.0.0.1',
    port: 4096,
  });

  try {
    const session = await client.session.get({ path: { id: sessionId } });

    if (!session.data) {
      throw new Error('Failed to get session');
    }

    const model = config?.model
      ? { providerID: config?.provider || 'opencode', modelID: config.model }
      : undefined;

    const result = await client.session.prompt({
      path: { id: session.data.id },
      body: {
        parts: [{ type: 'text', text: newPrompt }],
        model,
      },
    });

    const messages = await client.session.messages({
      path: { id: session.data.id },
    });

    const artifactsDir = join(Deno.cwd(), 'artifacts');
    await ensureDir(artifactsDir);
    const artifactPath = join(artifactsDir, `${session.data.id}.json`);

    await Deno.writeTextFile(
      artifactPath,
      JSON.stringify(
        {
          sessionId: session.data.id,
          timestamp: new Date().toISOString(),
          messages: messages.data,
        },
        null,
        2,
      ),
    );

    let responseText = '';
    if (result.data && 'parts' in result.data) {
      const parts = result.data.parts || [];
      responseText = parts
        .filter((p: unknown) =>
          p && typeof p === 'object' && 'type' in p && (p as { type: string }).type === 'text'
        )
        .map((p: unknown) => (p as { text: string }).text)
        .join('\n');
    }

    return {
      sessionId: session.data.id,
      response: responseText,
      messages: messages.data || [],
    };
  } finally {
    server.close();
  }
}

export async function loadContextFromArtifact(sessionId: string): Promise<unknown[]> {
  const artifactPath = join(Deno.cwd(), 'artifacts', `${sessionId}.json`);

  try {
    const content = await Deno.readTextFile(artifactPath);
    const data = JSON.parse(content);
    return data.messages || [];
  } catch {
    return [];
  }
}
