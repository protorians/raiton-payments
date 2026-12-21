import {
  CancelSubscriptionCommand,
  CheckEntitlementQuery,
  ConsumeEntitlementCommand,
  CreateCheckoutCommand,
  CreateInvoiceCommand,
  CreatePlanCommand,
  CreatePriceCommand,
  CreditInvoiceCommand,
  DetectDriftCommand,
  ExportAccountingQuery,
  GetCheckoutSessionQuery,
  GetInvoiceQuery,
  GetSubscriptionQuery,
  GrantEntitlementCommand,
  ListDunningQuery,
  ListEntitlementsQuery,
  ListInvoicesQuery,
  ListPlansQuery,
  ListSubscriptionsQuery,
  PayInvoiceCommand,
  PaymentsHealthQuery,
  ProcessDunningCommand,
  ReconcileStatusQuery,
  ReconcileWebhookCommand,
  RenewSubscriptionCommand,
  SubscribeCommand,
  TaxQuoteQuery,
  UpdatePlanCommand,
  UpgradeSubscriptionCommand,
  DowngradeSubscriptionCommand,
  VoidInvoiceCommand,
} from "../cqrs/contracts.ts"

/**
 * Studio resources generated from the same CQRS contracts as REST, GraphQL,
 * MCP and CLI. No second admin UI and no second source of truth.
 */
export interface PaymentsStudioResource {
  id: string
  label: string
  capability: string
  list?: unknown
  detail?: unknown
  inspect?: unknown
  actions: readonly unknown[]
  sensitive?: boolean
}

export const PAYMENTS_STUDIO_RESOURCES: readonly PaymentsStudioResource[] = [
  {
    id: "payment-plans",
    label: "Plans et prix",
    capability: "plans",
    list: ListPlansQuery,
    actions: [CreatePlanCommand, UpdatePlanCommand, CreatePriceCommand],
  },
  {
    id: "payment-checkout",
    label: "Sessions de checkout",
    capability: "checkout",
    detail: GetCheckoutSessionQuery,
    actions: [CreateCheckoutCommand, ReconcileWebhookCommand],
  },
  {
    id: "payment-subscriptions",
    label: "Abonnements",
    capability: "subscriptions",
    list: ListSubscriptionsQuery,
    detail: GetSubscriptionQuery,
    actions: [
      SubscribeCommand,
      UpgradeSubscriptionCommand,
      DowngradeSubscriptionCommand,
      CancelSubscriptionCommand,
      RenewSubscriptionCommand,
    ],
  },
  {
    id: "payment-entitlements",
    label: "Entitlements",
    capability: "entitlements",
    list: ListEntitlementsQuery,
    inspect: CheckEntitlementQuery,
    actions: [GrantEntitlementCommand, ConsumeEntitlementCommand],
    sensitive: true,
  },
  {
    id: "payment-invoices",
    label: "Factures",
    capability: "invoices",
    list: ListInvoicesQuery,
    detail: GetInvoiceQuery,
    actions: [CreateInvoiceCommand, PayInvoiceCommand, CreditInvoiceCommand, VoidInvoiceCommand, ExportAccountingQuery],
  },
  {
    id: "payment-taxes",
    label: "Taxes",
    capability: "taxes",
    inspect: TaxQuoteQuery,
    actions: [],
  },
  {
    id: "payment-dunning",
    label: "Relances",
    capability: "dunning",
    list: ListDunningQuery,
    actions: [ProcessDunningCommand],
  },
  {
    id: "payment-reconciliation",
    label: "Réconciliation",
    capability: "foundation",
    list: ReconcileStatusQuery,
    actions: [ReconcileWebhookCommand, DetectDriftCommand],
  },
  {
    id: "payment-health",
    label: "Diagnostic",
    capability: "foundation",
    inspect: PaymentsHealthQuery,
    actions: [],
  },
]
