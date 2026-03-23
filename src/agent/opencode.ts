import { createOpencodeClient } from '@opencode-ai/sdk';
import type {
  AgentConfig,
  AgentFormatConfig,
  AgentHarness,
  AgentMessage,
  AgentModelConfig,
  AgentPromptResult,
  AgentSession,
} from './types.ts';
import { log, logError } from '../log.ts';

type OpencodeClientType = ReturnType<typeof createOpencodeClient>;
let opencodeInstance: OpencodeClientType | null = null;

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

export function initializeAgent(config?: AgentConfig): void {
  checkApiKey();
  opencodeHarness.initialize(config);
}

export function shutdownAgent(): void {
  return opencodeHarness.shutdown();
}

export const opencodeHarness: AgentHarness = {
  name: 'opencode',

  initialize(config?: AgentConfig): void {
    const step = 'opencode/initialize';
    log(step, 'Starting initialize', { config });

    if (opencodeInstance) {
      log(step, 'Already initialized, skipping');
      return;
    }

    const serverUrl = config?.serverUrl || Deno.env.get('OPENCODE_SERVER_URL') ||
      'https://code.wsosnowski.pl';
    const directory = config?.directory || Deno.cwd();

    try {
      log(step, 'Connecting to OpenCode server', { serverUrl, directory });
      opencodeInstance = createOpencodeClient({
        baseUrl: serverUrl,
        directory,
      });
      log(step, 'Connected to OpenCode server', { serverUrl, directory });
    } catch (error) {
      logError(step, 'Failed to initialize', error);
      throw error;
    }
  },

  shutdown(): void {
    const step = 'opencode/shutdown';
    log(step, 'Starting shutdown');

    if (!opencodeInstance) {
      log(step, 'Not initialized, nothing to shutdown');
      return;
    }

    opencodeInstance = null;
    log(step, 'Shutdown completed');
  },

  isInitialized(): boolean {
    return opencodeInstance !== null;
  },

  async getOrCreateSession(sessionId?: string, title?: string): Promise<AgentSession> {
    const step = 'opencode/session';
    const client = getClient();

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
    format?: AgentFormatConfig,
  ): Promise<AgentPromptResult> {
    const step = 'opencode/prompt';
    const client = getClient();

    const modelConfig = model?.model
      ? { providerID: model.provider || 'opencode', modelID: model.model }
      : undefined;

    try {
      log(step, 'Sending prompt', {
        sessionId,
        model: modelConfig,
        promptLength: prompt.length,
        format: format?.type,
      });

      const body: {
        parts: Array<{ type: 'text'; text: string }>;
        model?: { providerID: string; modelID: string };
        format?: AgentFormatConfig;
      } = {
        parts: [{ type: 'text', text: prompt }],
        model: modelConfig,
      };

      if (format) {
        body.format = format;
      }

      const result = await client.session.prompt({
        path: { id: sessionId },
        body,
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
    const client = getClient();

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

function getClient(): OpencodeClientType {
  if (!opencodeInstance) {
    opencodeHarness.initialize();
  }
  if (!opencodeInstance) {
    throw new Error('Failed to initialize opencode');
  }
  return opencodeInstance;
}
