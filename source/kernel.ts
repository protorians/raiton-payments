import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  resolvePaymentsConfig,
  validateCapabilityComposition,
  validatePaymentsSecrets,
  normalizeCapability,
} from "./config.ts"
import {MemoryPaymentsAdapter, validatePaymentsAdapter} from "./adapters/memory.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "./errors.ts"
import * as eventsModule from "./events.ts"
import {PaymentsEventPublisher} from "./events.ts"
import {createPaymentProvider, validatePaymentProvider} from "./providers/index.ts"
import type {HttpTransport} from "./providers/http.ts"
import {AuditService} from "./services/audit.ts"
import {PlansService} from "./services/plans.ts"
import {CheckoutService} from "./services/checkout.ts"
import {SubscriptionsService} from "./services/subscriptions.ts"
import {EntitlementsService} from "./services/entitlements.ts"
import {InvoicesService} from "./services/invoices.ts"
import {TaxesService} from "./services/taxes.ts"
import {DunningService} from "./services/dunning.ts"
import {ReconciliationService} from "./services/reconciliation.ts"
import type {
  CapabilityId,
  PaymentProvider,
  PaymentsAdapter,
  PaymentsHealthCheck,
  PaymentsHealthReport,
  PaymentsHooks,
  PaymentsModuleConfig,
  PaymentsModuleConfigInput,
  PaymentsOperationContext,
  TaxProvider,
} from "./types.ts"

let providedAdapter: PaymentsAdapter | (() => PaymentsAdapter) | null = null
let lastKernel: PaymentsKernel | null = null

export function setPaymentsAdapter(adapter: PaymentsAdapter | (() => PaymentsAdapter) | null): void {
  providedAdapter = adapter
}

export function getPaymentsAdapter(): PaymentsAdapter {
  if (!providedAdapter) return new MemoryPaymentsAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getPaymentsKernel(): PaymentsKernel | null {
  return lastKernel
}

export interface PaymentsKernelOptions {
  adapter?: PaymentsAdapter
  now?: () => number
  validateSecrets?: boolean
  hooks?: PaymentsHooks
  provider?: PaymentProvider
  taxProvider?: TaxProvider | null
  env?: NodeJS.ProcessEnv
  transport?: HttpTransport
}

function isResolvedConfig(value: unknown): value is PaymentsModuleConfig {
  const candidate = value as PaymentsModuleConfig | undefined
  return Boolean(candidate
    && Array.isArray(candidate.capabilities)
    && candidate.dunning
    && candidate.entitlements
    && candidate.invoices
    && candidate.taxes
    && candidate.checkout
    && candidate.provider
    && candidate.secrets
    && candidate.persistence
    && candidate.quotas
    && candidate.trials)
}

export function pendingMigrations(config: PaymentsModuleConfig, workdir = process.cwd()): string[] {
  const orm = config.persistence.orm
  if (!orm) return []
  const manifestPath = path.join(workdir, config.persistence.manifest)
  if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    const missing = config.capabilities.filter(capability =>
      !Array.isArray(manifest.capabilities) || !manifest.capabilities.includes(capability))
    return missing.map(capability => `${orm}:${capability}`)
  } catch {
    return [`${orm}:manifest-invalid`]
  }
}

export class PaymentsKernel {
  readonly config: PaymentsModuleConfig
  readonly adapter: PaymentsAdapter
  readonly provider: PaymentProvider
  readonly taxProvider: TaxProvider | null
  readonly events: PaymentsEventPublisher
  readonly hooks: PaymentsHooks
  readonly env: NodeJS.ProcessEnv
  readonly eventsModule = eventsModule
  readonly audit: AuditService
  readonly plans: PlansService
  readonly checkout: CheckoutService
  readonly subscriptions: SubscriptionsService
  readonly entitlements: EntitlementsService
  readonly invoices: InvoicesService
  readonly taxes: TaxesService
  readonly dunning: DunningService
  readonly reconciliation: ReconciliationService

  private readonly clock: () => number

  constructor(
    config: PaymentsModuleConfig,
    adapter: PaymentsAdapter,
    options: {
      now?: () => number
      hooks?: PaymentsHooks
      provider?: PaymentProvider
      taxProvider?: TaxProvider | null
      env?: NodeJS.ProcessEnv
      transport?: HttpTransport
    } = {},
  ) {
    validatePaymentsAdapter(adapter)
    validateCapabilityComposition(config)
    const supported = adapter.capabilities.map(capability => normalizeCapability(capability))
    const missingCapabilities = config.capabilities.filter(capability => !supported.includes(capability))
    if (missingCapabilities.length) {
      throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_INCOMPLETE, {
        adapter: adapter.name,
        missingCapabilities,
        supported: adapter.capabilities,
        hint: "Activez uniquement les capacités prises en charge ou régénérez l'adaptateur.",
      })
    }
    this.clock = options.now ?? (() => Date.now())
    this.env = options.env ?? process.env
    this.hooks = options.hooks ?? {}
    this.config = config
    this.adapter = adapter
    const provider = options.provider ?? createPaymentProvider(config, this.env, {
      clock: this.clock,
      ...(options.transport ? {transport: options.transport} : {}),
    })
    validatePaymentProvider(provider)
    this.provider = provider
    this.taxProvider = options.taxProvider ?? null
    this.events = new PaymentsEventPublisher(this.clock)
    this.audit = new AuditService(this)
    this.plans = new PlansService(this)
    this.taxes = new TaxesService(this)
    this.invoices = new InvoicesService(this)
    this.subscriptions = new SubscriptionsService(this)
    this.entitlements = new EntitlementsService(this)
    this.checkout = new CheckoutService(this)
    this.dunning = new DunningService(this)
    this.reconciliation = new ReconciliationService(this)
  }

  now(): number {
    return this.clock()
  }

  iso(at?: number): string {
    return new Date(at ?? this.now()).toISOString()
  }

  /** Effective tenant boundary. Mono-tenant installations store tenantId = null. */
  tenantOf(ctx: PaymentsOperationContext = {}): string | null {
    if (!this.config.multiTenant) return null
    if (!ctx.tenantId) {
      throw new PaymentsError(PAYMENTS_ERRORS.TENANT_FORBIDDEN, {
        hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
      })
    }
    return ctx.tenantId
  }

  assertCapability(capability: CapabilityId): void {
    if (!this.config.capabilities.includes(capability)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CAPABILITY_DISABLED, {
        capability,
        active: this.config.capabilities,
        hint: `Activez la capacité "${capability}" dans la configuration.`,
      })
    }
  }

  webhookSecret(): string {
    const name = this.config.secrets.webhookSecretEnv
    const value = this.env[name]
    if (!value) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
        missing: [name],
        hint: `Définissez ${name} dans l'environnement : la vérification des webhooks est fail-closed.`,
      })
    }
    return value
  }

  apiKey(): string {
    const name = this.config.secrets.apiKeyEnv
    const value = this.env[name]
    if (!value) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
        missing: [name],
        hint: `Définissez ${name} dans l'environnement.`,
      })
    }
    return value
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    ctx: PaymentsOperationContext = {},
  ): Promise<void> {
    const correlate = ctx.correlationId ?? ctx.requestId ?? undefined
    await this.events.publish(definition, {
      eventId: crypto.randomUUID(),
      occurredAt: this.iso(),
      ...payload,
      ...(this.config.multiTenant && ctx.tenantId ? {tenantId: ctx.tenantId} : {}),
      ...(ctx.actorId ? {actorId: ctx.actorId} : {}),
      ...(correlate ? {correlationId: correlate} : {}),
    }, {
      actorId: ctx.actorId ?? null,
      tenantId: ctx.tenantId ?? null,
      correlationId: correlate ?? null,
    })
  }

  async recordAudit(
    resourceType: string,
    resourceId: string,
    action: string,
    decision: string,
    ctx: PaymentsOperationContext = {},
    metadata?: Record<string, unknown>,
  ) {
    return this.audit.record({
      resourceType,
      resourceId,
      action,
      decision,
      tenantId: ctx.tenantId ?? this.tenantOf(ctx),
      actorId: ctx.actorId ?? null,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      ...(metadata ? {metadata} : {}),
    }, ctx)
  }

  async signValue(value: unknown): Promise<string | null> {
    if (!this.hooks.vault?.sign) return null
    try {
      const signature = await this.hooks.vault.sign(value)
      return typeof signature === "string" && signature.length ? signature : null
    } catch {
      return null
    }
  }

  async encryptValue(value: unknown, ctx: PaymentsOperationContext, purpose: string): Promise<unknown> {
    if (!this.hooks.vault?.encrypt) return value
    try {
      return await this.hooks.vault.encrypt(value, {tenantId: ctx.tenantId ?? null, purpose})
    } catch {
      return value
    }
  }

  async decryptValue(value: unknown, ctx: PaymentsOperationContext, purpose: string): Promise<unknown> {
    if (!this.hooks.vault?.decrypt) return value
    try {
      return await this.hooks.vault.decrypt(value, {tenantId: ctx.tenantId ?? null, purpose})
    } catch {
      return value
    }
  }

  async notify(input: {
    channel: string
    template: string
    recipient?: string
    tenantId?: string | null
    data?: Record<string, unknown>
  }): Promise<void> {
    if (!this.hooks.notify?.send) return
    try {
      await this.hooks.notify.send(input)
    } catch {
      // A failing notification hook never breaks a payment transition.
    }
  }

  async startWorkflow(workflowName: string, input: Record<string, unknown>, ctx: PaymentsOperationContext = {}): Promise<void> {
    if (!this.hooks.workflow?.start) return
    try {
      await this.hooks.workflow.start({
        workflowName,
        input,
        tenantId: ctx.tenantId ?? null,
        correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      })
    } catch {
      // A failing workflow hook never breaks a payment transition.
    }
  }

  async health(workdir = process.cwd()): Promise<PaymentsHealthReport> {
    const checks: PaymentsHealthCheck[] = []
    checks.push({
      name: "adapter",
      status: this.adapter.name ? "pass" : "fail",
      message: `Adaptateur ${this.adapter.name} (${this.adapter.version})`,
      ...(this.adapter.name ? {} : {remediation: "Configurez MemoryPaymentsAdapter ou un adaptateur ORM généré."}),
    })
    const supported = this.adapter.capabilities.map(capability => normalizeCapability(capability))
    for (const capability of this.config.capabilities) {
      checks.push(supported.includes(capability)
        ? {name: `capability:${capability}`, status: "pass"}
        : {
            name: `capability:${capability}`,
            status: "fail",
            message: "Capacité non prise en charge par l'adaptateur",
            remediation: "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
          })
    }
    try {
      const providerHealth = this.provider.health
        ? await this.provider.health()
        : {status: "pass" as const, message: `Fournisseur ${this.provider.name} (${this.provider.version})`}
      checks.push({
        name: "provider",
        status: providerHealth.status,
        message: providerHealth.message ?? `Fournisseur ${this.provider.name}`,
        ...(providerHealth.status === "fail"
          ? {remediation: "Vérifiez la configuration du fournisseur et sa clé API."}
          : {}),
      })
    } catch {
      checks.push({
        name: "provider",
        status: "fail",
        message: `Fournisseur ${this.provider.name} indisponible`,
        remediation: "Vérifiez la connectivité et la configuration du fournisseur.",
      })
    }
    for (const [label, envName] of [
      ["clé API", this.config.secrets.apiKeyEnv],
      ["webhook", this.config.secrets.webhookSecretEnv],
    ] as const) {
      if (this.provider.name === "fake") {
        checks.push({name: `secret:${envName}`, status: "pass", message: `Non requis pour le fournisseur déterministe fake.`})
      } else {
        checks.push(this.env[envName]
          ? {name: `secret:${envName}`, status: "pass"}
          : {
              name: `secret:${envName}`,
              status: "fail",
              message: `Secret de ${label} absent`,
              remediation: `Définissez ${envName} dans l'environnement.`,
            })
      }
    }
    const migrations = pendingMigrations(this.config, workdir)
    if (migrations.length) {
      checks.push({
        name: "migrations",
        status: "warn",
        message: `Migrations en attente: ${migrations.join(", ")}`,
        remediation: `Exécutez \`raiton payments generate --orm ${this.config.persistence.orm ?? "generic"}\` (aucune application automatique en production).`,
      })
    } else if (this.config.persistence.orm) {
      checks.push({name: "migrations", status: "pass"})
    }
    if (this.config.capabilities.includes("dunning")) {
      const attempts = await this.adapter.dunningAttempts.findMany()
      const failed = attempts.filter(attempt => attempt.status === "failed").length
      if (failed > 0) {
        checks.push({
          name: "dunning:failed",
          status: "warn",
          message: `${failed} tentative(s) de relance en échec`,
          remediation: "Vérifiez le fournisseur puis exécutez `raiton payments dunning --process` ou le job payments.dunning.process.",
        })
      }
      const nowIso = this.iso()
      const overdue = attempts.filter(attempt => attempt.status === "scheduled" && attempt.dueAt <= nowIso).length
      if (overdue > 0) {
        checks.push({
          name: "dunning:due",
          status: "warn",
          message: `${overdue} tentative(s) de relance échue(s) non traitée(s)`,
          remediation: "Exécutez `raiton payments dunning --process` ou le scheduler de maintenance.",
        })
      }
      const subscriptions = await this.adapter.subscriptions.findMany({status: "past_due"})
      if (subscriptions.length) {
        let unscheduled = 0
        for (const subscription of subscriptions) {
          const scheduled = attempts.filter(attempt =>
            attempt.subscriptionId === subscription.id && attempt.status === "scheduled").length
          if (!scheduled) unscheduled += 1
        }
        if (unscheduled > 0) {
          checks.push({
            name: "dunning:unscheduled",
            status: "warn",
            message: `${unscheduled} abonnement(s) impayé(s) sans relance planifiée`,
            remediation: "Déclenchez une relance via le webhook invoice.payment_failed ou `dunning.onPaymentFailure`.",
          })
        }
      }
    }
    if (this.config.capabilities.includes("invoices")) {
      const invoices = await this.adapter.invoices.findMany({status: "open"})
      const nowIso = this.iso()
      const overdue = invoices.filter(invoice => invoice.dueAt && invoice.dueAt <= nowIso).length
      if (overdue > 0) {
        checks.push({
          name: "invoices:overdue",
          status: "warn",
          message: `${overdue} facture(s) échue(s) non payée(s)`,
          remediation: "Encaissez ou relancez les factures (`raiton payments invoice --pay <id>`).",
        })
      }
      const failedPayments = (await this.adapter.payments.findMany({status: "failed"})).length
      if (failedPayments > 0) {
        checks.push({
          name: "payments:failed",
          status: "warn",
          message: `${failedPayments} paiement(s) en échec`,
          remediation: "Vérifiez les paiements en échec et les tentatives de dunning associées.",
        })
      }
    }
    const status = checks.some(check => check.status === "fail")
      ? "unhealthy"
      : checks.some(check => check.status === "warn")
        ? "degraded"
        : "healthy"
    return {
      status,
      adapter: this.adapter.name,
      adapterVersion: this.adapter.version,
      provider: this.provider.name,
      providerVersion: this.provider.version,
      capabilities: [...this.config.capabilities],
      pendingMigrations: migrations,
      checks,
    }
  }
}

export function createPaymentsKernel(
  input: PaymentsModuleConfigInput | PaymentsModuleConfig = {},
  options: PaymentsKernelOptions = {},
): PaymentsKernel {
  const config = isResolvedConfig(input) ? input : resolvePaymentsConfig(input)
  if (options.validateSecrets !== false) validatePaymentsSecrets(config, options.env ?? process.env)
  const adapter = options.adapter ?? getPaymentsAdapter()
  const kernel = new PaymentsKernel(config, adapter, {
    now: options.now,
    hooks: options.hooks,
    provider: options.provider,
    taxProvider: options.taxProvider,
    env: options.env,
    transport: options.transport,
  })
  return kernel
}

/** Process-wide runtime consumed by handlers, controllers, MCP tools and the CLI. */
export class PaymentsRuntime {
  private static _instance: PaymentsKernel | null = null

  static get current(): PaymentsKernel | null {
    return this._instance
  }

  static configure(input: PaymentsModuleConfigInput | PaymentsModuleConfig, options: PaymentsKernelOptions = {}): PaymentsKernel {
    const kernel = createPaymentsKernel(input, options)
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static use(kernel: PaymentsKernel): PaymentsKernel {
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static require(): PaymentsKernel {
    if (!this._instance) {
      throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_MISSING, {
        hint: "Montez PaymentsPlugin ou appelez PaymentsRuntime.configure() avant d'utiliser @raiton/payments.",
      })
    }
    return this._instance
  }

  static reset(): void {
    this._instance = null
  }
}
