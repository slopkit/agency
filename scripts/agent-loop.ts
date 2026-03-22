#!/usr/bin/env -S deno run --allow-read --allow-write --allow-net --allow-run --allow-env

import type { GitLabClient } from '../src/gitlab.ts';
import { loadContextFromArtifact, resumeAgent, runAgent, shutdownAgent } from '../src/agent.ts';
import type { AgentResult } from '../src/types.ts';
import { log } from '../src/log.ts';

const POLL_INTERVAL_MS = 30000;
const MAX_POLL_ATTEMPTS = 120;
const OPENCODE_SERVER_URL = 'https://code.wsosnowski.pl';

function formatSessionLink(sessionId: string): string {
  return `[${sessionId}](${OPENCODE_SERVER_URL}/sessions/${sessionId})`;
}

function extractQuestion(response: string): string | null {
  const questionMatch = response.match(/\[QUESTION\]|\bQUESTION:|\b\?[^?]*\?$|\*\*Question:\*\*/i);
  if (questionMatch) {
    const lines = response.split('\n');
    const questionLines: string[] = [];
    let inQuestion = false;
    for (const line of lines) {
      if (line.match(/\[QUESTION\]|QUESTION:|\*\*Question:\*\*/i)) {
        inQuestion = true;
        questionLines.push(line.replace(/\[QUESTION\]|QUESTION:|\*\*Question:\*\*/i, '').trim());
      } else if (inQuestion) {
        if (line.trim() === '' || line.match(/^\[|^#{1,3}\s/)) {
          break;
        }
        questionLines.push(line.trim());
      }
    }
    return questionLines.join(' ').trim() || null;
  }
  return null;
}

function extractBlockedMessage(response: string): string | null {
  const blockedMatch = response.match(/\[BLOCKED\]|\bBLOCKED\b|blocked due to/i);
  if (blockedMatch) {
    return response;
  }
  return null;
}

function extractUserInput(
  notes: Array<{ author: { username: string }; body: string }>,
  lastNoteId: number,
): {
  input: string | null;
  newLastNoteId: number;
} {
  const userNotes = notes.filter((n) =>
    n.author.username !== 'gitlab-bot' &&
    !n.body.includes('AGENT:') &&
    !n.body.includes('Session ID:')
  );

  if (userNotes.length === 0) {
    return { input: null, newLastNoteId: lastNoteId };
  }

  const latestNote = userNotes[userNotes.length - 1];
  const latestNoteId = parseInt(String((latestNote as unknown as { id?: number }).id || 0), 10);

  if (latestNoteId <= lastNoteId) {
    return { input: null, newLastNoteId: lastNoteId };
  }

  return {
    input: latestNote.body,
    newLastNoteId: latestNoteId,
  };
}

export async function runAgentLoop(
  gitlab: GitLabClient,
  mrIid: number,
  promptFile: string,
  options?: {
    sessionId?: string;
    model?: string;
    provider?: string;
    directory?: string;
    onQuestion?: (question: string) => Promise<void>;
    onProgress?: (response: string) => void;
  },
): Promise<AgentResult> {
  const step = 'agent-loop';
  const { sessionId: existingSessionId, model, provider, directory } = options || {};
  let sessionId = existingSessionId;
  let lastNoteId = 0;
  let result: AgentResult;
  let pollAttempts = 0;

  log(step, 'Starting agent loop', { mrIid, directory });

  try {
    if (sessionId) {
      log(step, 'Resuming session', { sessionId });
      const previousMessages = await loadContextFromArtifact(sessionId);
      if (previousMessages.length > 0) {
        log(step, 'Loaded previous messages', { count: previousMessages.length });
      }
    }

    const promptContent = await Deno.readTextFile(promptFile);
    let currentPrompt = promptContent;

    while (true) {
      log(step, 'Running agent iteration', { sessionId: sessionId || 'new' });

      if (sessionId) {
        log(step, 'Resuming with user input', { promptLength: currentPrompt.length });
        result = await resumeAgent(sessionId, currentPrompt, { model, provider, directory });
      } else {
        log(step, 'Starting new session');
        result = await runAgent({ promptFile, model, provider, sessionId, directory });
      }

      sessionId = result.sessionId;
      log(step, 'Agent iteration complete', { sessionId, responseLength: result.response.length });

      if (options?.onProgress) {
        options.onProgress(result.response);
      }

      const blockedMessage = extractBlockedMessage(result.response);
      if (blockedMessage) {
        log(step, 'Agent is BLOCKED', { sessionId });
        const noteBody = `## Agent Blocked\n\n${blockedMessage}\n\n**Session:** ${
          formatSessionLink(sessionId)
        }\n\n---\n\n_Reply to this comment to resume the agent._`;
        await gitlab.createMergeRequestNote(mrIid, noteBody);
        log(step, 'Posted blocked note to MR', { mrIid });
        shutdownAgent();
        Deno.exit(1);
      }

      const question = extractQuestion(result.response);
      if (!question) {
        log(step, 'Agent completed (no question detected)', { sessionId });
        shutdownAgent();
        return result;
      }

      log(step, 'Agent asked question', { questionPreview: question.substring(0, 100) });

      if (options?.onQuestion) {
        await options.onQuestion(question);
      }

      const questionNoteBody = `## Agent Question\n\n${question}\n\n**Session:** ${
        formatSessionLink(sessionId)
      }\n\n---\n\n_Please reply to this comment with your answer. The agent will resume automatically._`;
      await gitlab.createMergeRequestNote(mrIid, questionNoteBody);
      log(step, 'Posted question to MR', { mrIid });

      log(step, 'Waiting for user response', { pollIntervalMs: POLL_INTERVAL_MS });

      pollAttempts = 0;
      while (pollAttempts < MAX_POLL_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

        const notes = await gitlab.getMergeRequestNotes(mrIid);
        const { input, newLastNoteId } = extractUserInput(
          notes as Array<{ author: { username: string }; body: string }>,
          lastNoteId,
        );

        if (input) {
          log(step, 'Received user input', { inputPreview: input.substring(0, 100) });
          lastNoteId = newLastNoteId;
          currentPrompt = `User response:\n\n${input}`;
          break;
        }

        pollAttempts++;
        log(step, 'Polling for user input', {
          attempt: pollAttempts,
          maxAttempts: MAX_POLL_ATTEMPTS,
        });
      }

      if (pollAttempts >= MAX_POLL_ATTEMPTS) {
        log(step, 'Max poll attempts reached', { sessionId });
        log(step, 'Re-run with --session-id and --resume flags to continue', { sessionId });
        shutdownAgent();
        Deno.exit(0);
      }
    }
  } finally {
    shutdownAgent();
  }
}

export { extractBlockedMessage, extractQuestion, extractUserInput };
