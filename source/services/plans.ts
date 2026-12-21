import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import type {
  BillingInterval,
  PaymentsAdapter,
  PaymentsOperationContext,
  Plan,
  PlanEntitlement,
  Price,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import type {PaymentsErrorDefinition} from "../errors.ts"

export interface PlanInput {
  key: string
  name: string
  description?: string | null
  version?: number
  status?: Plan["status"]
  entitlements?: PlanEntitlementInput[]
  metadata?: Record<string, unknown>
}

export interface PlanEntitlementInput {
  feature: string
  kind?: PlanEntitlement["kind"]
  limit?: number | null
}

export interface PlanUpdateInput {
  name?: string
  description?: string | null
  version?: number
  status?: Plan["status"]
  entitlements?: PlanEntitlementInput[]
  metadata?: Record<string, unknown>
}

export interface PriceInput {
  planId?: string
  planKey?: string
  planVersion?: number
  currency?: string
  amount: number
  interval: BillingInterval | string
  trialDays?: number
  proration?: "prorata" | "none"
  billingMode?: "advance" | "arrears"
  providerPriceId?: string | null
}

export interface PriceSelection {
  plan: Plan
  price: Price
}

export function normalizePlanEntitlements(input: PlanEntitlementInput[] | undefined): PlanEntitlement[] {
  const list = input ?? []
  if (!Array.isArray(list)) {
    throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "entitlements"})
  }
  const seen = new Set<string>()
  return list.map(entry => {
    const feature = typeof entry?.feature === "string" ? entry.feature.trim() : ""
    if (!feature) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {
        field: "entitlements.feature",
        hint: "Chaque entitlement doit déclarer une feature non vide.",
      })
    }
    if (seen.has(feature)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {
        field: "entitlements",
        feature,
        hint: "Une feature ne peut être déclarée qu'une seule fois par plan.",
      })
    }
    seen.add(feature)
    const kind = entry.kind ?? "boolean"
    if (kind !== "boolean" && kind !== "limit") {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "entitlements.kind", feature, value: kind})
    }
    if (kind === "limit") {
      const limit = Number(entry.limit)
      if (!Number.isInteger(limit) || limit <= 0) {
        throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {
          field: "entitlements.limit",
          feature,
          hint: "Une limite doit être un entier strictement positif.",
        })
      }
      return {feature, kind, limit}
    }
    return {feature, kind, limit: null}
  })
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

export async function findPlanForTenant(
  adapter: PaymentsAdapter,
  tenant: string | null,
  reference: {planId?: string; planKey?: string; version?: number},
): Promise<Plan | null> {
  if (reference.planId) {
    const plan = await adapter.plans.findById(reference.planId)
    if (!plan || !sameTenant(plan.tenantId, tenant)) return null
    return plan
  }
  if (!reference.planKey) return null
  const plans = (await adapter.plans.findMany({tenantId: tenant as any, key: reference.planKey}))
    .filter(plan => sameTenant(plan.tenantId, tenant))
  if (!plans.length) return null
  if (reference.version !== undefined) {
    return plans.find(plan => plan.version === reference.version) ?? null
  }
  const active = plans.filter(plan => plan.status === "active").sort((a, b) => b.version - a.version)
  if (active.length) return active[0]
  return plans.sort((a, b) => b.version - a.version)[0]
}

export async function resolvePlanOrThrow(
  adapter: PaymentsAdapter,
  tenant: string | null,
  reference: {planId?: string; planKey?: string; version?: number},
): Promise<Plan> {
  const plan = await findPlanForTenant(adapter, tenant, reference)
  if (!plan) {
    throw new PaymentsError(PAYMENTS_ERRORS.PLAN_NOT_FOUND, {
      ...(reference.planId ? {planId: reference.planId} : {}),
      ...(reference.planKey ? {planKey: reference.planKey} : {}),
      ...(reference.version !== undefined ? {version: reference.version} : {}),
    })
  }
  return plan
}

export async function resolvePriceForPlan(
  adapter: PaymentsAdapter,
  tenant: string | null,
  plan: Plan,
  filter: {priceId?: string; currency?: string; interval?: string} = {},
): Promise<Price> {
  if (filter.priceId) {
    const price = await adapter.prices.findById(filter.priceId)
    if (!price || !sameTenant(price.tenantId, tenant) || price.planId !== plan.id) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: filter.priceId})
    }
    return price
  }
  const prices = (await adapter.prices.findMany({tenantId: tenant as any, planId: plan.id}))
    .filter(price => sameTenant(price.tenantId, tenant)
      && price.status === "active"
      && (!filter.currency || price.currency === filter.currency.toUpperCase())
      && (!filter.interval || price.interval === filter.interval))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  if (!prices.length) {
    throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {
      planKey: plan.key,
      ...(filter.currency ? {currency: filter.currency.toUpperCase()} : {}),
      ...(filter.interval ? {interval: filter.interval} : {}),
    })
  }
  return prices[0]
}

export async function selectPriceAndPlan(
  adapter: PaymentsAdapter,
  tenant: string | null,
  input: {planId?: string; planKey?: string; planVersion?: number; priceId?: string; currency?: string; interval?: string},
): Promise<PriceSelection> {
  if (input.priceId) {
    const price = await adapter.prices.findById(input.priceId)
    if (!price || !sameTenant(price.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: input.priceId})
    }
    const plan = await adapter.plans.findById(price.planId)
    if (!plan || !sameTenant(plan.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: input.priceId})
    }
    return {plan, price}
  }
  if (!input.planId && !input.planKey) {
    throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {
      field: "planKey",
      hint: "Indiquez planKey, planId ou priceId.",
    })
  }
  const plan = await resolvePlanOrThrow(adapter, tenant, {
    ...(input.planId ? {planId: input.planId} : {}),
    ...(input.planKey ? {planKey: input.planKey} : {}),
    ...(input.planVersion !== undefined ? {version: input.planVersion} : {}),
  })
  const price = await resolvePriceForPlan(adapter, tenant, plan, {
    ...(input.currency ? {currency: input.currency} : {}),
    ...(input.interval ? {interval: input.interval} : {}),
  })
  return {plan, price}
}

/** Versioned, immutable plans and prices. */
export class PlansService {
  constructor(private readonly kernel: PaymentsKernel) {}

  async createPlan(input: PlanInput, ctx: PaymentsOperationContext = {}): Promise<Plan> {
    this.kernel.assertCapability("plans")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const key = typeof input.key === "string" ? input.key.trim().toLowerCase() : ""
    if (!key) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "key", hint: "Une clé de plan est requise."})
    }
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : key
    const status = input.status ?? "active"
    if (!["draft", "active", "archived"].includes(status)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "status", value: status})
    }
    const entitlements = normalizePlanEntitlements(input.entitlements)
    const siblings = (await adapter.plans.findMany({tenantId: tenant as any, key})).filter(plan => sameTenant(plan.tenantId, tenant))
    const nextVersion = siblings.reduce((max, plan) => Math.max(max, plan.version), 0) + 1
    const version = input.version === undefined ? nextVersion : Number(input.version)
    if (!Number.isInteger(version) || version < 1) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "version", hint: "La version doit être un entier positif."})
    }
    if (siblings.some(plan => plan.version === version)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_CONFLICT, {key, version})
    }
    const plan = await this.kernel.adapter.transaction(async adapter => {
      const created = await adapter.plans.create({
        tenantId: tenant,
        key,
        name,
        description: input.description ?? null,
        version,
        status,
        entitlements,
        ...(input.metadata ? {metadata: input.metadata} : {}),
      })
      await this.kernel.recordAudit("plan", created.id, "plan.created", "created", ctx, {key, version, status})
      await this.kernel.publish(eventsModule.PlanCreated, {
        planId: created.id, key: created.key, version: created.version, status: created.status,
      }, ctx)
      return created
    })
    return plan
  }

  async getPlan(
    idOrKey: string,
    options: {version?: number; byId?: boolean} = {},
    ctx: PaymentsOperationContext = {},
  ): Promise<Plan> {
    this.kernel.assertCapability("plans")
    const tenant = this.kernel.tenantOf(ctx)
    const plan = await findPlanForTenant(this.kernel.adapter, tenant, {
      ...(options.byId ? {planId: idOrKey} : {planKey: idOrKey}),
      ...(options.version !== undefined ? {version: options.version} : {}),
    })
    if (!plan) {
      // Allow lookup by id when the caller passed an id without byId.
      const byId = await this.kernel.adapter.plans.findById(idOrKey)
      if (byId && sameTenant(byId.tenantId, tenant)) return byId
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_NOT_FOUND, {plan: idOrKey})
    }
    return plan
  }

  async updatePlan(id: string, patch: PlanUpdateInput, ctx: PaymentsOperationContext = {}): Promise<Plan> {
    this.kernel.assertCapability("plans")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const existing = await adapter.plans.findById(id)
    if (!existing || !sameTenant(existing.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_NOT_FOUND, {planId: id})
    }
    if (patch.status !== undefined && !["draft", "active", "archived"].includes(patch.status)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "status", value: patch.status})
    }
    const hasContentChange = patch.name !== undefined || patch.description !== undefined
      || patch.entitlements !== undefined || patch.metadata !== undefined || patch.version !== undefined
    if (!hasContentChange) {
      if (patch.status === undefined) return existing
      const updated = await adapter.transaction(async adapter => {
        const next = await adapter.plans.update(existing.id, {status: patch.status})
        await this.kernel.recordAudit("plan", existing.id, "plan.status_changed", patch.status!, ctx, {key: existing.key})
        await this.kernel.publish(eventsModule.PlanUpdated, {
          planId: existing.id, key: existing.key, version: existing.version, status: patch.status!,
        }, ctx)
        return next!
      })
      return updated
    }
    const siblings = (await adapter.plans.findMany({tenantId: tenant as any, key: existing.key}))
      .filter(plan => sameTenant(plan.tenantId, tenant))
    const maxVersion = siblings.reduce((max, plan) => Math.max(max, plan.version), 0)
    const version = patch.version === undefined ? maxVersion + 1 : Number(patch.version)
    if (!Number.isInteger(version) || version < 1) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "version", hint: "La version doit être un entier positif."})
    }
    if (siblings.some(plan => plan.version === version)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_CONFLICT, {key: existing.key, version})
    }
    const entitlements = patch.entitlements !== undefined
      ? normalizePlanEntitlements(patch.entitlements)
      : existing.entitlements
    return adapter.transaction(async adapter => {
      const created = await adapter.plans.create({
        tenantId: existing.tenantId ?? tenant,
        key: existing.key,
        name: patch.name?.trim() || existing.name,
        description: patch.description !== undefined ? patch.description : existing.description ?? null,
        version,
        status: patch.status ?? existing.status,
        entitlements,
        ...(patch.metadata !== undefined ? {metadata: patch.metadata} : existing.metadata ? {metadata: existing.metadata} : {}),
      })
      await this.kernel.recordAudit("plan", created.id, "plan.updated", "versioned", ctx, {
        key: created.key, version, previousVersion: existing.version,
      })
      await this.kernel.publish(eventsModule.PlanUpdated, {
        planId: created.id, key: created.key, version: created.version, status: created.status,
      }, ctx)
      return created
    })
  }

  async listPlans(
    ctx: PaymentsOperationContext = {},
    filter: {key?: string; status?: Plan["status"]} = {},
  ): Promise<Plan[]> {
    this.kernel.assertCapability("plans")
    const tenant = this.kernel.tenantOf(ctx)
    const plans = (await this.kernel.adapter.plans.findMany({
      tenantId: tenant as any,
      ...(filter.key ? {key: filter.key} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(plan => sameTenant(plan.tenantId, tenant))
    return plans.sort((left, right) => left.key.localeCompare(right.key) || right.version - left.version)
  }

  async createPrice(input: PriceInput, ctx: PaymentsOperationContext = {}): Promise<Price> {
    this.kernel.assertCapability("plans")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const plan = await resolvePlanOrThrow(adapter, tenant, {
      ...(input.planId ? {planId: input.planId} : {}),
      ...(input.planKey ? {planKey: input.planKey} : {}),
      ...(input.planVersion !== undefined ? {version: input.planVersion} : {}),
    })
    if (plan.status === "archived") {
      throw new PaymentsError(PAYMENTS_ERRORS.PLAN_INVALID, {field: "plan", reason: "archived", planKey: plan.key})
    }
    const currency = String(input.currency ?? this.kernel.config.defaultCurrency).trim().toUpperCase()
    if (!this.kernel.config.currencies.includes(currency)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CURRENCY_UNSUPPORTED, {
        currency,
        supported: this.kernel.config.currencies,
      })
    }
    const interval = String(input.interval ?? "").trim().toLowerCase() as BillingInterval
    if (!this.kernel.config.intervals.includes(interval)) {
      throw new PaymentsError(PAYMENTS_ERRORS.INTERVAL_UNSUPPORTED, {
        interval: input.interval,
        supported: this.kernel.config.intervals,
      })
    }
    const amount = Number(input.amount)
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_INVALID, {
        field: "amount",
        hint: "Le montant est exprimé en unités mineures et doit être un entier strictement positif.",
      })
    }
    const trialDays = input.trialDays === undefined ? this.kernel.config.trials.defaultDays : Number(input.trialDays)
    if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > this.kernel.config.trials.maxDays) {
      throw new PaymentsError(PAYMENTS_ERRORS.TRIAL_INVALID, {
        trialDays,
        maxDays: this.kernel.config.trials.maxDays,
      })
    }
    const proration = input.proration ?? "prorata"
    if (proration !== "prorata" && proration !== "none") {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_INVALID, {field: "proration", value: proration})
    }
    const billingMode = input.billingMode ?? "advance"
    if (billingMode !== "advance" && billingMode !== "arrears") {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_INVALID, {field: "billingMode", value: billingMode})
    }
    return adapter.transaction(async adapter => {
      const price = await adapter.prices.create({
        tenantId: tenant,
        planId: plan.id,
        planKey: plan.key,
        currency,
        amount,
        interval,
        trialDays,
        proration,
        billingMode,
        status: "active",
        providerPriceId: input.providerPriceId ?? null,
      })
      await this.kernel.recordAudit("price", price.id, "price.created", "created", ctx, {
        planKey: plan.key, currency, amount, interval,
      })
      await this.kernel.publish(eventsModule.PriceCreated, {
        priceId: price.id, planKey: plan.key, currency, amount, interval,
      }, ctx)
      return price
    })
  }

  async getPrice(id: string, ctx: PaymentsOperationContext = {}): Promise<Price> {
    this.kernel.assertCapability("plans")
    const tenant = this.kernel.tenantOf(ctx)
    const price = await this.kernel.adapter.prices.findById(id)
    if (!price || !sameTenant(price.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.PRICE_NOT_FOUND, {priceId: id})
    }
    return price
  }

  async listPrices(
    ctx: PaymentsOperationContext = {},
    filter: {planId?: string; planKey?: string; currency?: string; interval?: string; status?: Price["status"]} = {},
  ): Promise<Price[]> {
    this.kernel.assertCapability("plans")
    const tenant = this.kernel.tenantOf(ctx)
    const prices = (await this.kernel.adapter.prices.findMany({
      tenantId: tenant as any,
      ...(filter.planId ? {planId: filter.planId} : {}),
      ...(filter.planKey ? {planKey: filter.planKey} : {}),
      ...(filter.currency ? {currency: filter.currency.toUpperCase()} : {}),
      ...(filter.interval ? {interval: filter.interval as BillingInterval} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(price => sameTenant(price.tenantId, tenant))
    return prices.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }
}
