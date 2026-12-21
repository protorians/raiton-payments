import {
  type BillingInterval,
  type PaymentProvider,
  type ProviderCheckoutInput,
  type ProviderCheckoutSession,
  type ProviderInvoice,
  type ProviderInvoiceInput,
  type ProviderPaymentInput,
  type ProviderPaymentResult,
  type ProviderRefund,
  type ProviderRefundInput,
  type ProviderSubscription,
  type ProviderSubscriptionInput,
  type ProviderSubscriptionPatch,
  type ProviderWebhookEvent,
  type ProviderWebhookInput,
  type ProviderWebhookVerification,
  type SubscriptionStatus,
} from "../types.ts"
import {PAYMENTS_ERRORS, PaymentsError, isPaymentsError} from "../errors.ts"
import {assertNoCardData} from "./security.ts"
import {checkTimestampFresh, hmacHex, isRecord, parseSignatureHeader, safeEqualString} from "./signing.ts"
import {defaultHttpTransport, providerRequest, type HttpTransport} from "./http.ts"

export interface StripePaymentProviderOptions {
  apiKey?: string
  webhookSecret?: string
  transport?: HttpTransport
  apiBaseUrl?: string
  toleranceSeconds?: number
  clock?: () => number
}

function mapSubscriptionStatus(status: unknown): SubscriptionStatus {
  switch (String(status)) {
    case "trialing": return "trialing"
    case "active": return "active"
    case "past_due": return "past_due"
    case "canceled": return "canceled"
    case "unpaid": return "unpaid"
    default: return "past_due"
  }
}

function mapInvoiceStatus(status: unknown): ProviderInvoice["status"] {
  switch (String(status)) {
    case "paid": return "paid"
    case "void":
    case "uncollectible": return "void"
    case "draft": return "draft"
    default: return "open"
  }
}

function mapSessionStatus(status: unknown): ProviderCheckoutSession["status"] {
  switch (String(status)) {
    case "complete": return "complete"
    case "expired": return "expired"
    case "open": return "open"
    default: return "failed"
  }
}

/**
 * Stripe adapter for the PaymentProvider contract.
 *
 * It never stores or transmits card data: only provider session, subscription,
 * invoice and payment references cross the boundary. Network calls go through
 * an injected transport so tests run offline and the adapter is never
 * instantiated by default.
 */
export class StripePaymentProvider implements PaymentProvider {
  readonly name = "stripe"
  readonly version = "0.1.0"

  private readonly apiKey?: string
  private readonly webhookSecret?: string
  private readonly transport: HttpTransport
  private readonly apiBaseUrl: string
  private readonly toleranceSeconds: number
  private readonly clock: () => number

  constructor(options: StripePaymentProviderOptions = {}) {
    this.apiKey = options.apiKey
    this.webhookSecret = options.webhookSecret
    this.transport = options.transport ?? defaultHttpTransport()
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "")
    this.toleranceSeconds = options.toleranceSeconds ?? 300
    this.clock = options.clock ?? (() => Date.now())
  }

  private requireApiKey(): string {
    if (!this.apiKey) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
        provider: "stripe",
        field: "apiKey",
        hint: "Définissez PAYMENTS_API_KEY (ou injectez apiKey dans le constructeur).",
      })
    }
    return this.apiKey
  }

  private async request(method: string, path: string, body?: Record<string, unknown>): Promise<any> {
    const apiKey = this.requireApiKey()
    return providerRequest({
      provider: this.name,
      transport: this.transport,
      method,
      url: `${this.apiBaseUrl}${path}`,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "stripe-version": "2024-06-20",
      },
      ...(body !== undefined ? {body, contentType: "application/x-www-form-urlencoded"} : {}),
    })
  }

  private sessionFrom(body: any, fallback: ProviderCheckoutInput): ProviderCheckoutSession {
    const expires = Number(body?.expires_at)
    return {
      id: String(body?.id),
      url: String(body?.url ?? ""),
      status: mapSessionStatus(body?.status),
      amount: Number(body?.amount_total ?? fallback.amount),
      currency: String(body?.currency ?? fallback.currency).toUpperCase(),
      ...(Number.isFinite(expires) && expires > 0 ? {expiresAt: new Date(expires * 1000).toISOString()} : {}),
    }
  }

  async createCheckoutSession(input: ProviderCheckoutInput): Promise<ProviderCheckoutSession> {
    assertNoCardData(input, "stripe.createCheckoutSession")
    const body = await this.request("POST", "/v1/checkout/sessions", {
      mode: input.mode === "payment" ? "payment" : "subscription",
      ...(input.email ? {customer_email: input.email} : {}),
      line_items: [{price: input.priceId, quantity: 1}],
      ...(input.successUrl ? {success_url: input.successUrl} : {}),
      ...(input.cancelUrl ? {cancel_url: input.cancelUrl} : {}),
      ...(input.idempotencyKey ? {client_reference_id: input.idempotencyKey} : {}),
      metadata: {
        ...(input.metadata ?? {}),
        planKey: input.planKey,
        priceId: input.priceId,
        checkoutCurrency: input.currency,
        checkoutInterval: input.interval,
      },
    })
    return this.sessionFrom(body, input)
  }

  async retrieveCheckoutSession(sessionId: string): Promise<ProviderCheckoutSession | null> {
    try {
      const body = await this.request("GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`)
      if (!body?.id) return null
      return this.sessionFrom(body, {
        customerId: "", planKey: "", priceId: "", amount: Number(body.amount_total ?? 0),
        currency: String(body.currency ?? "eur").toUpperCase(), interval: "month" as BillingInterval,
      })
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  private subscriptionFrom(body: any, fallback: {customerId?: string; planKey?: string; amount?: number; currency?: string}): ProviderSubscription {
    const item = body?.items?.data?.[0]?.price
    return {
      id: String(body?.id),
      customerId: String(body?.customer ?? fallback.customerId ?? ""),
      planKey: String(body?.metadata?.planKey ?? fallback.planKey ?? ""),
      status: mapSubscriptionStatus(body?.status),
      amount: Number(item?.unit_amount ?? fallback.amount ?? 0),
      currency: String(item?.currency ?? fallback.currency ?? "eur").toUpperCase(),
      ...(typeof body?.current_period_start === "number"
        ? {currentPeriodStart: new Date(body.current_period_start * 1000).toISOString()}
        : {}),
      ...(typeof body?.current_period_end === "number"
        ? {currentPeriodEnd: new Date(body.current_period_end * 1000).toISOString()}
        : {}),
      ...(typeof body?.trial_end === "number" ? {trialEnd: new Date(body.trial_end * 1000).toISOString()} : {}),
      cancelAtPeriodEnd: Boolean(body?.cancel_at_period_end),
      ...(body?.canceled_at ? {canceledAt: new Date(Number(body.canceled_at) * 1000).toISOString()} : {}),
    }
  }

  async createSubscription(input: ProviderSubscriptionInput): Promise<ProviderSubscription> {
    assertNoCardData(input, "stripe.createSubscription")
    const body = await this.request("POST", "/v1/subscriptions", {
      customer: input.customerId,
      items: [{price: input.priceId ?? input.planKey}],
      ...(input.trialDays ? {trial_period_days: input.trialDays} : {}),
      metadata: {...(input.metadata ?? {}), planKey: input.planKey, checkoutCurrency: input.currency},
    })
    return this.subscriptionFrom(body, input)
  }

  async updateSubscription(id: string, patch: ProviderSubscriptionPatch): Promise<ProviderSubscription> {
    assertNoCardData(patch, "stripe.updateSubscription")
    const body = await this.request("POST", `/v1/subscriptions/${encodeURIComponent(id)}`, {
      ...(patch.priceId ? {items: [{price: patch.priceId}], proration_behavior: "create_prorations"} : {}),
      ...(patch.cancelAtPeriodEnd !== undefined ? {cancel_at_period_end: patch.cancelAtPeriodEnd} : {}),
      ...(patch.planKey ? {metadata: {planKey: patch.planKey}} : {}),
    })
    return this.subscriptionFrom(body, {planKey: patch.planKey, amount: patch.amount, currency: patch.currency})
  }

  async cancelSubscription(id: string, input: {atPeriodEnd?: boolean} = {}): Promise<ProviderSubscription> {
    const atPeriodEnd = input.atPeriodEnd !== false
    const body = atPeriodEnd
      ? await this.request("POST", `/v1/subscriptions/${encodeURIComponent(id)}`, {cancel_at_period_end: true})
      : await this.request("DELETE", `/v1/subscriptions/${encodeURIComponent(id)}`)
    return this.subscriptionFrom(body, {})
  }

  async syncSubscription(id: string): Promise<ProviderSubscription | null> {
    try {
      const body = await this.request("GET", `/v1/subscriptions/${encodeURIComponent(id)}`)
      if (!body?.id) return null
      return this.subscriptionFrom(body, {})
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  private invoiceFrom(body: any, fallback: ProviderInvoiceInput): ProviderInvoice {
    return {
      id: String(body?.id),
      customerId: String(body?.customer ?? fallback.customerId),
      amount: Number(body?.amount_due ?? fallback.amount),
      currency: String(body?.currency ?? fallback.currency).toUpperCase(),
      status: mapInvoiceStatus(body?.status),
      ...(body?.hosted_invoice_url ? {hostedUrl: String(body.hosted_invoice_url)} : {}),
      ...(typeof body?.status_transitions?.paid_at === "number"
        ? {paidAt: new Date(body.status_transitions.paid_at * 1000).toISOString()}
        : {}),
    }
  }

  async createInvoice(input: ProviderInvoiceInput): Promise<ProviderInvoice> {
    assertNoCardData(input, "stripe.createInvoice")
    const body = await this.request("POST", "/v1/invoices", {
      customer: input.customerId,
      currency: input.currency.toLowerCase(),
      collection_method: "charge_automatically",
      auto_advance: true,
      description: input.description,
      metadata: {invoiceId: input.invoiceId, ...(input.metadata ?? {})},
    })
    return this.invoiceFrom(body, input)
  }

  async retrieveInvoice(invoiceId: string): Promise<ProviderInvoice | null> {
    try {
      const body = await this.request("GET", `/v1/invoices/${encodeURIComponent(invoiceId)}`)
      if (!body?.id) return null
      return this.invoiceFrom(body, {invoiceId, customerId: "", amount: 0, currency: "eur"})
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  async payInvoice(invoiceId: string, input: ProviderPaymentInput): Promise<ProviderPaymentResult> {
    assertNoCardData(input, "stripe.payInvoice")
    const body = await this.request("POST", `/v1/invoices/${encodeURIComponent(invoiceId)}/pay`, {
      ...(input.paymentMethodToken ? {payment_method: input.paymentMethodToken} : {}),
      ...(input.metadata ? {metadata: input.metadata} : {}),
    })
    const paid = body?.paid === true || body?.status === "paid"
    const result: ProviderPaymentResult = {
      id: String(body?.payment_intent ?? `stripe_pay_${String(body?.id ?? invoiceId)}`),
      status: paid ? "succeeded" : "failed",
      amount: Number(body?.amount_paid ?? input.amount),
      currency: String(body?.currency ?? input.currency).toUpperCase(),
    }
    if (!paid) result.failureReason = "payment_failed"
    return result
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefund> {
    assertNoCardData(input, "stripe.refund")
    const body = await this.request("POST", "/v1/refunds", {
      payment_intent: input.paymentId,
      amount: input.amount,
      metadata: {reason: input.reason, invoiceId: input.invoiceId ?? "", ...(input.metadata ?? {})},
    })
    const status = String(body?.status ?? "succeeded")
    return {
      id: String(body?.id),
      paymentId: input.paymentId,
      amount: Number(body?.amount ?? input.amount),
      currency: String(body?.currency ?? input.currency).toUpperCase(),
      status: status === "pending" ? "pending" : status === "failed" || status === "canceled" ? "failed" : "succeeded",
    }
  }

  verifyWebhook(input: ProviderWebhookInput): ProviderWebhookVerification {
    const secret = input.secret ?? this.webhookSecret
    if (!secret) return {valid: false, reason: "missing_secret"}
    if (!input.payload) return {valid: false, reason: "missing_payload"}
    const parsed = parseSignatureHeader(input.signature)
    const timestamp = input.timestamp ?? parsed.timestamp
    if (!parsed.values.length) return {valid: false, reason: "missing_signature"}
    const freshness = checkTimestampFresh(timestamp, this.toleranceSeconds, this.clock())
    if (!freshness.fresh) return {valid: false, reason: freshness.reason}
    const expected = hmacHex(secret, `${timestamp}.${input.payload}`)
    if (!parsed.values.some(value => safeEqualString(value, expected))) {
      return {valid: false, reason: "signature_mismatch"}
    }
    let body: any
    try {
      body = JSON.parse(input.payload)
    } catch {
      return {valid: false, reason: "invalid_payload"}
    }
    if (!isRecord(body) || typeof body.id !== "string" || typeof body.type !== "string") {
      return {valid: false, reason: "invalid_event"}
    }
    const data = isRecord(body.data) ? body.data : {}
    const object = isRecord(data.object) ? data.object : {}
    const event = this.mapEvent(body.type, body.id, object, body.created)
    return {valid: true, event}
  }

  private mapEvent(type: string, eventId: string, object: Record<string, any>, created: unknown): ProviderWebhookEvent {
    const occurredAt = typeof created === "number" ? new Date(created * 1000).toISOString() : undefined
    const base = occurredAt ? {occurredAt} : {}
    const currency = typeof object.currency === "string" ? object.currency.toUpperCase() : undefined
    switch (type) {
      case "checkout.session.completed":
        return {
          eventId, type: "checkout.completed", ...base,
          data: {
            sessionId: object.id,
            ...(object.subscription ? {providerSubscriptionId: object.subscription} : {}),
            ...(object.payment_intent ? {paymentId: object.payment_intent} : {}),
            ...(object.amount_total !== undefined ? {amount: Number(object.amount_total)} : {}),
            ...(currency ? {currency} : {}),
            ...(object.customer ? {customerId: object.customer} : {}),
          },
        }
      case "checkout.session.expired":
        return {
          eventId, type: "checkout.failed", ...base,
          data: {sessionId: object.id, reason: "session_expired"},
        }
      case "customer.subscription.updated":
      case "customer.subscription.created":
        return {
          eventId, type: "subscription.updated", ...base,
          data: {
            subscriptionId: object.id,
            status: mapSubscriptionStatus(object.status),
            cancelAtPeriodEnd: Boolean(object.cancel_at_period_end),
            ...(object.items?.data?.[0]?.price?.unit_amount !== undefined
              ? {amount: Number(object.items.data[0].price.unit_amount)}
              : {}),
          },
        }
      case "customer.subscription.deleted":
        return {
          eventId, type: "subscription.canceled", ...base,
          data: {subscriptionId: object.id, status: "canceled", reason: "provider_canceled"},
        }
      case "invoice.paid":
      case "invoice.payment_succeeded":
        return {
          eventId, type: "invoice.paid", ...base,
          data: {
            invoiceId: object.id,
            providerInvoiceId: object.id,
            ...(object.subscription ? {subscriptionId: object.subscription} : {}),
            ...(object.amount_paid !== undefined ? {amount: Number(object.amount_paid)} : {}),
            ...(currency ? {currency} : {}),
            ...(object.payment_intent ? {paymentId: object.payment_intent} : {}),
          },
        }
      case "invoice.payment_failed":
        return {
          eventId, type: "invoice.payment_failed", ...base,
          data: {
            invoiceId: object.id,
            providerInvoiceId: object.id,
            ...(object.subscription ? {subscriptionId: object.subscription} : {}),
            ...(object.amount_due !== undefined ? {amount: Number(object.amount_due)} : {}),
            ...(currency ? {currency} : {}),
            reason: object.last_payment_error?.code ?? "payment_failed",
          },
        }
      case "charge.refunded":
        return {
          eventId, type: "refund.succeeded", ...base,
          data: {
            refundId: object.refunds?.data?.[0]?.id ?? object.id,
            paymentId: object.payment_intent ?? object.id,
            ...(object.amount_refunded !== undefined ? {amount: Number(object.amount_refunded)} : {}),
            ...(currency ? {currency} : {}),
          },
        }
      default:
        return {eventId, type, ...base, data: {...object}}
    }
  }

  health(): {status: "pass" | "warn" | "fail"; message: string} {
    return this.apiKey
      ? {status: "pass", message: "Fournisseur Stripe configuré (transport injecté)"}
      : {
          status: "fail",
          message: "Clé API Stripe absente",
        }
  }
}
