---
description: Run the code-reviewer subagent on the current branch diff and summarise findings
---
Use the code-reviewer subagent to review `git diff main...HEAD` (and uncommitted changes if any).
Then summarise: Blockers / Should fix / Nits / Test gaps. For each blocker propose a minimal fix but DO NOT apply it until I say which ones to fix.
