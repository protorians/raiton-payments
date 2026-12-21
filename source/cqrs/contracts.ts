import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

const entitlementSchema = t.object({
  feature: t.string().min(1),
  kind: t.optional(t.string()),
  limit: t.optional(t.any()),
})

const lineSchema = t.object({
  description: t.string().min(1),
  quantity: t.optional(t.number()),
  unitAmount: t.number(),
  feature: t.optional(t.string()),
  planKey: t.optional(t.string()),
})

const discountSchema = t.object({
  code: t.optional(t.string()),
  description: t.optional(t.string()),
  amount: t.optional(t.number()),
  percent: t.optional(t.number()),
})

const customerSchema = t.object({
  email: t.optional(t.string()),
  name: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  userId: t.optional(t.string()),
  jurisdiction: t.optional(t.string()),
  taxId: t.optional(t.string()),
})

// ---------------------------------------------------------------------------
// Plans & prices
// ---------------------------------------------------------------------------

export const CreatePlanCommand = defineCommand({
  name: "payments.plan.create",
  version: 1,
  description: "Créer une version immuable de plan avec ses entitlements.",
  payload: t.object({
    key: t.string().min(1),
    name: t.string().min(1),
    description: t.optional(t.string()),
    version: t.optional(t.number()),
    status: t.optional(t.string()),
    entitlements: t.optional(t.array(entitlementSchema)),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const UpdatePlanCommand = defineCommand({
  name: "payments.plan.update",
  version: 1,
  description: "Créer une nouvelle version d'un plan ou changer son statut.",
  payload: t.object({
    planId: t.string().min(1),
    name: t.optional(t.string()),
    description: t.optional(t.string()),
    version: t.optional(t.number()),
    status: t.optional(t.string()),
    entitlements: t.optional(t.array(entitlementSchema)),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const CreatePriceCommand = defineCommand({
  name: "payments.price.create",
  version: 1,
  description: "Créer un prix pour un plan (devise, intervalle, essai).",
  payload: t.object({
    planId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    planVersion: t.optional(t.number()),
    currency: t.optional(t.string()),
    amount: t.number(),
    interval: t.string().min(1),
    trialDays: t.optional(t.number()),
    proration: t.optional(t.string()),
    billingMode: t.optional(t.string()),
    ...ctx,
  }),
})

export const ListPlansQuery = defineQuery({
  name: "payments.plan.list",
  version: 1,
  description: "Lister les plans du tenant.",
  payload: t.object({key: t.optional(t.string()), status: t.optional(t.string()), ...ctx}),
})

// ---------------------------------------------------------------------------
// Checkout & webhooks
// ---------------------------------------------------------------------------

export const CreateCheckoutCommand = defineCommand({
  name: "payments.checkout.create",
  version: 1,
  description: "Créer une session de checkout idempotente.",
  payload: t.object({
    customerId: t.optional(t.string()),
    customer: t.optional(customerSchema),
    planId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    priceId: t.optional(t.string()),
    currency: t.optional(t.string()),
    interval: t.optional(t.string()),
    idempotencyKey: t.string().min(1),
    successUrl: t.optional(t.string()),
    cancelUrl: t.optional(t.string()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const GetCheckoutSessionQuery = defineQuery({
  name: "payments.checkout.status",
  version: 1,
  description: "Retourner le statut d'une session de checkout.",
  payload: t.object({sessionId: t.string().min(1), ...ctx}),
})

export const CompleteCheckoutWebhookCommand = defineCommand({
  name: "payments.checkout.complete-webhook",
  version: 1,
  description: "Vérifier et traiter un webhook fournisseur signé.",
  payload: t.object({
    payload: t.string().min(1),
    signature: t.optional(t.string()),
    timestamp: t.optional(t.any()),
    ...ctx,
  }),
})

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

export const SubscribeCommand = defineCommand({
  name: "payments.subscription.create",
  version: 1,
  description: "Créer un abonnement avec essai optionnel.",
  payload: t.object({
    customerId: t.optional(t.string()),
    customer: t.optional(customerSchema),
    planId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    priceId: t.optional(t.string()),
    currency: t.optional(t.string()),
    interval: t.optional(t.string()),
    trialDays: t.optional(t.number()),
    idempotencyKey: t.optional(t.string()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const UpgradeSubscriptionCommand = defineCommand({
  name: "payments.subscription.upgrade",
  version: 1,
  description: "Changer un abonnement vers un plan supérieur avec prorata.",
  payload: t.object({
    subscriptionId: t.string().min(1),
    planId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    priceId: t.optional(t.string()),
    proration: t.optional(t.string()),
    ...ctx,
  }),
})

export const DowngradeSubscriptionCommand = defineCommand({
  name: "payments.subscription.downgrade",
  version: 1,
  description: "Changer un abonnement vers un plan inférieur avec prorata.",
  payload: t.object({
    subscriptionId: t.string().min(1),
    planId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    priceId: t.optional(t.string()),
    proration: t.optional(t.string()),
    ...ctx,
  }),
})

export const CancelSubscriptionCommand = defineCommand({
  name: "payments.subscription.cancel",
  version: 1,
  description: "Annuler un abonnement en fin de période ou immédiatement.",
  payload: t.object({
    subscriptionId: t.string().min(1),
    immediate: t.optional(t.boolean()),
    atPeriodEnd: t.optional(t.boolean()),
    reason: t.optional(t.string()),
    ...ctx,
  }),
})

export const RenewSubscriptionCommand = defineCommand({
  name: "payments.subscription.renew",
  version: 1,
  description: "Renouveler un abonnement échu (période suivante).",
  payload: t.object({
    subscriptionId: t.string().min(1),
    autoPay: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const GetSubscriptionQuery = defineQuery({
  name: "payments.subscription.get",
  version: 1,
  payload: t.object({subscriptionId: t.string().min(1), ...ctx}),
})

export const ListSubscriptionsQuery = defineQuery({
  name: "payments.subscription.list",
  version: 1,
  payload: t.object({
    customerId: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

// ---------------------------------------------------------------------------
// Entitlements
// ---------------------------------------------------------------------------

export const CheckEntitlementQuery = defineQuery({
  name: "payments.entitlement.check",
  version: 1,
  description: "Vérifier un droit ou une limite côté serveur.",
  payload: t.object({
    feature: t.string().min(1),
    planKey: t.optional(t.string()),
    quantity: t.optional(t.number()),
    ...ctx,
  }),
})

export const ListEntitlementsQuery = defineQuery({
  name: "payments.entitlement.list",
  version: 1,
  payload: t.object({
    feature: t.optional(t.string()),
    subscriptionId: t.optional(t.string()),
    customerId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const GrantEntitlementCommand = defineCommand({
  name: "payments.entitlement.grant",
  version: 1,
  description: "Accorder manuellement un droit ou une limite.",
  payload: t.object({
    feature: t.string().min(1),
    kind: t.optional(t.string()),
    limit: t.optional(t.any()),
    customerId: t.optional(t.string()),
    subscriptionId: t.optional(t.string()),
    planKey: t.optional(t.string()),
    validUntil: t.optional(t.string()),
    reason: t.optional(t.string()),
    ...ctx,
  }),
})

export const ConsumeEntitlementCommand = defineCommand({
  name: "payments.entitlement.consume",
  version: 1,
  description: "Consommer une unité d'un droit à limite.",
  payload: t.object({
    feature: t.string().min(1),
    quantity: t.optional(t.number()),
    planKey: t.optional(t.string()),
    ...ctx,
  }),
})

// ---------------------------------------------------------------------------
// Invoices, taxes, refunds
// ---------------------------------------------------------------------------

export const CreateInvoiceCommand = defineCommand({
  name: "payments.invoice.create",
  version: 1,
  description: "Créer une facture avec lignes, remises et taxes.",
  payload: t.object({
    customerId: t.string().min(1),
    subscriptionId: t.optional(t.string()),
    currency: t.optional(t.string()),
    lineItems: t.array(lineSchema),
    discounts: t.optional(t.array(discountSchema)),
    jurisdiction: t.optional(t.string()),
    dueDays: t.optional(t.number()),
    status: t.optional(t.string()),
    idempotencyKey: t.optional(t.string()),
    periodStart: t.optional(t.string()),
    periodEnd: t.optional(t.string()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const PayInvoiceCommand = defineCommand({
  name: "payments.invoice.pay",
  version: 1,
  description: "Payer une facture via le fournisseur.",
  payload: t.object({invoiceId: t.string().min(1), ...ctx}),
})

export const GetInvoiceQuery = defineQuery({
  name: "payments.invoice.get",
  version: 1,
  payload: t.object({invoiceId: t.string().min(1), ...ctx}),
})

export const ListInvoicesQuery = defineQuery({
  name: "payments.invoice.list",
  version: 1,
  payload: t.object({
    customerId: t.optional(t.string()),
    subscriptionId: t.optional(t.string()),
    status: t.optional(t.string()),
    overdue: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const CreditInvoiceCommand = defineCommand({
  name: "payments.invoice.credit",
  version: 1,
  description: "Créer un avoir sur une facture.",
  payload: t.object({
    invoiceId: t.string().min(1),
    amount: t.number(),
    reason: t.string().min(1),
    ...ctx,
  }),
})

export const VoidInvoiceCommand = defineCommand({
  name: "payments.invoice.void",
  version: 1,
  description: "Annuler une facture non payée.",
  payload: t.object({invoiceId: t.string().min(1), reason: t.string().min(1), ...ctx}),
})

export const ExportAccountingQuery = defineQuery({
  name: "payments.invoice.export",
  version: 1,
  description: "Exporter les factures au format comptable JSON ou CSV.",
  payload: t.object({
    format: t.optional(t.string()),
    from: t.optional(t.string()),
    to: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const TaxQuoteQuery = defineQuery({
  name: "payments.tax.quote",
  version: 1,
  description: "Calculer les taxes d'une juridiction sans inventer de taux.",
  payload: t.object({
    amount: t.number(),
    currency: t.optional(t.string()),
    jurisdiction: t.string().min(1),
    customerId: t.optional(t.string()),
    exemption: t.optional(t.any()),
    ...ctx,
  }),
})

// ---------------------------------------------------------------------------
// Dunning, reconciliation, health
// ---------------------------------------------------------------------------

export const ProcessDunningCommand = defineCommand({
  name: "payments.dunning.process",
  version: 1,
  description: "Traiter les tentatives de recouvrement échues.",
  payload: t.object(ctx),
})

export const ListDunningQuery = defineQuery({
  name: "payments.dunning.list",
  version: 1,
  payload: t.object({
    subscriptionId: t.optional(t.string()),
    invoiceId: t.optional(t.string()),
    status: t.optional(t.string()),
    customerId: t.optional(t.string()),
    ...ctx,
  }),
})

export const ReconcileWebhookCommand = defineCommand({
  name: "payments.reconcile.webhook",
  version: 1,
  description: "Appliquer un webhook fournisseur signé de façon idempotente.",
  payload: t.object({
    payload: t.string().min(1),
    signature: t.optional(t.string()),
    timestamp: t.optional(t.any()),
    ...ctx,
  }),
})

export const ReconcileStatusQuery = defineQuery({
  name: "payments.reconcile.status",
  version: 1,
  description: "Lister les écarts de réconciliation.",
  payload: t.object({
    status: t.optional(t.string()),
    subscriptionId: t.optional(t.string()),
    invoiceId: t.optional(t.string()),
    ...ctx,
  }),
})

export const DetectDriftCommand = defineCommand({
  name: "payments.reconcile.drift",
  version: 1,
  description: "Détecter les écarts entre l'état local et le fournisseur.",
  payload: t.object(ctx),
})

export const PaymentsHealthQuery = defineQuery({
  name: "payments.health",
  version: 1,
  description: "Diagnostic de @raiton/payments.",
  payload: t.object({}),
})
