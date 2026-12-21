import type {CapabilityId, PaymentsModuleConfig} from "./types.ts"

export interface PaymentsJobDefinition {
  name: string
  queue: string
  description: string
  /** Job runs when at least one of these capabilities is active. */
  capabilities: readonly CapabilityId[]
  deduplicationKey: string
  retry: {attempts: number; backoffMs: number}
  dlq: boolean
  timeoutMs: number
  schedule: string | null
  idempotent: boolean
  handler: string
}

/**
 * Job descriptors consumed by the host Raiton queue. The module never
 * implements a queue: it declares names, deduplication keys, retry, DLQ and
 * idempotency semantics, and the host applies its own outbox and retry policy.
 */
export const PAYMENTS_JOBS: readonly PaymentsJobDefinition[] = [
  {
    name: "payments.dunning.process",
    queue: "payments-dunning",
    description: "Traite les tentatives de recouvrement échues avec horloge injectable.",
    capabilities: ["dunning"],
    deduplicationKey: "payments:dunning:{tenantId}:{window}",
    retry: {attempts: 5, backoffMs: 30_000},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/5 * * * *",
    idempotent: true,
    handler: "dunning.processDue",
  },
  {
    name: "payments.invoice.renew",
    queue: "payments-invoices",
    description: "Génère et encaisse les factures de renouvellement des abonnements échus.",
    capabilities: ["invoices"],
    deduplicationKey: "payments:invoice:renew:{subscriptionId}:{periodStart}",
    retry: {attempts: 5, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 120_000,
    schedule: "0 * * * *",
    idempotent: true,
    handler: "subscriptions.renewDue",
  },
  {
    name: "payments.provider.sync",
    queue: "payments-reconciliation",
    description: "Synchronise l'état fournisseur et détecte les écarts de réconciliation.",
    capabilities: ["subscriptions", "invoices"],
    deduplicationKey: "payments:provider:sync:{tenantId}:{date}",
    retry: {attempts: 3, backoffMs: 120_000},
    dlq: true,
    timeoutMs: 300_000,
    schedule: "0 2 * * *",
    idempotent: true,
    handler: "reconciliation.detectDrift",
  },
  {
    name: "payments.webhook.process",
    queue: "payments-webhooks",
    description: "Applique les webhooks fournisseurs de façon idempotente (déduplication par event id).",
    capabilities: ["checkout", "subscriptions", "invoices"],
    deduplicationKey: "payments:webhook:{provider}:{eventId}",
    retry: {attempts: 8, backoffMs: 5_000},
    dlq: true,
    timeoutMs: 30_000,
    schedule: null,
    idempotent: true,
    handler: "reconciliation.handleWebhook",
  },
  {
    name: "payments.cleanup",
    queue: "payments-maintenance",
    description: "Purge les sessions expirées et les enregistrements d'idempotence anciens sans supprimer les preuves.",
    capabilities: ["foundation"],
    deduplicationKey: "payments:cleanup:{tenantId}:{date}",
    retry: {attempts: 2, backoffMs: 60_000},
    dlq: false,
    timeoutMs: 120_000,
    schedule: "0 3 * * *",
    idempotent: true,
    handler: "maintenance.cleanup",
  },
]

export interface PaymentsJobPlan {
  jobs: PaymentsJobDefinition[]
  queues: string[]
  outbox: boolean
  deadLetterQueue: string
}

export function planPaymentsJobs(config: PaymentsModuleConfig): PaymentsJobPlan {
  const enabled = new Set<string>(config.capabilities)
  const jobs = PAYMENTS_JOBS
    .filter(job => job.capabilities.length === 0 || job.capabilities.some(capability => enabled.has(capability)))
    .map(job => ({...job, capabilities: [...job.capabilities], retry: {...job.retry}}))
  return {
    jobs,
    queues: [...new Set(jobs.map(job => job.queue))],
    outbox: ["checkout", "subscriptions", "invoices", "dunning"].some(capability => enabled.has(capability)),
    deadLetterQueue: "payments-dlq",
  }
}

export const PAYMENTS_QUEUES = ["payments-dunning", "payments-invoices", "payments-reconciliation", "payments-webhooks", "payments-maintenance"] as const
export const PAYMENTS_DEAD_LETTER_QUEUE = "payments-dlq"
