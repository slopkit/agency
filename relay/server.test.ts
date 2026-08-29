import { describe, it, expect } from 'vitest';
import { mapWebhookToTriggerVars } from './server.ts';

describe('mapWebhookToTriggerVars', () => {
  it('maps issue open', () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: 'issue',
      object_attributes: { action: 'open', iid: 9 },
    });
    expect(vars).toEqual({
      KIT_EVENT: 'issue',
      KIT_ACTION: 'open',
      KIT_IID: '9',
      KIT_MESSAGE: 'Sync issue #9 (open)',
    });
  });

  it('maps merge request note', () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: 'note',
      object_attributes: { id: 1 },
      merge_request: { iid: 3 },
    });
    expect(vars?.KIT_EVENT).toBe('note');
    expect(vars?.KIT_MR_IID).toBe('3');
  });

  it('ignores unknown events', () => {
    expect(mapWebhookToTriggerVars({ object_kind: 'pipeline' })).toBeNull();
  });
});
