import crypto from "node:crypto"
import {stableStringify} from "../providers/security.ts"
import {PAYMENTS_ERRORS, PaymentsError, type PaymentsErrorDefinition} from "../errors.ts"
import type {BillingInterval, BaseRecord, PaymentsOperationContext} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"

export function requestHash(value: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(value)).digest("hex")
}

export function addSeconds(iso: string, seconds: number): string {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString()
}

export function advanceInterval(iso: string, interval: BillingInterval, count = 1): string {
  const date = new Date(iso)
  switch (interval) {
    case "day": date.setUTCDate(date.getUTCDate() + count); break
    case "week": date.setUTCDate(date.getUTCDate() + 7 * count); break
    case "month": date.setUTCMonth(date.getUTCMonth() + count); break
    case "year": date.setUTCFullYear(date.getUTCFullYear() + count); break
  }
  return date.toISOString()
}

export function ensureIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_REQUIRED, {
      field: "idempotencyKey",
      hint: "Fournissez une clé d'idempotence non vide.",
    })
  }
  return value.trim()
}

export function requireString(value: unknown, field: string, code = PAYMENTS_ERRORS.VALIDATION_FAILED): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new PaymentsError(code, {field, hint: `Le champ ${field} est requis.`})
  }
  return value.trim()
}

export function requirePositiveInt(value: unknown, field: string, code: PaymentsErrorCodeLike): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number <= 0) {
    throw new PaymentsError(code, {field, hint: `Le champ ${field} doit être un entier strictement positif.`})
  }
  return number
}

export function requireNonNegativeInt(value: unknown, field: string, code: PaymentsErrorCodeLike): number {
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0) {
    throw new PaymentsError(code, {field, hint: `Le champ ${field} doit être un entier positif ou nul.`})
  }
  return number
}

export function normalizeUpper(value: unknown, field: string): string {
  const text = requireString(value, field)
  return text.toUpperCase()
}

export type PaymentsErrorCodeLike = PaymentsErrorDefinition | string

export async function enforceQuota(
  kernel: PaymentsKernel,
  tenant: string | null,
  dimension: "active_subscriptions" | "checkout_sessions",
  records: BaseRecord[],
  predicate: (record: BaseRecord) => boolean,
): Promise<void> {
  const quotas = kernel.config.quotas
  const perTenantLimit = dimension === "active_subscriptions"
    ? quotas.maxActiveSubscriptionsPerTenant
    : quotas.maxCheckoutSessionsPerTenant
  const globalLimit = dimension === "active_subscriptions"
    ? quotas.maxActiveSubscriptions
    : quotas.maxCheckoutSessions
  const scoped = tenant !== null && perTenantLimit !== null
  const limit = scoped ? perTenantLimit! : globalLimit
  const matching = records.filter(record => predicate(record) && (!scoped || record.tenantId === tenant))
  if (matching.length >= limit) {
    throw new PaymentsError(PAYMENTS_ERRORS.QUOTA_EXCEEDED, {
      dimension,
      limit,
      current: matching.length,
      scope: scoped ? "tenant" : "global",
      ...(scoped ? {tenantId: tenant} : {}),
      hint: "Attendez la libération d'une ressource ou augmentez le quota configuré.",
    })
  }
}

export function auditContext(ctx: PaymentsOperationContext): PaymentsOperationContext {
  return {
    actorId: ctx.actorId ?? null,
    tenantId: ctx.tenantId ?? null,
    correlationId: ctx.correlationId ?? ctx.requestId ?? null,
    requestId: ctx.requestId ?? null,
    organizationId: ctx.organizationId ?? null,
    userId: ctx.userId ?? null,
  }
}
