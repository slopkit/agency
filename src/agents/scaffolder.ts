'use agent';
import { useModel, useSandbox } from '@flue/runtime';
import { local } from '@flue/runtime/node';
import { getProjectModel } from '../config/model.ts';

export function Scaffolder(options?: { model?: string }) {
  useModel(getProjectModel({ agentModel: options?.model }));
  useSandbox(local({ env: { GITLAB_TOKEN: process.env.GITLAB_TOKEN || '' } }));
  return 'You are the SlopKit Scaffolder stub. Reply in one short sentence that you are online.';
}
