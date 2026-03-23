{{#if BLOCKED}}

## ⚠️ {{AGENT_TYPE}} Blocked

{{AGENT_OUTPUT}}

**Status:** `blocked` **Session ID:** `{{SESSION_ID}}`

---

_Please reply to this comment to resume the agent with additional context._ {{else}}

## {{AGENT_TYPE}} Output

{{AGENT_OUTPUT}}

**Session ID:** `{{SESSION_ID}}` {{/if}}
