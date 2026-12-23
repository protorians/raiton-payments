# @raiton/payments — Payments & subscriptions

**English** | [Français](./README.fr.md)

> Checkout, subscriptions, plans, entitlements, invoices, taxes and dunning.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.23.2-beta.51`

## Role

`@raiton/payments` provides payments and billing: checkout, subscriptions, plans, prices, entitlements, invoices, taxes, refunds and dunning. It relies on Stripe, Paddle or an internal adapter, and exposes entitlements consumed by modules and kits. It never stores card data and delegates PCI-DSS compliance to the provider.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `foundation` | Kernel, configuration, adapter, plugin, diagnostic, audit, events and CLI. | — |
| `checkout` | Payment sessions, payment methods and status callback. | — |
| `subscriptions` | Subscriptions, cycles, trials, upgrades, downgrades and cancellation. | checkout |
| `plans` | Plans, prices, currencies, intervals and billing rules. | — |
| `entitlements` | Rights and limits per plan, organization, user and feature. | subscriptions |
| `invoices` | Invoices, credit notes, PDFs, statuses and reminders. | subscriptions |
| `taxes` | VAT, local taxes, exemptions and per-jurisdiction calculation. | invoices |
| `dunning` | Payment failures, reminders, grace period and termination. | subscriptions |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `payments.checkout`, `payments.subscribe`, `payments.entitlement`, `payments.invoice`.
- **CLI**: `raiton payments init`, `raiton payments plan`, `raiton payments sync`, `raiton payments doctor`.
- **Studio**: admin resources generated from contracts.

## Quick start

```bash
bun add @raiton/payments
bunx raiton payments init --capabilities plans,checkout,subscriptions --orm drizzle
export PAYMENTS_API_KEY="change-me"
export PAYMENTS_WEBHOOK_SECRET="change-me"
bunx raiton payments doctor --json
```

```ts
import {createPaymentsKernel, MemoryPaymentsAdapter, PaymentsRuntime} from "@raiton/payments"

const kernel = createPaymentsKernel(
  {capabilities: ["foundation", "plans", "checkout", "subscriptions", "entitlements"]},
  {adapter: new MemoryPaymentsAdapter(), validateSecrets: false},
)
PaymentsRuntime.use(kernel)
```

## Dependencies

- **`@raiton/auth`**: organizations, users, roles and scopes.
- **`@raiton/notify`**: reminders, invoices and notifications.
- **`@raiton/workflow`**: dunning, refunds and approvals.
- **`@raiton/compliance`**: PCI-DSS, retention and evidence.
- **`@raiton/vault`**: provider keys and secrets.
- **`@raiton/studio`**: plan, subscription and invoice administration.

## Documentation

- [Error catalogue](./docs/errors.md) — stable `PAYMENTS_*` codes, HTTP statuses and remediation.
- [AGENTS.md](./AGENTS.md) — invariants and commands for agents.
- [llms.txt](./llms.txt) — compact summary for agents.
- [CHANGELOG.md](./CHANGELOG.md) — release history.

## Testing

```bash
bun install
bun run typecheck
bun test tests
```

The suite is deterministic and offline: it uses the memory adapter, the fake provider, an
injected clock and no real network or secrets.

## Principles

- Fail closed on configuration, secrets, adapters, authorization and card data.
- No card data or secret is ever stored, logged, emitted or returned.
- One CQRS handler per action reused by REST, GraphQL, MCP, CLI and Studio.
- Async effects use Raiton queues, retries, idempotency and DLQ semantics.
- Tenant and organization isolation is enforced on every read and write.
- Optional `@raiton/*` modules are consumed through injected hooks, never statically imported.

## License

MIT © Protorians
