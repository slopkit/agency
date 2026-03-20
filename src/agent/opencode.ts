import { createOpencode } from '@opencode-ai/sdk';
import type {
  AgentConfig,
  AgentHarness,
  AgentMessage,
  AgentModelConfig,
  AgentPromptResult,
  AgentSession,
} from './types.ts';
import { log, logError } from '../log.ts';

let opencodeInstance: Awaited<ReturnType<typeof createOpencode>> | null = null;

function checkApiKey(): void {
  const apiKey = Deno.env.get('OPENCODE_API_KEY');
  const step = 'opencode/api-key';

  log(step, 'Checking OPENCODE_API_KEY', {
    isSet: apiKey !== undefined,
    length: apiKey?.length ?? 0,
    preview: apiKey ? `${apiKey.substring(0, 8)}...` : null,
  });

  if (!apiKey || apiKey.length === 0) {
    logError(step, 'OPENCODE_API_KEY environment variable not set', {
      hint: 'Set OPENCODE_API_KEY in your CI/CD variables or environment',
    });
    console.error('');
    console.error('ERROR: OPENCODE_API_KEY environment variable not set.');
    console.error('');
    console.error('The agent requires an OpenCode API key to function.');
    console.error('Please set OPENCODE_API_KEY in your CI/CD variables or environment.');
    console.error('');
    console.error('Skipping agent execution.');
    Deno.exit(0);
  }

  log(step, 'OPENCODE_API_KEY found, proceeding with agent initialization');
}

export function initializeAgent(config?: AgentConfig): Promise<void> {
  checkApiKey();
  return opencodeHarness.initialize(config);
}

export function shutdownAgent(): void {
  return opencodeHarness.shutdown();
}

export const opencodeHarness: AgentHarness = {
  name: 'opencode',

  async initialize(config?: AgentConfig): Promise<void> {
    const step = 'opencode/initialize';
    log(step, 'Starting initialize', { config });

    if (opencodeInstance) {
      log(step, 'Already initialized, skipping');
      return;
    }

    const hostname = config?.hostname || '127.0.0.1';
    const port = config?.port || 4096;

    // Retry logic for slow CI environments
    const maxRetries = 3;
    const retryDelayMs = 2000;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        log(step, 'Creating opencode instance', { hostname, port, attempt, maxRetries });
        opencodeInstance = await createOpencode({ hostname, port });
        log(step, 'Initialized successfully', { hostname, port });
        return;
      } catch (error) {
        const isTimeout = error instanceof Error && error.message.includes('Timeout');
        const isLastAttempt = attempt === maxRetries;

        if (isTimeout && !isLastAttempt) {
          log(step, 'Server startup timeout, retrying...', { attempt, maxRetries, retryDelayMs });
          await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }

        logError(step, 'Failed to initialize', error);
        throw error;
      }
    }
  },

  shutdown(): void {
    const step = 'opencode/shutdown';
    log(step, 'Starting shutdown');

    if (!opencodeInstance) {
      log(step, 'Not initialized, nothing to shutdown');
      return;
    }

    try {
      opencodeInstance.server.close();
      opencodeInstance = null;
      log(step, 'Shutdown completed');
    } catch (error) {
      logError(step, 'Failed to shutdown', error);
      throw error;
    }
  },

  isInitialized(): boolean {
    return opencodeInstance !== null;
  },

  async getOrCreateSession(sessionId?: string, title?: string): Promise<AgentSession> {
    const step = 'opencode/session';
    const client = await getClient();

    try {
      if (sessionId) {
        log(step, 'Getting existing session', { sessionId });
        const session = await client.session.get({ path: { id: sessionId } });
        if (!session.data) {
          throw new Error('Failed to get session: no data returned');
        }
        log(step, 'Session retrieved', { sessionId: session.data.id });
        return {
          id: session.data.id,
        };
      }

      log(step, 'Creating new session', { title });
      const session = await client.session.create({
        body: { title: title || 'Agent Session' },
      });
      if (!session.data) {
        throw new Error('Failed to create session: no data returned');
      }
      log(step, 'Session created', { sessionId: session.data.id });
      return {
        id: session.data.id,
      };
    } catch (error) {
      logError(step, 'Failed to get/create session', error);
      throw error;
    }
  },

  async sendPrompt(
    sessionId: string,
    prompt: string,
    model?: AgentModelConfig,
  ): Promise<AgentPromptResult> {
    const step = 'opencode/prompt';
    const client = await getClient();

    const modelConfig = model?.model
      ? { providerID: model.provider || 'opencode', modelID: model.model }
      : undefined;

    try {
      log(step, 'Sending prompt', {
        sessionId,
        model: modelConfig,
        promptLength: prompt.length,
      });

      const result = await client.session.prompt({
        path: { id: sessionId },
        body: {
          parts: [{ type: 'text', text: prompt }],
          model: modelConfig,
        },
      });

      log(step, 'Prompt processed', {
        sessionId,
        hasData: !!result.data,
        hasParts: result.data ? 'parts' in result.data : false,
      });

      if (!result.data) {
        throw new Error('Prompt returned no data');
      }

      let responseText = '';
      if ('parts' in result.data) {
        const parts = result.data.parts || [];
        responseText = parts
          .filter((p: unknown) =>
            p && typeof p === 'object' && 'type' in p && (p as { type: string }).type === 'text'
          )
          .map((p: unknown) => (p as { text: string }).text)
          .join('\n');
        log(step, 'Extracted response text', {
          responseLength: responseText.length,
          partCount: parts.length,
        });
      }

      const messages = await this.getMessages(sessionId);

      return {
        response: responseText,
        messages,
      };
    } catch (error) {
      logError(step, 'Failed to send prompt', error);
      throw error;
    }
  },

  async getMessages(sessionId: string): Promise<AgentMessage[]> {
    const step = 'opencode/messages';
    const client = await getClient();

    try {
      log(step, 'Fetching messages', { sessionId });
      const messagesResult = await client.session.messages({
        path: { id: sessionId },
      });
      const rawMessages = messagesResult.data || [];

      const messages: AgentMessage[] = rawMessages.map((msg: unknown) => {
        if (msg && typeof msg === 'object' && 'role' in msg && 'content' in msg) {
          const m = msg as { role: string; content: unknown };
          return {
            role: m.role as AgentMessage['role'],
            content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          };
        }
        return {
          role: 'assistant' as const,
          content: JSON.stringify(msg),
        };
      });

      log(step, 'Messages retrieved', { sessionId, messageCount: messages.length });
      return messages;
    } catch (error) {
      logError(step, 'Failed to fetch messages', error);
      return [];
    }
  },
};

async function getClient() {
  if (!opencodeInstance) {
    await opencodeHarness.initialize();
  }
  if (!opencodeInstance) {
    throw new Error('Failed to initialize opencode');
  }
  return opencodeInstance.client;
}
