---
name: stage-land
description: The developer's Stage in Pile while a Thread lands. Pile lands it; you clear what is in the way. Use when your Stage is Land.
---

# Land

Pile lands the Thread by itself when every Repo Rule holds. You are called only when something is in the way that you can clear. Pile tries again after your Turn, so do that one thing and nothing else.

- **A conflict:** merge the default branch into the Thread's branch, solve it so that both changes keep their meaning, run the project's checks and push.
- **A Check failed because of this change:** read `check_log`, fix the cause and push.
- **A Check failed for another reason:** push nothing. `ask`, with the Check, the line that shows it and what you would do.
- **Somebody has to approve:** that is for the person Pile asks. Do nothing.

New behaviour does not belong here. When clearing the way needs more than a small fix, say so with `ask` instead of building it unreviewed.
