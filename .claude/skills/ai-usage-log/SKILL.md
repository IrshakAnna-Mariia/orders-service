---
name: ai-usage-log
description: Format for recording representative AI interactions in docs/ai-log.md (used later for docs/AI_USAGE.md). Use when the user runs /ai-log or asks to record how AI helped or failed.
---
Append an entry to `docs/ai-log.md`:

```
## <YYYY-MM-DD HH:mm> — <T-XXX> — <stage: analyse | research | implement | review | fix>
**Tool:** Claude Code (<agent/skill/command>) | Cursor | Copilot | Claude chat
**Prompt (excerpt):** > <1-4 lines, verbatim>
**AI output (summary):** <1-3 lines>
**My evaluation:** accepted | modified | rejected — <why, in the author's words>
**Outcome:** <what changed in code/docs; commit hash if known>
**Lesson / rule added:** <optional: e.g. added rule to CLAUDE.md>
```
Keep it short. Never include secrets or personal data. Ask the user for "My evaluation" if they haven't stated it — do not invent it.
