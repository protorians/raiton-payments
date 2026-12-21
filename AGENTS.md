# AGENTS.md — @raiton/payments

## Purpose

Payments and billing Bolt for Raiton: checkout, subscriptions, plans, entitlements, invoices,
taxes, refunds, dunning and reconciliation. It consumes Raiton auth, queues, events, contracts and
never reimplements them.

## Commands

```bash
bun install
bun run typecheck
bun test tests
```

## Invariants

- Capabilities are fail-closed and independently enableable; disabled capabilities mount no route,
  table, command, MCP tool or Studio resource and reject service calls with `PAYMENTS_CAPABILITY_DISABLED`.
- Card data (PAN, CVV, expiry) is rejected everywhere with `PAYMENTS_CARD_DATA_FORBIDDEN` and never
  stored, logged, emitted or included in fixtures.
- Webhooks are verified fail-closed (HMAC, timestamp tolerance, event-id deduplication).
- One CQRS handler per action is reused by REST, GraphQL, MCP, CLI and Studio.
- Multi-tenant mode requires a server-resolved tenant; foreign records return the same not-found
  error as missing records.
- No optional `@raiton/*` peer is statically imported; hooks are injected.
- Public errors carry stable `PAYMENTS_*` codes, French default messages and docs links.
- No secret in logs, events, audit metadata, errors or CLI output.

## Layout

- `source/types.ts`, `source/errors.ts`, `source/config.ts` — contracts, error catalogue, config.
- `source/services/` — plans, checkout, subscriptions, entitlements, invoices, taxes, dunning, reconciliation, audit.
- `source/adapters/memory.ts` — memory adapter and validation.
- `source/providers/` — fake, Stripe and Paddle providers with offline HTTP transport.
- `source/kernel.ts`, `source/plugin.ts`, `source/artifacts.ts` — runtime, plugin, health and bridge.
- `source/cqrs/`, `source/http/`, `source/controllers/`, `source/mcp/`, `source/agents/`,
  `source/graphql/`, `source/studio/`, `source/jobs.ts`, `source/persistence/`, `source/cli/`.
- `tests/` — deterministic tests with memory adapter, fake provider and injected clock.
