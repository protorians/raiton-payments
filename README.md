# @raiton/payments — Payments & subscriptions

**English** | [Français](./README.fr.md)

> Checkout, subscriptions, plans, entitlements, invoices, taxes and dunning.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/payments` provides payments and billing: checkout, subscriptions, plans, prices, entitlements, invoices, taxes, refunds and dunning. It relies on Stripe, Paddle or an internal adapter, and exposes entitlements consumed by modules and kits. It never stores card data and delegates PCI-DSS compliance to the provider.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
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

## Dependencies

- **`@raiton/auth`**: organizations, users, roles and scopes.
- **`@raiton/notify`**: reminders, invoices and notifications.
- **`@raiton/workflow`**: dunning, refunds and approvals.
- **`@raiton/compliance`**: PCI-DSS, retention and evidence.
- **`@raiton/vault`**: provider keys and secrets.
- **`@raiton/studio`**: plan, subscription and invoice administration.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-payments-foundation/spec.md
$speckit-plan specs/001-payments-foundation/spec.md
$speckit-tasks specs/001-payments-foundation/spec.md
```
