import {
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

export interface PaddlePaymentProviderOptions {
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
    case "paused": return "past_due"
    default: return "past_due"
  }
}

function mapSessionStatus(status: unknown): ProviderCheckoutSession["status"] {
  switch (String(status)) {
    case "completed": return "complete"
    case "canceled":
    case "expired": return "expired"
    case "ready":
    case "billed":
    case "draft": return "open"
    default: return "failed"
  }
}

function mapInvoiceStatus(status: unknown): ProviderInvoice["status"] {
  switch (String(status)) {
    case "completed":
    case "billed":
    case "paid": return "paid"
    case "canceled": return "void"
    case "draft": return "draft"
    default: return "open"
  }
}

/**
 * Paddle Billing adapter for the PaymentProvider contract.
 *
 * Like the Stripe adapter it never stores or transmits card data, sends all
 * HTTP calls through an injected transport, and is never instantiated by
 * default.
 */
export class PaddlePaymentProvider implements PaymentProvider {
  readonly name = "paddle"
  readonly version = "0.1.0"

  private readonly apiKey?: string
  private readonly webhookSecret?: string
  private readonly transport: HttpTransport
  private readonly apiBaseUrl: string
  private readonly toleranceSeconds: number
  private readonly clock: () => number

  constructor(options: PaddlePaymentProviderOptions = {}) {
    this.apiKey = options.apiKey
    this.webhookSecret = options.webhookSecret
    this.transport = options.transport ?? defaultHttpTransport()
    this.apiBaseUrl = (options.apiBaseUrl ?? "https://api.paddle.com").replace(/\/+$/, "")
    this.toleranceSeconds = options.toleranceSeconds ?? 300
    this.clock = options.clock ?? (() => Date.now())
  }

  private requireApiKey(): string {
    if (!this.apiKey) {
      throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
        provider: "paddle",
        field: "apiKey",
        hint: "Définissez PAYMENTS_API_KEY (ou injectez apiKey dans le constructeur).",
      })
    }
    return this.apiKey
  }

  private async request(method: string, path: string, body?: Record<string, unknown>): Promise<any> {
    const apiKey = this.requireApiKey()
    const response = await providerRequest({
      provider: this.name,
      transport: this.transport,
      method,
      url: `${this.apiBaseUrl}${path}`,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "paddle-version": "1",
      },
      ...(body !== undefined ? {body} : {}),
    })
    return isRecord(response) && "data" in response ? response.data : response
  }

  async createCheckoutSession(input: ProviderCheckoutInput): Promise<ProviderCheckoutSession> {
    assertNoCardData(input, "paddle.createCheckoutSession")
    const data = await this.request("POST", "/transactions", {
      items: [{price_id: input.priceId, quantity: 1}],
      ...(input.customerId ? {customer_id: input.customerId} : {}),
      custom_data: {
        ...(input.metadata ?? {}),
        planKey: input.planKey,
        priceId: input.priceId,
        idempotencyKey: input.idempotencyKey,
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
      },
    })
    const checkoutUrl = data?.checkout?.url ?? `https://pay.paddle.io/checkout/${String(data?.id ?? "")}`
    const expiresRaw = data?.expires_at ?? data?.checkout?.expires_at
    return {
      id: String(data?.id),
      url: String(checkoutUrl),
      status: mapSessionStatus(data?.status),
      amount: Number(data?.details?.totals?.total ?? input.amount),
      currency: String(data?.currency_code ?? data?.details?.totals?.currency_code ?? input.currency).toUpperCase(),
      ...(expiresRaw ? {expiresAt: String(expiresRaw)} : {}),
    }
  }

  async retrieveCheckoutSession(sessionId: string): Promise<ProviderCheckoutSession | null> {
    try {
      const data = await this.request("GET", `/transactions/${encodeURIComponent(sessionId)}`)
      if (!data?.id) return null
      return {
        id: String(data.id),
        url: String(data.checkout?.url ?? `https://pay.paddle.io/checkout/${data.id}`),
        status: mapSessionStatus(data.status),
        amount: Number(data.details?.totals?.total ?? 0),
        currency: String(data.currency_code ?? data.details?.totals?.currency_code ?? "usd").toUpperCase(),
        ...(data.expires_at ? {expiresAt: String(data.expires_at)} : {}),
      }
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  private subscriptionFrom(data: any, fallback: {customerId?: string; planKey?: string; amount?: number; currency?: string}): ProviderSubscription {
    return {
      id: String(data?.id),
      customerId: String(data?.customer_id ?? fallback.customerId ?? ""),
      planKey: String(data?.custom_data?.planKey ?? fallback.planKey ?? ""),
      status: mapSubscriptionStatus(data?.status),
      amount: Number(data?.recurring_transaction_details?.totals?.total ?? data?.items?.[0]?.price?.unit_price?.amount ?? fallback.amount ?? 0),
      currency: String(data?.currency_code ?? fallback.currency ?? "usd").toUpperCase(),
      ...(data?.current_billing_period?.starts_at ? {currentPeriodStart: String(data.current_billing_period.starts_at)} : {}),
      ...(data?.current_billing_period?.ends_at ? {currentPeriodEnd: String(data.current_billing_period.ends_at)} : {}),
      ...(data?.first_billed_at && data?.status === "trialing" ? {trialEnd: String(data.first_billed_at)} : {}),
      cancelAtPeriodEnd: Boolean(data?.scheduled_change?.action === "cancel"),
      ...(data?.canceled_at ? {canceledAt: String(data.canceled_at)} : {}),
    }
  }

  async createSubscription(input: ProviderSubscriptionInput): Promise<ProviderSubscription> {
    assertNoCardData(input, "paddle.createSubscription")
    const data = await this.request("POST", "/subscriptions", {
      ...(input.customerId ? {customer_id: input.customerId} : {}),
      items: [{price_id: input.priceId ?? input.planKey, quantity: 1}],
      ...(input.trialDays ? {trial_period: {interval: "day", frequency: input.trialDays}} : {}),
      custom_data: {...(input.metadata ?? {}), planKey: input.planKey},
    })
    return this.subscriptionFrom(data, input)
  }

  async updateSubscription(id: string, patch: ProviderSubscriptionPatch): Promise<ProviderSubscription> {
    assertNoCardData(patch, "paddle.updateSubscription")
    const data = await this.request("PATCH", `/subscriptions/${encodeURIComponent(id)}`, {
      ...(patch.priceId ? {items: [{price_id: patch.priceId, quantity: 1}]} : {}),
      ...(patch.planKey ? {custom_data: {planKey: patch.planKey}} : {}),
      ...(patch.cancelAtPeriodEnd !== undefined
        ? {scheduled_change: patch.cancelAtPeriodEnd ? {action: "cancel", effective_at: "next_billing_period"} : null}
        : {}),
    })
    return this.subscriptionFrom(data, {planKey: patch.planKey, amount: patch.amount, currency: patch.currency})
  }

  async cancelSubscription(id: string, input: {atPeriodEnd?: boolean} = {}): Promise<ProviderSubscription> {
    const atPeriodEnd = input.atPeriodEnd !== false
    const data = await this.request("POST", `/subscriptions/${encodeURIComponent(id)}/cancel`, {
      effective_from: atPeriodEnd ? "next_billing_period" : "immediately",
    })
    return this.subscriptionFrom(data, {})
  }

  async syncSubscription(id: string): Promise<ProviderSubscription | null> {
    try {
      const data = await this.request("GET", `/subscriptions/${encodeURIComponent(id)}`)
      if (!data?.id) return null
      return this.subscriptionFrom(data, {})
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  private invoiceFrom(data: any, fallback: ProviderInvoiceInput): ProviderInvoice {
    return {
      id: String(data?.id),
      customerId: String(data?.customer_id ?? fallback.customerId),
      amount: Number(data?.details?.totals?.total ?? fallback.amount),
      currency: String(data?.currency_code ?? data?.details?.totals?.currency_code ?? fallback.currency).toUpperCase(),
      status: mapInvoiceStatus(data?.status),
      ...(data?.checkout?.url ? {hostedUrl: String(data.checkout.url)} : {}),
      ...(data?.billed_at ? {paidAt: String(data.billed_at)} : {}),
    }
  }

  async createInvoice(input: ProviderInvoiceInput): Promise<ProviderInvoice> {
    assertNoCardData(input, "paddle.createInvoice")
    const data = await this.request("POST", "/transactions", {
      ...(input.customerId ? {customer_id: input.customerId} : {}),
      items: [{price_id: String(input.metadata?.priceId ?? input.invoiceId), quantity: 1}],
      custom_data: {invoiceId: input.invoiceId, ...(input.metadata ?? {})},
    })
    return this.invoiceFrom(data, input)
  }

  async retrieveInvoice(invoiceId: string): Promise<ProviderInvoice | null> {
    try {
      const data = await this.request("GET", `/transactions/${encodeURIComponent(invoiceId)}`)
      if (!data?.id) return null
      return this.invoiceFrom(data, {invoiceId, customerId: "", amount: 0, currency: "usd"})
    } catch (error) {
      if (isPaymentsError(error) && error.code === PAYMENTS_ERRORS.PROVIDER_ERROR.code && error.details?.httpStatus === 404) {
        return null
      }
      throw error
    }
  }

  async payInvoice(invoiceId: string, input: ProviderPaymentInput): Promise<ProviderPaymentResult> {
    assertNoCardData(input, "paddle.payInvoice")
    const data = await this.request("POST", `/transactions/${encodeURIComponent(invoiceId)}/pay`, {
      ...(input.paymentMethodToken ? {payment_method_token: input.paymentMethodToken} : {}),
      ...(input.metadata ? {custom_data: input.metadata} : {}),
    })
    const status = String(data?.status ?? "")
    const succeeded = ["completed", "paid", "billed"].includes(status)
    const result: ProviderPaymentResult = {
      id: String(data?.id ?? `paddle_pay_${invoiceId}`),
      status: succeeded ? "succeeded" : "failed",
      amount: Number(data?.details?.totals?.total ?? input.amount),
      currency: String(data?.currency_code ?? input.currency).toUpperCase(),
    }
    if (!succeeded) result.failureReason = String(data?.error_code ?? "payment_failed")
    return result
  }

  async refund(input: ProviderRefundInput): Promise<ProviderRefund> {
    assertNoCardData(input, "paddle.refund")
    const data = await this.request("POST", "/adjustments", {
      action: "refund",
      transaction_id: input.paymentId,
      reason: input.reason,
      items: [{type: "partial", amount: String(input.amount)}],
      custom_data: {invoiceId: input.invoiceId ?? "", ...(input.metadata ?? {})},
    })
    const status = String(data?.status ?? "approved")
    return {
      id: String(data?.id),
      paymentId: input.paymentId,
      amount: Number(data?.totals?.total ?? input.amount),
      currency: String(data?.currency_code ?? input.currency).toUpperCase(),
      status: status === "pending" || status === "created" ? "pending" : status === "rejected" || status === "failed" ? "failed" : "succeeded",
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
    const expected = hmacHex(secret, `${timestamp}:${input.payload}`)
    if (!parsed.values.some(value => safeEqualString(value, expected))) {
      return {valid: false, reason: "signature_mismatch"}
    }
    let body: any
    try {
      body = JSON.parse(input.payload)
    } catch {
      return {valid: false, reason: "invalid_payload"}
    }
    if (!isRecord(body) || typeof body.event_id !== "string" || typeof body.event_type !== "string") {
      return {valid: false, reason: "invalid_event"}
    }
    const data = isRecord(body.data) ? body.data : {}
    const event = this.mapEvent(body.event_type, body.event_id, data, body.occurred_at)
    return {valid: true, event}
  }

  private mapEvent(type: string, eventId: string, data: Record<string, any>, occurredAt: unknown): ProviderWebhookEvent {
    const base = typeof occurredAt === "string" ? {occurredAt} : {}
    const rawCurrency = data.currency_code ?? data.details?.totals?.currency_code
    const currency = typeof rawCurrency === "string" ? rawCurrency.toUpperCase() : undefined
    switch (type) {
      case "transaction.completed":
        return {
          eventId, type: "checkout.completed", ...base,
          data: {
            sessionId: data.id,
            ...(data.subscription_id ? {providerSubscriptionId: data.subscription_id} : {}),
            paymentId: data.id,
            ...(data.details?.totals?.total !== undefined ? {amount: Number(data.details.totals.total)} : {}),
            ...(currency ? {currency} : {}),
          },
        }
      case "transaction.payment_failed":
      case "transaction.canceled":
        return {
          eventId,
          type: data.subscription_id ? "invoice.payment_failed" : "checkout.failed",
          ...base,
          data: {
            ...(data.subscription_id ? {subscriptionId: data.subscription_id} : {sessionId: data.id}),
            ...(data.subscription_id ? {invoiceId: data.id} : {}),
            reason: String(data.error_code ?? "payment_failed"),
          },
        }
      case "subscription.updated":
      case "subscription.activated":
        return {
          eventId, type: "subscription.updated", ...base,
          data: {subscriptionId: data.id, status: mapSubscriptionStatus(data.status)},
        }
      case "subscription.canceled":
        return {
          eventId, type: "subscription.canceled", ...base,
          data: {subscriptionId: data.id, status: "canceled"},
        }
      case "adjustment.created":
        return {
          eventId,
          type: data.action === "refund" ? "refund.succeeded" : type,
          ...base,
          data: {
            refundId: data.id,
            paymentId: data.transaction_id,
            ...(data.totals?.total !== undefined ? {amount: Number(data.totals.total)} : {}),
            ...(currency ? {currency} : {}),
          },
        }
      default:
        return {eventId, type, ...base, data: {...data}}
    }
  }

  health(): {status: "pass" | "warn" | "fail"; message: string} {
    return this.apiKey
      ? {status: "pass", message: "Fournisseur Paddle configuré (transport injecté)"}
      : {status: "fail", message: "Clé API Paddle absente"}
  }
}
