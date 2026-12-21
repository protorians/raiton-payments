import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  DEFAULT_PAYMENTS_CONFIG,
  PAYMENTS_CONFIG_FILE,
  PERSISTENCE_MANIFEST,
  SUPPORTED_PROVIDERS,
  configPath,
  resolveCapabilities,
  resolvePaymentsConfig,
} from "../config.ts"
import {isPaymentsError, PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import {MemoryPaymentsAdapter} from "../adapters/memory.ts"
import {createPaymentsKernel, PaymentsKernel, PaymentsRuntime} from "../kernel.ts"
import {paymentsHealth} from "../plugin.ts"
import {checkAgainstManifest, planPersistence, writePersistence} from "../persistence/generator.ts"
import {
  CAPABILITY_DEFINITIONS,
  IMPLEMENTED_CAPABILITIES,
  type PaymentsModuleConfigInput,
  type PaymentsOperationContext,
  type PlanEntitlement,
} from "../types.ts"
import {
  boolean,
  list,
  loadModuleConfig,
  loadResolvedConfig,
  parseJsonInput,
  projectExists,
  writeModuleConfig,
} from "./runtime.ts"

export interface CliResult {
  code: number
  data?: unknown
  message?: string
}

const EXIT = {success: 0, usage: 1, failure: 2}

function result(code: number, data?: unknown, message?: string): CliResult {
  return {code, data, message}
}

function errorResult(error: unknown): CliResult {
  if (isPaymentsError(error)) {
    const code = error.status >= 500 ? EXIT.failure : EXIT.usage
    return result(code, {error: true, ...error.toJSON()}, error.message)
  }
  const anyError = error as any
  return result(EXIT.failure, {
    error: true,
    code: "PAYMENTS_INTERNAL_ERROR",
    message: anyError?.message ?? String(error),
  }, anyError?.message)
}

function parseEntitlements(value: unknown): PlanEntitlement[] | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (Array.isArray(value)) return value as PlanEntitlement[]
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed)
      return Array.isArray(parsed) ? parsed : [parsed]
    }
    const entries = trimmed.split(",").map(item => item.trim()).filter(Boolean)
    return entries.map(entry => {
      const [feature, kind = "boolean", limit] = entry.split(":")
      if (kind === "limit") {
        return {feature: feature.trim(), kind: "limit", limit: Number(limit)}
      }
      return {feature: feature.trim(), kind: kind === "boolean" ? "boolean" : (kind.trim() as PlanEntitlement["kind"]), limit: limit !== undefined ? Number(limit) : null}
    })
  }
  return undefined
}

function cliContext(options: Record<string, any>): PaymentsOperationContext {
  return {
    actorId: options.actorId ? String(options.actorId) : "cli",
    tenantId: options.tenantId ? String(options.tenantId) : null,
    correlationId: options.correlationId ? String(options.correlationId) : null,
  }
}

export class PaymentsCliService {
  private kernels = new Map<string, PaymentsKernel>()

  constructor(private readonly workdir: string = process.cwd()) {}

  /** Inject a configured kernel (useful for tests and embedded usage). */
  useKernel(kernel: PaymentsKernel): this {
    this.kernels.set(this.workdir, kernel)
    PaymentsRuntime.use(kernel)
    return this
  }

  private resetKernel(): void {
    this.kernels.delete(this.workdir)
  }

  private async kernel(options: {fresh?: boolean} = {}): Promise<PaymentsKernel> {
    if (!options.fresh) {
      const cached = this.kernels.get(this.workdir)
      if (cached) return cached
    }
    const config = await loadResolvedConfig(this.workdir)
    const kernel = createPaymentsKernel(config, {
      adapter: new MemoryPaymentsAdapter(),
      validateSecrets: false,
    })
    if (!options.fresh) this.kernels.set(this.workdir, kernel)
    PaymentsRuntime.use(kernel)
    return kernel
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      if (!projectExists(this.workdir)) {
        return result(EXIT.failure, {error: true, code: "NOT_A_PROJECT"}, "package.json introuvable dans le répertoire courant.")
      }
      const existing = configPath(this.workdir)
      if (existing && !boolean(options.force) && !boolean(options.yes) && !boolean(options.dryRun)) {
        return result(EXIT.failure, {
          error: true,
          code: PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
          file: path.relative(this.workdir, existing),
        }, "Une configuration existe déjà. Relancez avec --yes ou --force pour la remplacer.")
      }
      const current = await loadModuleConfig(this.workdir)
      const capabilities = resolveCapabilities(
        options.capabilities ? list(options.capabilities)
          : current?.capabilities ? current.capabilities
            : DEFAULT_PAYMENTS_CONFIG.capabilities,
      )
      const providerName = String(options.provider ?? current?.provider?.name ?? "fake")
      if (!(SUPPORTED_PROVIDERS as readonly string[]).includes(providerName)) {
        throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_INVALID, {provider: providerName, supported: SUPPORTED_PROVIDERS})
      }
      const orm = options.orm ?? current?.persistence?.orm
      const dialect = options.dialect ?? current?.persistence?.dialect ?? "postgres"
      const currencies = options.currencies
        ? list(options.currencies).map(currency => currency.toUpperCase())
        : current?.currencies
      const defaultCurrency = options.defaultCurrency
        ? String(options.defaultCurrency).toUpperCase()
        : options.currencies ? currencies?.[0] : current?.defaultCurrency
      const multiTenant = options.multiTenant !== undefined
        ? boolean(options.multiTenant)
        : current?.multiTenant ?? false
      const base: PaymentsModuleConfigInput = {...(current ?? {})}
      delete base.hooks
      delete base.now
      const config: PaymentsModuleConfigInput = {
        ...base,
        capabilities,
        multiTenant,
        ...(currencies ? {currencies} : {}),
        ...(defaultCurrency ? {defaultCurrency} : {}),
        provider: {...(current?.provider ?? {}), name: providerName as any},
        persistence: {
          ...(current?.persistence ?? {}),
          ...(orm ? {orm: orm as any} : {}),
          dialect: dialect as any,
          directory: options.directory ?? current?.persistence?.directory ?? "source/database",
          tablePrefix: "payments_",
          strategy: "row",
          manifest: PERSISTENCE_MANIFEST,
        },
      }
      const resolved = resolvePaymentsConfig(config)
      const dryRun = boolean(options.dryRun)
      const outputs: string[] = [PAYMENTS_CONFIG_FILE]
      if (!dryRun) {
        writeModuleConfig(this.workdir, config, true)
        const cliManifest = path.join(this.workdir, "main.console.ts")
        if (!fs.existsSync(cliManifest)) {
          fs.writeFileSync(cliManifest, [
            "import {defineCli} from \"raiton/core\"",
            "",
            "export default defineCli({",
            "  packages: [\"@raiton/payments\"],",
            "})",
            "",
          ].join("\n"), "utf-8")
          outputs.push("main.console.ts")
        } else if (!fs.readFileSync(cliManifest, "utf-8").includes("@raiton/payments")) {
          outputs.push("main.console.ts (à compléter: packages: [\"@raiton/payments\"])")
        }
      } else {
        outputs.push("main.console.ts")
      }
      if (boolean(options.withPersistence)) {
        const plan = planPersistence({
          orm: (orm ?? "generic") as any,
          dialect: dialect as any,
          directory: resolved.persistence.directory,
          tablePrefix: resolved.persistence.tablePrefix,
          capabilities: resolved.capabilities,
        })
        const written = writePersistence(plan, this.workdir, {
          dryRun,
          force: boolean(options.force) || boolean(options.yes),
        })
        if (written.conflicts.length) {
          return result(EXIT.failure, {
            error: true,
            code: PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
            conflicts: written.conflicts,
          }, "Conflits de génération détectés.")
        }
        outputs.push(...written.applied, PERSISTENCE_MANIFEST)
      }
      this.resetKernel()
      return result(EXIT.success, {
        config: PAYMENTS_CONFIG_FILE,
        capabilities: resolved.capabilities,
        provider: resolved.provider.name,
        orm: orm ?? null,
        dialect,
        files: outputs,
        dryRun,
      }, dryRun
        ? `Configuration prête (${resolved.capabilities.join(", ")}), aucune écriture.`
        : `Initialisation terminée. Capacités actives: ${resolved.capabilities.join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async plan(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const key = String(options.key ?? options.plan ?? "").trim().toLowerCase()
      if (!key) {
        return result(EXIT.usage, {error: true, code: "PLAN_KEY_REQUIRED"}, "Indiquez --key <clé> (ou --plan <clé>).")
      }
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      const entitlements = parseEntitlements(options.entitlements)
      const existing = await kernel.plans.listPlans(ctx, {key})
      const parsedStatus = options.status ? String(options.status) as any : undefined
      let plan
      if (existing.length > 0 && !boolean(options.create)) {
        plan = await kernel.plans.updatePlan(existing[0].id, {
          ...(options.name ? {name: String(options.name)} : {}),
          ...(options.description !== undefined ? {description: String(options.description)} : {}),
          ...(parsedStatus ? {status: parsedStatus} : {}),
          ...(entitlements ? {entitlements} : {}),
          ...(options.version ? {version: Number(options.version)} : {}),
        }, ctx)
      } else {
        plan = await kernel.plans.createPlan({
          key,
          name: String(options.name ?? key),
          ...(options.description !== undefined ? {description: String(options.description)} : {}),
          ...(options.status ? {status: String(options.status) as any} : {}),
          ...(options.version ? {version: Number(options.version)} : {}),
          entitlements: entitlements ?? [],
        }, ctx)
      }
      let price
      if (options.price !== undefined || options.amount !== undefined) {
        price = await kernel.plans.createPrice({
          planKey: key,
          currency: options.currency ? String(options.currency) : undefined,
          amount: Number(options.price ?? options.amount),
          interval: String(options.interval ?? "month"),
          ...(options.trialDays !== undefined ? {trialDays: Number(options.trialDays)} : {}),
        }, ctx)
      }
      return result(EXIT.success, {plan, ...(price ? {price} : {})}, `Plan ${plan.key} v${plan.version} enregistré (statut: ${plan.status}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async sync(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      const adapter = kernel.adapter
      const seeded: Record<string, number> = {plans: 0, prices: 0, customers: 0, subscriptions: 0, invoices: 0}
      const customerByEmail = new Map<string, string>()
      const existingCustomers = await adapter.customers.findMany({})
      for (const customer of existingCustomers) customerByEmail.set(customer.email, customer.id)
      if (options.file) {
        const payload = parseJsonInput(this.workdir, options.file)
        if (!payload || typeof payload !== "object") {
          return result(EXIT.usage, {error: true, code: PAYMENTS_ERRORS.VALIDATION_FAILED.code}, "Fichier de synchronisation invalide.")
        }
        if (Array.isArray(payload.plans)) {
          for (const entry of payload.plans) {
            const existingPlans = await kernel.plans.listPlans(ctx, {key: entry.key})
            const plan = existingPlans.length
              ? existingPlans[0]
              : await kernel.plans.createPlan({
                  key: entry.key,
                  name: entry.name ?? entry.key,
                  ...(entry.description ? {description: entry.description} : {}),
                  ...(entry.status ? {status: entry.status} : {}),
                  entitlements: entry.entitlements ?? [],
                }, ctx)
            if (!existingPlans.length) seeded.plans += 1
            if (Array.isArray(entry.prices)) {
              const existingPrices = await kernel.plans.listPrices(ctx, {planKey: plan.key})
              for (const price of entry.prices) {
                const exists = existingPrices.some(candidate =>
                  candidate.currency === String(price.currency ?? "EUR").toUpperCase()
                  && candidate.amount === Number(price.amount)
                  && candidate.interval === String(price.interval ?? "month"))
                if (!exists) {
                  await kernel.plans.createPrice({
                    planKey: plan.key,
                    currency: price.currency,
                    amount: Number(price.amount),
                    interval: price.interval ?? "month",
                    ...(price.trialDays !== undefined ? {trialDays: Number(price.trialDays)} : {}),
                  }, ctx)
                  seeded.prices += 1
                }
              }
            }
          }
        }
        if (Array.isArray(payload.customers)) {
          for (const entry of payload.customers) {
            if (entry.email && customerByEmail.has(entry.email)) continue
            const created = await adapter.customers.create({
              tenantId: kernel.config.multiTenant ? (ctx.tenantId ?? null) : null,
              email: String(entry.email),
              name: String(entry.name ?? entry.email),
              organizationId: entry.organizationId ?? null,
              userId: entry.userId ?? null,
              currency: String(entry.currency ?? kernel.config.defaultCurrency).toUpperCase(),
              jurisdiction: entry.jurisdiction ? String(entry.jurisdiction).toUpperCase() : null,
              taxId: entry.taxId ?? null,
            })
            customerByEmail.set(created.email, created.id)
            seeded.customers += 1
          }
        }
        if (Array.isArray(payload.subscriptions)) {
          for (const entry of payload.subscriptions) {
            const customerId = entry.customerId ?? (entry.customerEmail ? customerByEmail.get(entry.customerEmail) : undefined)
            if (entry.idempotencyKey) {
              const existing = await adapter.idempotency.findOne({
                tenantId: (kernel.config.multiTenant ? ctx.tenantId ?? null : null) as any,
                key: String(entry.idempotencyKey),
                operation: "subscription.create",
              })
              if (existing) continue
            }
            await kernel.subscriptions.create({
              ...(customerId ? {customerId} : {}),
              ...(!customerId && entry.email ? {customer: {email: String(entry.email)}} : {}),
              planKey: entry.planKey,
              ...(entry.priceId ? {priceId: entry.priceId} : {}),
              ...(entry.trialDays !== undefined ? {trialDays: Number(entry.trialDays)} : {}),
              ...(entry.idempotencyKey ? {idempotencyKey: String(entry.idempotencyKey)} : {}),
            }, ctx)
            seeded.subscriptions += 1
          }
        }
        if (Array.isArray(payload.invoices)) {
          for (const entry of payload.invoices) {
            const customerId = entry.customerId ?? (entry.customerEmail ? customerByEmail.get(entry.customerEmail) : undefined)
            if (!customerId) {
              throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {email: entry.customerEmail ?? null})
            }
            const idempotencyKey = entry.idempotencyKey ? String(entry.idempotencyKey) : undefined
            if (idempotencyKey) {
              const existing = await adapter.idempotency.findOne({
                tenantId: (kernel.config.multiTenant ? ctx.tenantId ?? null : null) as any,
                key: idempotencyKey,
                operation: "invoice.create",
              })
              if (existing) continue
            }
            await kernel.invoices.create({
              customerId,
              lineItems: entry.lineItems ?? [{description: "Synchronisation", quantity: 1, unitAmount: Number(entry.amount ?? 0)}],
              ...(entry.currency ? {currency: String(entry.currency)} : {}),
              ...(entry.jurisdiction ? {jurisdiction: String(entry.jurisdiction)} : {}),
              ...(idempotencyKey ? {idempotencyKey} : {}),
            }, ctx)
            seeded.invoices += 1
          }
        }
      }
      const capabilities = kernel.config.capabilities
      let drift = {checkedSubscriptions: 0, checkedInvoices: 0, exceptions: [] as unknown[]}
      if (capabilities.includes("subscriptions") || capabilities.includes("invoices")) {
        drift = await kernel.reconciliation.detectDrift(ctx)
      }
      const counts = {
        customers: await adapter.customers.count({}),
        subscriptions: await adapter.subscriptions.count({}),
        invoices: await adapter.invoices.count({}),
        entitlements: await adapter.entitlements.count({}),
      }
      return result(EXIT.success, {
        provider: kernel.provider.name,
        seeded,
        counts,
        drift: {
          checkedSubscriptions: drift.checkedSubscriptions,
          checkedInvoices: drift.checkedInvoices,
          exceptions: drift.exceptions.length,
        },
        exceptions: drift.exceptions,
      }, `Synchronisation terminée (${kernel.provider.name}): ${counts.subscriptions} abonnement(s), ${counts.invoices} facture(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async doctor(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      if (options.orm) config.persistence.orm = options.orm
      const kernel = await this.kernel({fresh: true})
      const health = await paymentsHealth(kernel, {workdir: this.workdir})
      const code = health.status === "healthy" ? EXIT.success : EXIT.failure
      return result(code, health, `Diagnostic @raiton/payments: ${health.status}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async capabilities(_options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      const data = CAPABILITY_DEFINITIONS.map(definition => ({
        id: definition.id,
        code: definition.code,
        label: definition.label,
        summary: definition.summary,
        requires: definition.requires,
        aliases: definition.aliases,
        implemented: IMPLEMENTED_CAPABILITIES.includes(definition.id),
        enabled: config.capabilities.includes(definition.id),
        routes: definition.routes,
        commands: definition.commands,
        mcpTools: definition.mcpTools,
        events: definition.events,
      }))
      return result(EXIT.success, data)
    } catch (error) {
      return errorResult(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      const orm = (options.orm ?? config.persistence.orm ?? "generic") as any
      const dialect = (options.dialect ?? config.persistence.dialect ?? "postgres") as any
      checkAgainstManifest(this.workdir, orm)
      const entities = options.entities ? list(options.entities) : options.entity ? list(options.entity) : undefined
      const plan = planPersistence({
        orm,
        dialect,
        directory: config.persistence.directory,
        tablePrefix: options.prefix ? String(options.prefix) : config.persistence.tablePrefix,
        capabilities: config.capabilities,
        entities,
      })
      const written = writePersistence(plan, this.workdir, {
        dryRun: boolean(options.dryRun),
        force: boolean(options.force),
        mode: options.patch ? "patch" : "create",
      })
      if (written.conflicts.length) {
        return result(EXIT.failure, {
          error: true,
          code: PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
          conflicts: written.conflicts,
          applied: written.applied,
          dryRun: boolean(options.dryRun),
        }, "Conflits de génération détectés (utilisez --force pour remplacer).")
      }
      const dryRun = boolean(options.dryRun)
      return result(EXIT.success, {
        orm,
        dialect,
        directory: plan.directory,
        entities: plan.entities.map(entity => entity.name),
        files: written.applied,
        manifest: written.manifest,
        dryRun,
        ...(dryRun ? {sql: plan.sql} : {}),
      }, dryRun
        ? `${written.applied.length} fichier(s) seraient générés (aucune écriture).`
        : `${written.applied.length} fichier(s) généré(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async checkout(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const planKey = options.planKey ?? options.plan
      if (!planKey && !options.priceId) {
        return result(EXIT.usage, {error: true, code: "PLAN_KEY_REQUIRED"}, "Indiquez --plan <clé> ou --price-id <id>.")
      }
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      const idempotencyKey = options.idempotencyKey ? String(options.idempotencyKey) : crypto.randomUUID()
      const customerId = options.customerId ? String(options.customerId) : undefined
      const session = await kernel.checkout.createSession({
        idempotencyKey,
        ...(planKey ? {planKey: String(planKey)} : {}),
        ...(options.priceId ? {priceId: String(options.priceId)} : {}),
        ...(customerId ? {customerId} : {}),
        ...(!customerId && options.email ? {customer: {email: String(options.email)}} : {}),
      }, ctx)
      return result(EXIT.success, {session, checkoutUrl: session.redirectUrl}, `Session de checkout ${session.id} créée (${session.status}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async subscribe(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const planKey = options.planKey ?? options.plan
      if (!planKey && !options.priceId) {
        return result(EXIT.usage, {error: true, code: "PLAN_KEY_REQUIRED"}, "Indiquez --plan <clé> ou --price-id <id>.")
      }
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      const customerId = options.customerId ? String(options.customerId) : undefined
      const subscription = await kernel.subscriptions.create({
        ...(planKey ? {planKey: String(planKey)} : {}),
        ...(options.priceId ? {priceId: String(options.priceId)} : {}),
        ...(customerId ? {customerId} : {}),
        ...(!customerId && options.email ? {customer: {email: String(options.email)}} : {}),
        ...(options.trialDays !== undefined ? {trialDays: Number(options.trialDays)} : {}),
        ...(options.idempotencyKey ? {idempotencyKey: String(options.idempotencyKey)} : {}),
      }, ctx)
      return result(EXIT.success, {subscription}, `Abonnement ${subscription.id} créé (statut: ${subscription.status}).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async invoice(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      if (options.pay) {
        const invoiceId = options.pay === true ? (options.invoice ?? options.invoiceId ?? options.id) : options.pay
        if (!invoiceId) {
          return result(EXIT.usage, {error: true, code: "INVOICE_ID_REQUIRED"}, "Indiquez --invoice <id> avec --pay.")
        }
        const settled = await kernel.invoices.payInvoice(String(invoiceId), ctx)
        return result(EXIT.success, settled, `Facture ${settled.invoice.number} payée.`)
      }
      const subscriptionId = options.subscription ?? options.subscriptionId
      if (subscriptionId) {
        const subscription = await kernel.subscriptions.get(String(subscriptionId), ctx)
        const invoice = await kernel.invoices.generateForSubscription(subscription, ctx)
        return result(EXIT.success, {invoice}, `Facture ${invoice.number} générée.`)
      }
      const invoiceId = options.invoice ?? options.invoiceId ?? options.id
      if (invoiceId) {
        const invoice = await kernel.invoices.get(String(invoiceId), ctx)
        return result(EXIT.success, {invoice}, `Facture ${invoice.number}: ${invoice.status}.`)
      }
      if (options.customerId && options.amount !== undefined) {
        const invoice = await kernel.invoices.create({
          customerId: String(options.customerId),
          currency: options.currency ? String(options.currency) : undefined,
          lineItems: [{
            description: String(options.description ?? "Prestation"),
            quantity: 1,
            unitAmount: Number(options.amount),
          }],
          ...(options.jurisdiction ? {jurisdiction: String(options.jurisdiction)} : {}),
          ...(options.idempotencyKey ? {idempotencyKey: String(options.idempotencyKey)} : {}),
        }, ctx)
        return result(EXIT.success, {invoice}, `Facture ${invoice.number} créée (${invoice.total} ${invoice.currency}).`)
      }
      const invoices = await kernel.invoices.list(ctx, {
        ...(options.customerId ? {customerId: String(options.customerId)} : {}),
        ...(options.status ? {status: String(options.status) as any} : {}),
      })
      return result(EXIT.success, {invoices}, `${invoices.length} facture(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async dunning(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = cliContext(options)
      if (boolean(options.process)) {
        const processed = await kernel.dunning.processDue(ctx)
        const health = await paymentsHealth(kernel, {workdir: this.workdir})
        return result(EXIT.success, {
          processed,
          health: health.status,
          ...(health.status === "healthy" ? {} : {
            remediation: health.checks.filter(check => check.status !== "pass").map(check => check.remediation ?? check.message),
          }),
        }, `${processed.length} tentative(s) traitée(s).`)
      }
      const attempts = await kernel.dunning.list(ctx, {
        ...(options.subscriptionId ? {subscriptionId: String(options.subscriptionId)} : {}),
        ...(options.status ? {status: String(options.status) as any} : {}),
      })
      return result(EXIT.success, {attempts}, `${attempts.length} tentative(s) de relance.`)
    } catch (error) {
      return errorResult(error)
    }
  }
}
