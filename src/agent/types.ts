export interface AgentMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface AgentSession {
  id: string;
  title?: string;
  createdAt?: string;
}

export interface AgentPromptResult {
  response: string;
  messages: AgentMessage[];
}

export interface AgentSessionResult {
  session: AgentSession;
  prompt: (text: string, model?: AgentModelConfig) => Promise<AgentPromptResult>;
  getMessages: () => Promise<AgentMessage[]>;
}

export interface AgentModelConfig {
  provider?: string;
  model?: string;
}

export interface AgentFormatConfig {
  type: 'json_schema';
  schema: Record<string, unknown>;
  retryCount?: number;
}

export interface AgentHarness {
  readonly name: string;
  initialize(config?: AgentConfig): void;
  shutdown(): void;
  isInitialized(): boolean;
  getOrCreateSession(sessionId?: string, title?: string): Promise<AgentSession>;
  sendPrompt(
    sessionId: string,
    prompt: string,
    model?: AgentModelConfig,
    format?: AgentFormatConfig,
  ): Promise<AgentPromptResult>;
  getMessages(sessionId: string): Promise<AgentMessage[]>;
}

export interface AgentConfig {
  serverUrl?: string;
  directory?: string;
  repository?: {
    url: string;
    branch?: string;
    commit?: string;
  };
}
