---
description: Work on a ticket end-to-end (questions -> plan -> implement -> verify -> update ticket)
argument-hint: T-XXX
---
Work on ticket $ARGUMENTS.

1. Find and read the ticket: `docs/planning/features/**/$ARGUMENTS*.md`. Also read `docs/ASSUMPTIONS.md` and relevant skills.
2. List any "Requirement questions" in the ticket whose Decision column is empty. For each, propose an assumption. STOP and ask me to confirm before continuing if any are high-risk.
3. Propose an implementation plan: files to create/change, DB changes, API contract, tests to add, risks. STOP and wait for my approval or edits.
4. Implement the approved plan in small steps. Run `npm run typecheck` and the relevant tests.
5. Check every acceptance criterion in the ticket; mark which are met with evidence (test name / command).
6. Draft text for the ticket's "Notes & decisions" section (I will rewrite it in my own words) and a suggested commit message `type($ARGUMENTS): ...`.
