import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import * as eventsModule from "../events.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {
  PaymentsOperationContext,
  TaxBreakdown,
  TaxExemption,
  TaxExemptionInput,
  TaxExemptionReason,
  TaxProvider,
  TaxRule,
} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {requireNonNegativeInt, requireString} from "./helpers.ts"

export interface TaxQuoteInput {
  amount: number
  currency?: string
  jurisdiction: string
  customerId?: string | null
  exemption?: TaxExemptionInput
}

export interface TaxQuoteResult {
  jurisdiction: string
  ruleName: string
  rate: number
  taxableAmount: number
  subtotal: number
  taxAmount: number
  total: number
  currency: string
  inclusive: boolean
  exempt: boolean
  exemptionReason?: TaxExemptionReason
  breakdown: TaxBreakdown[]
}

export interface TaxExemptionRecordInput {
  reason: TaxExemptionReason
  certificateId?: string
  validUntil?: string
  customerId?: string | null
  jurisdiction?: string | null
}

const EXEMPTION_REASONS: readonly TaxExemptionReason[] = ["reverse_charge", "exempt_organization", "export", "certificate"]

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

export function validateExemptionInput(input: TaxExemptionInput, nowMs: number): TaxExemptionInput {
  if (!input || typeof input !== "object") {
    throw new PaymentsError(PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID, {field: "exemption"})
  }
  const reason = input.reason
  if (!EXEMPTION_REASONS.includes(reason)) {
    throw new PaymentsError(PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID, {
      field: "exemption.reason",
      value: reason,
      allowed: EXEMPTION_REASONS,
    })
  }
  let certificateId: string | undefined
  if (reason === "certificate") {
    certificateId = typeof input.certificateId === "string" ? input.certificateId.trim() : ""
    if (!certificateId) {
      throw new PaymentsError(PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID, {
        field: "exemption.certificateId",
        hint: "Une exonération par certificat exige un identifiant de certificat.",
      })
    }
  } else if (input.certificateId !== undefined) {
    certificateId = String(input.certificateId).trim() || undefined
  }
  let validUntil: string | undefined
  if (input.validUntil !== undefined && input.validUntil !== null) {
    const parsed = Date.parse(input.validUntil)
    if (!Number.isFinite(parsed) || parsed <= nowMs) {
      throw new PaymentsError(PAYMENTS_ERRORS.TAX_EXEMPTION_INVALID, {
        field: "exemption.validUntil",
        hint: "La date de validité de l'exonération doit être une date ISO future.",
      })
    }
    validUntil = new Date(parsed).toISOString()
  }
  return {
    reason,
    ...(certificateId !== undefined ? {certificateId} : {}),
    ...(validUntil !== undefined ? {validUntil} : {}),
  }
}

/**
 * Taxes by jurisdiction: configured rules or an injected tax provider. Unknown
 * jurisdictions always fail explicitly; rates are never invented.
 */
export class TaxesService {
  private provider: TaxProvider | null

  constructor(private readonly kernel: PaymentsKernel) {
    this.provider = kernel.taxProvider ?? null
  }

  setProvider(provider: TaxProvider | null): this {
    this.provider = provider
    return this
  }

  listRules(): TaxRule[] {
    return this.kernel.config.taxes.rules.map(rule => ({...rule, jurisdiction: rule.jurisdiction.trim().toUpperCase()}))
  }

  async setExemption(
    input: TaxExemptionRecordInput,
    ctx: PaymentsOperationContext = {},
  ): Promise<TaxExemption> {
    this.kernel.assertCapability("taxes")
    const adapter = this.kernel.adapter
    const tenant = this.kernel.tenantOf(ctx)
    const validated = validateExemptionInput({
      reason: input.reason,
      ...(input.certificateId !== undefined ? {certificateId: input.certificateId} : {}),
      ...(input.validUntil !== undefined ? {validUntil: input.validUntil} : {}),
    }, this.kernel.now())
    if (input.customerId) {
      const customer = await adapter.customers.findById(input.customerId)
      if (!customer || !sameTenant(customer.tenantId, tenant)) {
        throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {customerId: input.customerId})
      }
    }
    const jurisdiction = input.jurisdiction ? requireString(input.jurisdiction, "jurisdiction").toUpperCase() : null
    return adapter.transaction(async adapter => {
      const exemption = await adapter.taxExemptions.create({
        tenantId: tenant,
        customerId: input.customerId ?? null,
        jurisdiction,
        reason: validated.reason,
        certificateId: validated.certificateId ?? null,
        validUntil: validated.validUntil ?? null,
        status: "active",
      })
      await this.kernel.recordAudit("tax-exemption", exemption.id, "tax.exemption.created", "created", ctx, {
        reason: exemption.reason,
        ...(jurisdiction ? {jurisdiction} : {}),
        ...(exemption.customerId ? {customerId: exemption.customerId} : {}),
      })
      return exemption
    })
  }

  async listExemptions(
    ctx: PaymentsOperationContext = {},
    filter: {customerId?: string; jurisdiction?: string; status?: TaxExemption["status"]} = {},
  ): Promise<TaxExemption[]> {
    this.kernel.assertCapability("taxes")
    const tenant = this.kernel.tenantOf(ctx)
    return (await this.kernel.adapter.taxExemptions.findMany({
      tenantId: tenant as any,
      ...(filter.customerId ? {customerId: filter.customerId} : {}),
      ...(filter.jurisdiction ? {jurisdiction: filter.jurisdiction.toUpperCase()} : {}),
      ...(filter.status ? {status: filter.status} : {}),
    })).filter(exemption => sameTenant(exemption.tenantId, tenant))
  }

  private async resolveStoredExemption(
    tenant: string | null,
    jurisdiction: string,
    customerId: string | null | undefined,
  ): Promise<TaxExemptionInput | null> {
    if (!customerId) return null
    const now = this.kernel.now()
    const records = (await this.kernel.adapter.taxExemptions.findMany({
      tenantId: tenant as any, customerId, status: "active",
    })).filter(exemption => sameTenant(exemption.tenantId, tenant)
      && (exemption.jurisdiction === null || exemption.jurisdiction === jurisdiction))
    for (const record of records.sort((left, right) => right.createdAt.localeCompare(left.createdAt))) {
      if (record.validUntil && Date.parse(record.validUntil) <= now) continue
      return {
        reason: record.reason,
        ...(record.certificateId ? {certificateId: record.certificateId} : {}),
        ...(record.validUntil ? {validUntil: record.validUntil} : {}),
      }
    }
    return null
  }

  private buildQuote(
    jurisdiction: string,
    currency: string,
    taxableAmount: number,
    rate: number,
    name: string,
    inclusive: boolean,
  ): TaxQuoteResult {
    let subtotal: number
    let taxAmount: number
    let total: number
    if (inclusive) {
      total = taxableAmount
      taxAmount = Math.round(taxableAmount - taxableAmount / (1 + rate))
      subtotal = total - taxAmount
    } else {
      subtotal = taxableAmount
      taxAmount = Math.round(taxableAmount * rate)
      total = taxableAmount + taxAmount
    }
    const breakdown: TaxBreakdown = {
      jurisdiction,
      name,
      rate,
      taxableAmount: subtotal,
      taxAmount,
      inclusive,
    }
    return {
      jurisdiction,
      ruleName: name,
      rate,
      taxableAmount: subtotal,
      subtotal,
      taxAmount,
      total,
      currency,
      inclusive,
      exempt: false,
      breakdown: [breakdown],
    }
  }

  async quote(input: TaxQuoteInput, ctx: PaymentsOperationContext = {}): Promise<TaxQuoteResult> {
    this.kernel.assertCapability("taxes")
    assertNoCardData(input, "taxes.quote")
    const tenant = this.kernel.tenantOf(ctx)
    const jurisdiction = requireString(input.jurisdiction, "jurisdiction").toUpperCase()
    const amount = requireNonNegativeInt(input.amount, "amount", PAYMENTS_ERRORS.VALIDATION_FAILED)
    const currency = String(input.currency ?? this.kernel.config.defaultCurrency).trim().toUpperCase()
    if (!this.kernel.config.currencies.includes(currency)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CURRENCY_UNSUPPORTED, {
        currency, supported: this.kernel.config.currencies,
      })
    }
    let exemption: TaxExemptionInput | null = null
    if (input.exemption) {
      exemption = validateExemptionInput(input.exemption, this.kernel.now())
    } else {
      exemption = await this.resolveStoredExemption(tenant, jurisdiction, input.customerId)
    }
    if (exemption) {
      const result: TaxQuoteResult = {
        jurisdiction,
        ruleName: "Exemption",
        rate: 0,
        taxableAmount: amount,
        subtotal: amount,
        taxAmount: 0,
        total: amount,
        currency,
        inclusive: false,
        exempt: true,
        exemptionReason: exemption.reason,
        breakdown: [{
          jurisdiction,
          name: "Exemption",
          rate: 0,
          taxableAmount: amount,
          taxAmount: 0,
          inclusive: false,
          exempt: true,
          exemptionReason: exemption.reason,
        }],
      }
      await this.kernel.publish(eventsModule.TaxQuoted, {
        jurisdiction, rate: 0, taxAmount: 0, total: result.total, currency, exempt: true,
      }, ctx)
      return result
    }
    const rule = this.kernel.config.taxes.rules.find(candidate =>
      candidate.jurisdiction.trim().toUpperCase() === jurisdiction)
    if (rule) {
      const result = this.buildQuote(jurisdiction, currency, amount, rule.rate, rule.name, rule.inclusive ?? false)
      await this.kernel.publish(eventsModule.TaxQuoted, {
        jurisdiction, rate: rule.rate, taxAmount: result.taxAmount, total: result.total, currency, exempt: false,
      }, ctx)
      return result
    }
    if (this.provider) {
      let response
      try {
        response = await this.provider.quote({jurisdiction, amount, currency, customerId: input.customerId ?? null})
      } catch (error: any) {
        throw new PaymentsError(PAYMENTS_ERRORS.TAX_PROVIDER_ERROR, {
          provider: this.provider.name,
          reason: error?.name ?? "provider_error",
        })
      }
      if (!response) {
        throw new PaymentsError(PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN, {
          jurisdiction,
          provider: this.provider.name,
          hint: "Aucune règle fiscale n'existe pour cette juridiction et l'adaptateur fiscal n'a retourné aucun taux.",
        })
      }
      if (!Number.isFinite(response.rate) || response.rate < 0 || response.rate > 1) {
        throw new PaymentsError(PAYMENTS_ERRORS.TAX_PROVIDER_ERROR, {
          provider: this.provider.name,
          reason: "invalid_rate",
        })
      }
      if (response.exempt) {
        const result: TaxQuoteResult = {
          jurisdiction,
          ruleName: response.name ?? this.provider.name,
          rate: 0,
          taxableAmount: amount,
          subtotal: amount,
          taxAmount: 0,
          total: amount,
          currency,
          inclusive: false,
          exempt: true,
          exemptionReason: "exempt_organization",
          breakdown: [{
            jurisdiction,
            name: response.name ?? this.provider.name,
            rate: 0,
            taxableAmount: amount,
            taxAmount: 0,
            inclusive: false,
            exempt: true,
            exemptionReason: "exempt_organization",
          }],
        }
        await this.kernel.publish(eventsModule.TaxQuoted, {
          jurisdiction, rate: 0, taxAmount: 0, total: result.total, currency, exempt: true,
        }, ctx)
        return result
      }
      const result = this.buildQuote(
        jurisdiction,
        currency,
        amount,
        response.rate,
        response.name ?? this.provider.name,
        response.inclusive ?? false,
      )
      await this.kernel.publish(eventsModule.TaxQuoted, {
        jurisdiction, rate: response.rate, taxAmount: result.taxAmount, total: result.total, currency, exempt: false,
      }, ctx)
      return result
    }
    throw new PaymentsError(PAYMENTS_ERRORS.TAX_JURISDICTION_UNKNOWN, {
      jurisdiction,
      hint: "Ajoutez une règle dans taxes.rules ou injectez un adaptateur fiscal : aucun taux n'est inventé.",
    })
  }
}
