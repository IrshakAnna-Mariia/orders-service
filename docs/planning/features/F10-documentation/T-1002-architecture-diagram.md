# T-1002 — High-level architecture diagram & explanation
**Feature:** F10 Docs · **Priority:** P0 · **Estimate:** 20 min (draft started D1 after T-003) · **Day/Block:** D2 5:30 · **Depends on:** T-501, T-601

## Context
Brief §8.3: production architecture with components, infrastructure, responsibilities, data flows; what's implemented / simulated / needed for prod.

## Scope
`docs/ARCHITECTURE.md` with a mermaid diagram (GitHub renders it) — production view — and a table *Implemented / Simulated / Production-only*.

### Suggested production diagram (starting point)
```mermaid
flowchart LR
  U[Customer browser<br/>React SPA] -->|HTTPS| CDN[CDN / static hosting]
  U -->|REST /api| LB[Load balancer]
  LB --> API1[API instance 1<br/>Express, stateless]
  LB --> API2[API instance N]
  API1 & API2 -->|SQL, transactions| PG[(PostgreSQL primary<br/>orders, outbox)]
  PG -.replication.-> PGR[(Read replica)]
  subgraph Workers [Worker deployment - scaled independently]
    W1[Expiration sweeper]
    W2[Outbox relay]
  end
  W1 -->|conditional UPDATE| PG
  W2 -->|claim SKIP LOCKED| PG
  W2 -->|publish| MQ[[Message broker<br/>SQS/RabbitMQ - prod]]
  MQ --> EM[Email service consumer]
  MQ --> RF[Refund consumer]
  EM -->|SMTP/API| ESP[Email provider<br/>SES/SendGrid]
  RF --> PSP[Payment provider<br/>Stripe etc.]
  PSP -->|webhooks| LB
  API1 & W1 & W2 --> OBS[Logs / metrics / alerts]
```

### Implemented vs simulated table
| Component | Local | Production |
|---|---|---|
| API (stateless) | ✅ implemented | N instances behind LB |
| Worker (sweeper, outbox relay, refund processor) | ✅ implemented, separate process | Separate deployment, autoscaled on backlog |
| PostgreSQL | ✅ Docker | Managed (RDS/Cloud SQL), backups, PITR, pooler |
| Queue | ✅ outbox table + polling | Outbox → broker (SQS/RabbitMQ) when throughput grows |
| Email | 🟡 simulated (Mailpit + failure injection) | ESP (SES/SendGrid), bounce handling |
| Payments/refunds | 🟡 simulated gateway | PSP + webhook handler + reconciliation job |
| Auth | ❌ out of scope | Required before prod |
| Observability | 🟡 pino logs | Metrics (outbox lag, dead events, expirations), tracing, alerts |

### Also include: two sequence diagrams (mermaid `sequenceDiagram`)
1. Pay → TX(paid + outbox) → 200 → worker → email (with retry)
2. Expiry sweep vs late payment race (both conditional, one wins)

## Requirement questions
| # | Question | Proposed assumption | Risk | Decision |
|---|---|---|---|---|
| 1 | Diagram format? | Mermaid in markdown (versioned, renders on GitHub) + optionally PNG export | low | |

## AI plan
- Generate first draft with Claude, then **`architecture-reviewer` checks docs vs code** ("does the diagram match what's implemented?"). Fix discrepancies — log it.
- Must be able to explain every box without notes.

## Notes & decisions
_(fill in)_
