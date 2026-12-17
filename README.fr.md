# @raiton/payments — Paiements & abonnements

[English](./README.md) | **Français**

> Checkout, abonnements, plans, entitlements, factures, taxes et dunning.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/payments` fournit les paiements et la facturation : checkout, abonnements, plans, prix, entitlements, factures, taxes, remboursements et dunning. Il s'appuie sur Stripe, Paddle ou un adaptateur interne, et expose les entitlements consommés par les modules et les kits. Il ne stocke jamais de données de carte et délègue la conformité PCI-DSS au fournisseur.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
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

## Dépendances

- **`@raiton/auth`** : organisations, utilisateurs, rôles et scopes.
- **`@raiton/notify`** : relances, factures et notifications.
- **`@raiton/workflow`** : dunning, remboursements et approbations.
- **`@raiton/compliance`** : PCI-DSS, rétention et preuves.
- **`@raiton/vault`** : clés et secrets fournisseur.
- **`@raiton/studio`** : administration des plans, abonnements et factures.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-payments-foundation/spec.md
$speckit-plan specs/001-payments-foundation/spec.md
$speckit-tasks specs/001-payments-foundation/spec.md
```
