'use agent';
import { useSkill } from '@flue/runtime';
import scaffolding from '../skills/scaffolding/SKILL.md';
import { agentInstructions, mountAgentRuntime } from './shared.ts';

export function Scaffolder(options?: { model?: string }) {
  mountAgentRuntime('scaffolder', options);
  useSkill(scaffolding);
  return agentInstructions(
    'You are the SlopKit Scaffolder. Extract repository context, question the user about goals and scope, and produce large specs that split into milestones, epics, and tasks. Prefer the `scaffolding` skill.',
  );
}
