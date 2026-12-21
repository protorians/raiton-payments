import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  Entitlement,
  EntitlementKind,
  PaymentsOperationContext,
  Plan,
  Subscription,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {requirePositiveInt, requireString} from "./helpers.ts"

export interface EntitlementCheckInput {
  feature: string
  organizationId?: string | null
  userId?: string | null
  planKey?: string | null
  quantity?: number
}

export interface EntitlementCheckResult {
  allowed: boolean
  feature: string
  reason: string
  kind?: EntitlementKind
  limit?: number | null
  used?: number
  remaining?: number | null
  entitlementId?: string
  subscriptionId?: string | null
  subscriptionStatus?: string | null
  planKey?: string | null
  source?: string
  organizationId?: string | null
  userId?: string | null
}

export interface GrantEntitlementInput {
  feature: string
  kind?: EntitlementKind
  limit?: number | null
  customerId?: string | null
  subscriptionId?: string | null
  organizationId?: string | null
  userId?: string | null
  planKey?: string | null
  validUntil?: string | null
  reason?: string | null
}

export interface EntitlementFilter {
  feature?: string
  organizationId?: string
  userId?: string
  subscriptionId?: string
  customerId?: string
  planKey?: string
  status?: Entitlement["status"]
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

function grantedEventPayload(entitlement: Entitlement): Record<string, unknown> {
  return {
    entitlementId: entitlement.id,
    feature: entitlement.feature,
    kind: entitlement.kind,
    ...(typeof entitlement.limit === "number" && entitlement.kind === "limit" ? {limit: entitlement.limit} : {}),
    ...(entitlement.subscriptionId ? {subscriptionId: entitlement.subscriptionId} : {}),
    ...(entitlement.organizationId ? {organizationId: entitlement.organizationId} : {}),
    ...(entitlement.userId ? {userId: entitlement.userId} : {}),
  }
}

/**
 * Server-side entitlements: rights and limits per tenant, organization, user,
 * feature and plan. Denied checks never reveal foreign resources.
 */
export class EntitlementsService {
  constructor(private readonly kernel: PaymentsKernel) {}

  private async checkInternal(input: EntitlementCheckInput, ctx: PaymentsOperationContext): Promise<EntitlementCheckResult> {
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const feature = requireString(input.feature, "feature")
    const organizationId = input.organizationId ?? ctx.organizationId ?? null
    const userId = input.userId ?? ctx.userId ?? null
    const quantity = input.quantity === undefined ? 1 : Number(input.quantity)
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {field: "quantity"})
    }
    if (input.organizationId && ctx.organizationId && input.organizationId !== ctx.organizationId) {
      return {allowed: false, feature, reason: "organization_mismatch"}
    }
    const now = this.kernel.now()
    const all = (await adapter.entitlements.findMany({tenantId: tenant as any, feature}))
      .filter(entitlement => sameTenant(entitlement.tenantId, tenant))
    if (!all.length) return {allowed: false, feature, reason: "not_entitled"}
    const active = all.filter(entitlement => entitlement.status === "active")
    const candidates = active
      .filter(entitlement => {
        if (entitlement.validUntil && Date.parse(entitlement.validUntil) <= now) return false
        if (entitlement.organizationId != null && entitlement.organizationId !== organizationId) return false
        if (entitlement.userId != null && entitlement.userId !== userId) return false
        if (input.planKey && entitlement.planKey !== input.planKey) return false
        return true
      })
      .sort((left, right) => {
        const leftSpecific = (left.userId ? 2 : 0) + (left.organizationId ? 1 : 0)
        const rightSpecific = (right.userId ? 2 : 0) + (right.organizationId ? 1 : 0)
        if (leftSpecific !== rightSpecific) return rightSpecific - leftSpecific
        return left.createdAt.localeCompare(right.createdAt)
      })
    if (!candidates.length) {
      const expired = all.some(entitlement => entitlement.validUntil && Date.parse(entitlement.validUntil) <= now)
      return {allowed: false, feature, reason: expired ? "expired" : "not_entitled"}
    }
    const base = {
      feature,
      entitlementId: candidates[0].id,
      kind: candidates[0].kind,
      subscriptionId: candidates[0].subscriptionId ?? null,
      planKey: candidates[0].planKey ?? null,
      source: candidates[0].source,
      organizationId: candidates[0].organizationId ?? null,
      userId: candidates[0].userId ?? null,
    }
    for (const entitlement of candidates) {
      let subscription: Subscription | null = null
      if (entitlement.subscriptionId) {
        const found = await adapter.subscriptions.findById(entitlement.subscriptionId)
        if (found && sameTenant(found.tenantId, tenant)) subscription = found
      }
      if (subscription) {
        if (subscription.status === "past_due" && !this.kernel.config.entitlements.allowPastDue) {
          return {...base, allowed: false, reason: "subscription_past_due", subscriptionStatus: subscription.status}
        }
        if (subscription.status === "canceled" && !this.kernel.config.entitlements.allowCanceled) {
          return {...base, allowed: false, reason: "subscription_canceled", subscriptionStatus: subscription.status}
        }
        if (subscription.status === "unpaid") {
          return {...base, allowed: false, reason: "subscription_unpaid", subscriptionStatus: subscription.status}
        }
      }
      if (!entitlement.enabled) {
        return {...base, allowed: false, reason: "disabled", subscriptionStatus: subscription?.status ?? null}
      }
      if (entitlement.kind === "boolean") {
        return {
          ...base,
          entitlementId: entitlement.id,
          kind: "boolean",
          allowed: true,
          reason: "entitled",
          limit: null,
          remaining: null,
          subscriptionStatus: subscription?.status ?? null,
        }
      }
      const limit = entitlement.limit ?? 0
      const used = entitlement.used ?? 0
      const remaining = Math.max(0, limit - used)
      if (this.kernel.config.entitlements.enforceLimits && used + quantity > limit) {
        return {
          ...base,
          entitlementId: entitlement.id,
          kind: "limit",
          limit,
          used,
          remaining,
          allowed: false,
          reason: "limit_exceeded",
          subscriptionStatus: subscription?.status ?? null,
        }
      }
      return {
        ...base,
        entitlementId: entitlement.id,
        kind: "limit",
        limit,
        used,
        remaining,
        allowed: true,
        reason: "within_limit",
        subscriptionStatus: subscription?.status ?? null,
      }
    }
    return {allowed: false, feature, reason: "not_entitled"}
  }

  async check(input: EntitlementCheckInput, ctx: PaymentsOperationContext = {}): Promise<EntitlementCheckResult> {
    this.kernel.assertCapability("entitlements")
    return this.checkInternal(input, ctx)
  }

  async requireEntitlement(input: EntitlementCheckInput, ctx: PaymentsOperationContext = {}): Promise<EntitlementCheckResult> {
    this.kernel.assertCapability("entitlements")
    const result = await this.checkInternal(input, ctx)
    if (!result.allowed) {
      await this.kernel.recordAudit("entitlement", result.entitlementId ?? result.feature, "entitlement.checked", "denied", ctx, {
        feature: result.feature, reason: result.reason,
      })
      throw new PaymentsError(PAYMENTS_ERRORS.ENTITLEMENT_DENIED, {
        feature: result.feature,
        reason: result.reason,
        ...(result.limit !== undefined ? {limit: result.limit, used: result.used} : {}),
      })
    }
    return result
  }

  async consume(
    input: EntitlementCheckInput,
    ctx: PaymentsOperationContext = {},
  ): Promise<{entitlementId: string; feature: string; kind: EntitlementKind; allowed: true; used: number; limit: number | null; remaining: number | null}> {
    this.kernel.assertCapability("entitlements")
    const quantity = input.quantity === undefined ? 1 : requirePositiveInt(input.quantity, "quantity", PAYMENTS_ERRORS.VALIDATION_FAILED)
    const result = await this.checkInternal({...input, quantity}, ctx)
    if (!result.allowed) {
      if (result.reason === "limit_exceeded") {
        await this.kernel.recordAudit("entitlement", result.entitlementId ?? result.feature, "entitlement.consumed", "denied", ctx, {
          feature: result.feature, reason: result.reason, requested: quantity,
        })
        throw new PaymentsError(PAYMENTS_ERRORS.QUOTA_EXCEEDED, {
          dimension: `entitlement:${result.feature}`,
          limit: result.limit ?? 0,
          current: result.used ?? 0,
          requested: quantity,
          feature: result.feature,
        })
      }
      await this.kernel.recordAudit("entitlement", result.entitlementId ?? result.feature, "entitlement.consumed", "denied", ctx, {
        feature: result.feature, reason: result.reason,
      })
      throw new PaymentsError(PAYMENTS_ERRORS.ENTITLEMENT_DENIED, {
        feature: result.feature,
        reason: result.reason,
      })
    }
    const tenant = this.kernel.tenantOf(ctx)
    return this.kernel.adapter.transaction(async adapter => {
      const entitlement = await adapter.entitlements.findById(result.entitlementId!)
      if (!entitlement || !sameTenant(entitlement.tenantId, tenant)) {
        throw new PaymentsError(PAYMENTS_ERRORS.ENTITLEMENT_NOT_FOUND, {entitlementId: result.entitlementId})
      }
      if (entitlement.kind === "boolean") {
        await this.kernel.recordAudit("entitlement", entitlement.id, "entitlement.consumed", "allowed", ctx, {
          feature: entitlement.feature, kind: "boolean",
        })
        return {
          entitlementId: entitlement.id, feature: entitlement.feature, kind: "boolean" as const,
          allowed: true as const, used: 0, limit: null, remaining: null,
        }
      }
      const used = (entitlement.used ?? 0) + quantity
      const updated = (await adapter.entitlements.update(entitlement.id, {used}))!
      await this.kernel.publish(eventsModule.UsageRecorded, {
        entitlementId: updated.id,
        feature: updated.feature,
        used: updated.used,
        ...(typeof updated.limit === "number" ? {limit: updated.limit} : {}),
      }, ctx)
      await this.kernel.recordAudit("entitlement", updated.id, "entitlement.consumed", "allowed", ctx, {
        feature: updated.feature, used: updated.used, quantity,
      })
      return {
        entitlementId: updated.id,
        feature: updated.feature,
        kind: "limit" as const,
        allowed: true as const,
        used: updated.used,
        limit: updated.limit ?? 0,
        remaining: Math.max(0, (updated.limit ?? 0) - updated.used),
      }
    })
  }

  async grant(input: GrantEntitlementInput, ctx: PaymentsOperationContext = {}): Promise<Entitlement> {
    this.kernel.assertCapability("entitlements")
    assertNoCardData(input, "entitlement.grant")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const feature = requireString(input.feature, "feature")
    const kind = input.kind ?? "boolean"
    if (kind !== "boolean" && kind !== "limit") {
      throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {field: "kind", value: kind})
    }
    let limit: number | null = null
    if (kind === "limit") {
      limit = requirePositiveInt(input.limit, "limit", PAYMENTS_ERRORS.VALIDATION_FAILED)
    }
    if (input.customerId) {
      const customer = await adapter.customers.findById(input.customerId)
      if (!customer || !sameTenant(customer.tenantId, tenant)) {
        throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {customerId: input.customerId})
      }
    }
    if (input.subscriptionId) {
      const subscription = await adapter.subscriptions.findById(input.subscriptionId)
      if (!subscription || !sameTenant(subscription.tenantId, tenant)) {
        throw new PaymentsError(PAYMENTS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: input.subscriptionId})
      }
    }
    let validUntil: string | null = null
    if (input.validUntil !== undefined && input.validUntil !== null) {
      const parsed = Date.parse(input.validUntil)
      if (!Number.isFinite(parsed) || parsed <= this.kernel.now()) {
        throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {
          field: "validUntil", hint: "La date d'expiration doit être une date ISO future.",
        })
      }
      validUntil = new Date(parsed).toISOString()
    }
    return adapter.transaction(async adapter => {
      const entitlement = await adapter.entitlements.create({
        tenantId: tenant,
        subscriptionId: input.subscriptionId ?? null,
        customerId: input.customerId ?? null,
        organizationId: input.organizationId ?? ctx.organizationId ?? null,
        userId: input.userId ?? ctx.userId ?? null,
        planKey: input.planKey ?? null,
        feature,
        kind,
        enabled: true,
        limit,
        used: 0,
        status: "active",
        source: "grant",
        reason: input.reason ?? null,
        validUntil,
      })
      await this.kernel.recordAudit("entitlement", entitlement.id, "entitlement.granted", "granted", ctx, {
        feature, kind, ...(limit !== null ? {limit} : {}),
      })
      await this.kernel.publish(eventsModule.EntitlementGranted, grantedEventPayload(entitlement), ctx)
      return entitlement
    })
  }

  async revoke(id: string, ctx: PaymentsOperationContext = {}, reason = "revoked"): Promise<Entitlement> {
    this.kernel.assertCapability("entitlements")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const entitlement = await adapter.entitlements.findById(id)
    if (!entitlement || !sameTenant(entitlement.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.ENTITLEMENT_NOT_FOUND, {entitlementId: id})
    }
    return adapter.transaction(async adapter => {
      const updated = (await adapter.entitlements.update(id, {status: "revoked", enabled: false}))!
      await this.kernel.recordAudit("entitlement", id, "entitlement.revoked", reason, ctx, {feature: entitlement.feature})
      await this.kernel.publish(eventsModule.EntitlementRevoked, {
        entitlementId: updated.id, feature: updated.feature, reason,
      }, ctx)
      return updated
    })
  }

  async list(ctx: PaymentsOperationContext = {}, filter: EntitlementFilter = {}): Promise<Entitlement[]> {
    this.kernel.assertCapability("entitlements")
    const tenant = this.kernel.tenantOf(ctx)
    const entitlements = (await this.kernel.adapter.entitlements.findMany({
      tenantId: tenant as any,
      ...(filter.feature ? {feature: filter.feature} : {}),
      ...(filter.organizationId ? {organizationId: filter.organizationId} : {}),
      ...(filter.userId ? {userId: filter.userId} : {}),
      ...(filter.subscriptionId ? {subscriptionId: filter.subscriptionId} : {}),
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
      ...(filter.planKey ? {planKey: filter.planKey} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(entitlement => sameTenant(entitlement.tenantId, tenant))
    return entitlements.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  /** Internal: grant plan entitlements to a subscription (replaces prior plan grants). */
  async grantForSubscription(subscription: Subscription, plan: Plan, ctx: PaymentsOperationContext = {}): Promise<Entitlement[]> {
    this.kernel.assertCapability("entitlements")
    const adapter = this.kernel.adapter
    const tenant = subscription.tenantId ?? this.kernel.tenantOf(ctx)
    return adapter.transaction(async adapter => {
      const existing = (await adapter.entitlements.findMany({tenantId: tenant as any, subscriptionId: subscription.id}))
        .filter(entitlement => sameTenant(entitlement.tenantId, tenant) && entitlement.status === "active" && entitlement.source === "plan")
      for (const entitlement of existing) {
        const updated = (await adapter.entitlements.update(entitlement.id, {status: "revoked", enabled: false}))!
        await this.kernel.recordAudit("entitlement", updated.id, "entitlement.revoked", "replaced", ctx, {
          feature: updated.feature, subscriptionId: subscription.id,
        })
        await this.kernel.publish(eventsModule.EntitlementRevoked, {
          entitlementId: updated.id, feature: updated.feature, reason: "plan_changed",
        }, ctx)
      }
      const created: Entitlement[] = []
      for (const entry of plan.entitlements) {
        const entitlement = await adapter.entitlements.create({
          tenantId: tenant,
          subscriptionId: subscription.id,
          customerId: subscription.customerId,
          organizationId: subscription.organizationId ?? null,
          userId: null,
          planKey: plan.key,
          feature: entry.feature,
          kind: entry.kind,
          enabled: true,
          limit: entry.kind === "limit" ? entry.limit ?? 0 : null,
          used: 0,
          status: "active",
          source: "plan",
          validUntil: null,
        })
        await this.kernel.recordAudit("entitlement", entitlement.id, "entitlement.granted", "granted", ctx, {
          feature: entitlement.feature, subscriptionId: subscription.id, source: "plan",
        })
        await this.kernel.publish(eventsModule.EntitlementGranted, grantedEventPayload(entitlement), ctx)
        created.push(entitlement)
      }
      return created
    })
  }

  /** Internal: revoke every active entitlement of a subscription (cancel or full refund). */
  async revokeForSubscription(
    subscriptionId: string,
    ctx: PaymentsOperationContext = {},
    reason = "subscription_canceled",
  ): Promise<Entitlement[]> {
    this.kernel.assertCapability("entitlements")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    return adapter.transaction(async adapter => {
      const active = (await adapter.entitlements.findMany({tenantId: tenant as any, subscriptionId}))
        .filter(entitlement => sameTenant(entitlement.tenantId, tenant) && entitlement.status === "active")
      const revoked: Entitlement[] = []
      for (const entitlement of active) {
        const updated = (await adapter.entitlements.update(entitlement.id, {status: "revoked", enabled: false}))!
        await this.kernel.recordAudit("entitlement", updated.id, "entitlement.revoked", reason, ctx, {
          feature: updated.feature, subscriptionId,
        })
        await this.kernel.publish(eventsModule.EntitlementRevoked, {
          entitlementId: updated.id, feature: updated.feature, reason,
        }, ctx)
        revoked.push(updated)
      }
      return revoked
    })
  }
}
