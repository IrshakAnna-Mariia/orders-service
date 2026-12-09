# T-004 — AI tooling setup & requirements analysis
**Feature:** F00 Foundation · **Priority:** P0 · **Estimate:** 40 min analysis + 10 min setup · **Day/Block:** D1 0:00 · **Depends on:** —

## Context
Brief §4 and §8.7: show how AI helps analyse requirements, research, implement, review and fix — while you keep ownership. This ticket creates the evidence trail from minute one.

## Scope
- Copy `repo-scaffold/` → repo root (`CLAUDE.md`, `.claude/`, `.cursor/`, `docs/ai-log.md`)
- Put the brief as `docs/brief.md` (copy the text from PDF)
- Copy `features/` → `docs/planning/features/`
- Run `requirements-analyst`, merge output with existing ticket questions → create `docs/ASSUMPTIONS.md`
- Optional: e-mail recruiter with 3–5 high-risk questions (don't block on the answer)

## Requirement questions (meta)
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Is it OK to ask orders-service clarifying questions? | Brief says "make reasonable assumptions" — so assume, but sending a short list shows real-world behaviour. Mention it in README either way | low | |
| 2 | Should `.claude/` and planning docs be committed? | Yes — they are evidence of the workflow | low | |

## Acceptance criteria
- [ ] Claude Code lists the 4 subagents (`/agents`) and 3 commands
- [ ] `docs/ASSUMPTIONS.md` exists with ≥ 15 numbered assumptions, each tagged with brief section
- [ ] First `docs/ai-log.md` entry (requirements analysis)

## Implementation ideas — ASSUMPTIONS.md format
```
| ID | Area | Assumption | Why | Brief § |
| A-01 | Pricing | Discount applied before VAT, per line, half-up rounding | VAT on actual consideration; deterministic | 7.1 |
```
Keep "Open questions I would ask the PM" as a separate short section — reviewers like it.

## AI plan
1. `claude` in repo → `Use the requirements-analyst subagent on docs/brief.md and docs/planning/features. Compare with the questions already in the tickets; output only NEW items.`
2. You decide each one → ASSUMPTIONS.md (write decisions yourself, AI may format).
3. `/ai-log requirements analysis — agent found N new gaps, I accepted X, rejected Y because ...`
4. Share link of this planning chat → keep for AI_USAGE.md.

## Definition of done
Tooling committed (`chore(T-004): AI workflow config`), ASSUMPTIONS.md v1 committed.

## Notes & decisions
_(fill in)_
