# @raiton/payments — Paiements & abonnements

[English](./README.md) | **Français**

> Checkout, abonnements, plans, entitlements, factures, taxes et dunning.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.23.2-beta.51`

## Rôle

`@raiton/payments` fournit les paiements et la facturation : checkout, abonnements, plans, prix, entitlements, factures, taxes, remboursements et dunning. Il s'appuie sur Stripe, Paddle ou un adaptateur interne, et expose les entitlements consommés par les modules et les kits. Il ne stocke jamais de données de carte et délègue la conformité PCI-DSS au fournisseur.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `foundation` | Noyau, configuration, adaptateur, plugin, diagnostic, audit, événements et CLI. | — |
| `checkout` | Sessions de paiement, moyens de paiement et retour de statut. | — |
| `subscriptions` | Abonnements, cycles, essais, upgrades, downgrades et annulation. | checkout |
| `plans` | Plans, prix, devises, intervalles et règles de facturation. | — |
| `entitlements` | Droits et limites par plan, organisation, utilisateur et feature. | subscriptions |
| `invoices` | Factures, avoirs, PDF, statuts et relances. | subscriptions |
| `taxes` | TVA, taxes locales, exonérations et calcul par juridiction. | invoices |
| `dunning` | Échecs de paiement, relances, grâce et résiliation. | subscriptions |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `payments.checkout`, `payments.subscribe`, `payments.entitlement`, `payments.invoice`.
- **CLI** : `raiton payments init`, `raiton payments plan`, `raiton payments sync`, `raiton payments doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Démarrage rapide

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

## Dépendances

- **`@raiton/auth`** : organisations, utilisateurs, rôles et scopes.
- **`@raiton/notify`** : relances, factures et notifications.
- **`@raiton/workflow`** : dunning, remboursements et approbations.
- **`@raiton/compliance`** : PCI-DSS, rétention et preuves.
- **`@raiton/vault`** : clés et secrets fournisseur.
- **`@raiton/studio`** : administration des plans, abonnements et factures.

## Documentation

- [Catalogue d'erreurs](./docs/errors.fr.md) — codes `PAYMENTS_*` stables, statuts HTTP et remédiation.
- [AGENTS.md](./AGENTS.md) — invariants et commandes pour les agents.
- [llms.txt](./llms.txt) — résumé compact pour les agents.
- [CHANGELOG.md](./CHANGELOG.md) — historique des versions.

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

La suite est déterministe et hors ligne : adaptateur mémoire, fournisseur fake, horloge injectée et aucun réseau ni secret réel.

## Principes

- Refus fail-closed sur la configuration, les secrets, les adaptateurs, l'autorisation et les données de carte.
- Aucune donnée de carte ni secret stocké, journalisé, émis ou renvoyé.
- Un handler CQRS unique par action, réutilisé par REST, GraphQL, MCP, CLI et Studio.
- Les effets asynchrones utilisent les files, retries, idempotence et DLQ de Raiton.
- L'isolation tenant et organisation est appliquée à chaque lecture et écriture.
- Les modules `@raiton/*` optionnels sont consommés via des hooks injectés, jamais importés statiquement.

## Licence

MIT © Protorians
