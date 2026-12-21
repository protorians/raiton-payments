import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {FakePaymentProvider} from "../source/providers/fake.ts"
import {StripePaymentProvider} from "../source/providers/stripe.ts"
import {PaddlePaymentProvider} from "../source/providers/paddle.ts"
import {createPaymentProvider} from "../source/providers/index.ts"
import {hmacHex} from "../source/providers/signing.ts"
import type {HttpRequest, HttpResponse} from "../source/providers/http.ts"
import {resolvePaymentsConfig} from "../source/config.ts"
import {createClock, expectPaymentsErrorAsync, setupKernel} from "./helpers.ts"

function transport(handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>) {
  const requests: HttpRequest[] = []
  return {
    requests,
    transport: async (request: HttpRequest): Promise<HttpResponse> => {
      requests.push(request)
      return handler(request)
    },
  }
}

describe("fake provider", () => {
  it("is deterministic, signs webhooks with HMAC and supports failure mode and refunds", async () => {
    const clock = createClock()
    const secret = "fake-webhook-secret"
    const provider = new FakePaymentProvider({clock: clock.now, webhookSecret: secret})
    const first = await provider.createCheckoutSession({
      customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month",
    })
    const second = await provider.createCheckoutSession({
      customerId: "cus_2", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month",
    })
    expect(first.id).toBe("fake_cs_000001")
    expect(second.id).toBe("fake_cs_000002")
    expect(first.url).toContain(first.id)
    expect(await provider.retrieveCheckoutSession(first.id)).toMatchObject({id: first.id, status: "open"})
    const hook = provider.completeSession(first.id, "succeeded")
    expect(hook.event.type).toBe("checkout.completed")
    expect(hook.event.data.sessionId).toBe(first.id)
    expect(hook.event.data.amount).toBe(2000)
    expect(provider.verifyWebhook({payload: hook.payload, signature: hook.signature, secret})).toMatchObject({valid: true})
    const tampered = provider.verifyWebhook({payload: hook.payload.replace("2000", "1"), signature: hook.signature, secret})
    expect(tampered).toMatchObject({valid: false, reason: "signature_mismatch"})
    const wrongSecret = provider.verifyWebhook({payload: hook.payload, signature: hook.signature, secret: "other"})
    expect(wrongSecret.valid).toBe(false)
    clock.advance(600)
    const stale = provider.verifyWebhook({payload: hook.payload, signature: hook.signature, secret})
    expect(stale).toMatchObject({valid: false, reason: "timestamp_out_of_tolerance"})
    expect(() => provider.emitWebhook("checkout.completed", {cardNumber: "4242424242424242"})).toThrow(
      expect.objectContaining({code: PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code}),
    )
    await expectPaymentsErrorAsync(
      () => provider.createCheckoutSession({
        customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month",
        metadata: {cvv: "123"},
      }),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )

    const subscription = await provider.createSubscription({
      customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month", trialDays: 7,
    })
    expect(subscription.status).toBe("trialing")
    expect(subscription.trialEnd).toBeTruthy()
    const updated = await provider.updateSubscription(subscription.id, {status: "past_due"})
    expect(updated.status).toBe("past_due")
    const canceled = await provider.cancelSubscription(subscription.id, {atPeriodEnd: false})
    expect(canceled.status).toBe("canceled")
    expect(await provider.syncSubscription("missing")).toBeNull()

    const invoice = await provider.createInvoice({
      invoiceId: "inv_1", customerId: "cus_1", amount: 2000, currency: "EUR", description: "Monthly",
    })
    expect(await provider.retrieveInvoice(invoice.id)).toMatchObject({status: "open"})
    provider.setFailureMode(true, "card_declined")
    const failed = await provider.payInvoice(invoice.id, {amount: 2000, currency: "EUR"})
    expect(failed.status).toBe("failed")
    expect(failed.failureReason).toBe("card_declined")
    provider.setFailureMode(false)
    const paid = await provider.payInvoice(invoice.id, {amount: 2000, currency: "EUR"})
    expect(paid.status).toBe("succeeded")
    expect(await provider.retrieveInvoice(invoice.id)).toMatchObject({status: "paid"})
    const refund = await provider.refund({paymentId: paid.id, amount: 500, currency: "EUR", reason: "goodwill"})
    expect(refund).toMatchObject({status: "succeeded", amount: 500})
    expect(provider.health().status).toBe("pass")
  })
})

describe("Stripe provider (offline, injected transport)", () => {
  it("fails closed without an API key and never calls the network", async () => {
    const provider = new StripePaymentProvider({transport: async () => { throw new Error("network should not be called") }})
    await expectPaymentsErrorAsync(
      () => provider.createCheckoutSession({
        customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month",
      }),
      PAYMENTS_ERRORS.SECRET_MISSING.code,
    )
    expect(provider.health().status).toBe("fail")
    expect(provider.name).toBe("stripe")
  })

  it("maps checkout, subscription, invoice, refund and errors without leaking secrets", async () => {
    const {requests, transport: http} = transport(request => {
      if (request.url.endsWith("/v1/checkout/sessions") && request.method === "POST") {
        return {
          status: 200,
          body: {
            id: "cs_test_1", url: "https://checkout.stripe.test/cs_test_1", status: "open",
            amount_total: 2000, currency: "eur", expires_at: 1_800_000_000,
          },
        }
      }
      if (request.url.endsWith("/v1/subscriptions") && request.method === "POST") {
        return {
          status: 200,
          body: {
            id: "sub_test_1", customer: "cus_1", status: "active", cancel_at_period_end: false,
            items: {data: [{price: {unit_amount: 2000, currency: "eur"}}]},
            metadata: {planKey: "pro"}, current_period_start: 1_767_225_600, current_period_end: 1_769_904_000,
          },
        }
      }
      if (request.url.includes("/v1/invoices/in_test_1/pay")) {
        return {
          status: 200,
          body: {id: "in_test_1", paid: true, status: "paid", payment_intent: "pi_test_1", amount_paid: 2400, currency: "eur"},
        }
      }
      if (request.url.endsWith("/v1/refunds")) {
        return {status: 200, body: {id: "re_test_1", status: "succeeded", amount: 500, currency: "eur"}}
      }
      if (request.url.includes("/v1/invoices/missing")) {
        return {status: 404, body: {error: {code: "resource_missing", message: "No such invoice"}}}
      }
      if (request.url.endsWith("/v1/subscriptions/broken")) {
        return {status: 500, body: {error: {code: "api_error"}}}
      }
      return {status: 200, body: {id: "x"}}
    })
    const provider = new StripePaymentProvider({
      apiKey: "sk_test_super_secret",
      webhookSecret: "whsec_test",
      transport: http,
      clock: () => 1_767_225_600_000,
    })
    const session = await provider.createCheckoutSession({
      customerId: "cus_1", email: "stripe@example.test", planKey: "pro", priceId: "price_1",
      amount: 2000, currency: "EUR", interval: "month", idempotencyKey: "idem-stripe",
      successUrl: "https://app.test/ok", cancelUrl: "https://app.test/cancel",
    })
    expect(session).toMatchObject({
      id: "cs_test_1", url: "https://checkout.stripe.test/cs_test_1", status: "open", amount: 2000, currency: "EUR",
    })
    expect(session.expiresAt).toBe(new Date(1_800_000_000 * 1000).toISOString())
    const checkoutRequest = requests[0]
    expect(checkoutRequest.url).toBe("https://api.stripe.com/v1/checkout/sessions")
    expect(checkoutRequest.headers.authorization).toBe("Bearer sk_test_super_secret")
    expect(checkoutRequest.headers["content-type"]).toBe("application/x-www-form-urlencoded")
    expect(checkoutRequest.body).toContain("line_items%5B0%5D%5Bprice%5D=price_1")
    expect(checkoutRequest.body).toContain("client_reference_id=idem-stripe")
    expect(checkoutRequest.body).not.toContain("card")

    const subscription = await provider.createSubscription({
      customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month", trialDays: 7,
    })
    expect(subscription).toMatchObject({id: "sub_test_1", status: "active", amount: 2000, currency: "EUR"})
    expect(requests[1].body).toContain("trial_period_days=7")

    const paid = await provider.payInvoice("in_test_1", {amount: 2400, currency: "EUR", invoiceId: "inv_1"})
    expect(paid).toMatchObject({id: "pi_test_1", status: "succeeded", amount: 2400})
    const refund = await provider.refund({paymentId: "pi_test_1", amount: 500, currency: "EUR", reason: "goodwill"})
    expect(refund).toMatchObject({id: "re_test_1", status: "succeeded", amount: 500})
    expect(await provider.retrieveInvoice("missing")).toBeNull()

    const failure = await expectPaymentsErrorAsync(() => provider.syncSubscription("broken"), PAYMENTS_ERRORS.PROVIDER_ERROR.code)
    expect(failure.details).toMatchObject({provider: "stripe", httpStatus: 500, method: "GET"})
    expect(JSON.stringify(failure.toJSON())).not.toContain("sk_test_super_secret")
    expect(failure.message).not.toContain("sk_test_super_secret")

    const unavailable = new StripePaymentProvider({
      apiKey: "sk_test_super_secret",
      transport: async () => { throw new Error("ECONNREFUSED") },
    })
    const offline = await expectPaymentsErrorAsync(
      () => unavailable.syncSubscription("sub_test_1"),
      PAYMENTS_ERRORS.PROVIDER_UNAVAILABLE.code,
    )
    expect(JSON.stringify(offline.toJSON())).not.toContain("sk_test_super_secret")

    await expectPaymentsErrorAsync(
      () => provider.createCheckoutSession({
        customerId: "cus_1", planKey: "pro", priceId: "price_1", amount: 2000, currency: "EUR", interval: "month",
        metadata: {cardNumber: "4242424242424242"},
      }),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
    expect(requests).toHaveLength(6)
  })

  it("verifies Stripe webhook signatures, timestamps and maps events", () => {
    const now = 1_767_225_600_000
    const secret = "whsec_test"
    const provider = new StripePaymentProvider({apiKey: "sk_test", webhookSecret: secret, clock: () => now})
    const payload = JSON.stringify({
      id: "evt_stripe_1",
      type: "invoice.paid",
      created: Math.floor(now / 1000),
      data: {
        object: {
          id: "in_stripe_1", subscription: "sub_stripe_1", amount_paid: 2400, currency: "eur", payment_intent: "pi_1",
        },
      },
    })
    const timestamp = Math.floor(now / 1000)
    const signature = `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${payload}`)}`
    const verified = provider.verifyWebhook({payload, signature})
    expect(verified.valid).toBe(true)
    expect(verified.event).toMatchObject({
      eventId: "evt_stripe_1",
      type: "invoice.paid",
      data: {invoiceId: "in_stripe_1", providerInvoiceId: "in_stripe_1", subscriptionId: "sub_stripe_1", amount: 2400, currency: "EUR"},
    })
    expect(provider.verifyWebhook({payload, signature: `t=${timestamp},v1=${"0".repeat(64)}`})).toMatchObject({valid: false, reason: "signature_mismatch"})
    const old = timestamp - 600
    const staleSignature = `t=${old},v1=${hmacHex(secret, `${old}.${payload}`)}`
    expect(provider.verifyWebhook({payload, signature: staleSignature})).toMatchObject({valid: false, reason: "timestamp_out_of_tolerance"})
    expect(provider.verifyWebhook({payload, signature: ""})).toMatchObject({valid: false, reason: "missing_signature"})

    const checkoutPayload = JSON.stringify({
      id: "evt_stripe_checkout", type: "checkout.session.completed", created: timestamp,
      data: {object: {id: "cs_stripe_1", subscription: "sub_stripe_1", amount_total: 2000, currency: "eur", payment_intent: "pi_1"}},
    })
    const checkoutSig = `t=${timestamp},v1=${hmacHex(secret, `${timestamp}.${checkoutPayload}`)}`
    expect(provider.verifyWebhook({payload: checkoutPayload, signature: checkoutSig}).event).toMatchObject({
      type: "checkout.completed",
      data: {sessionId: "cs_stripe_1", providerSubscriptionId: "sub_stripe_1", amount: 2000, currency: "EUR"},
    })
  })
})

describe("Paddle provider (offline, injected transport)", () => {
  it("fails closed without an API key", async () => {
    const provider = new PaddlePaymentProvider()
    await expectPaymentsErrorAsync(
      () => provider.createCheckoutSession({
        customerId: "cus_1", planKey: "pro", priceId: "pri_1", amount: 2000, currency: "EUR", interval: "month",
      }),
      PAYMENTS_ERRORS.SECRET_MISSING.code,
    )
    expect(provider.health().status).toBe("fail")
  })

  it("maps transactions, subscriptions, refunds and errors through its transport", async () => {
    const {requests, transport: http} = transport(request => {
      if (request.url.endsWith("/transactions") && request.method === "POST") {
        return {
          status: 200,
          body: {
            data: {
              id: "txn_1", status: "ready", checkout: {url: "https://pay.paddle.test/txn_1"},
              details: {totals: {total: 2000, currency_code: "EUR"}},
            },
          },
        }
      }
      if (request.url.endsWith("/subscriptions") && request.method === "POST") {
        return {
          status: 200,
          body: {
            data: {
              id: "sub_p1", customer_id: "cus_1", status: "active", currency_code: "EUR",
              custom_data: {planKey: "pro"},
              recurring_transaction_details: {totals: {total: 2000}},
            },
          },
        }
      }
      if (request.url.endsWith("/adjustments")) {
        return {
          status: 200,
          body: {data: {id: "adj_1", status: "approved", totals: {total: 500}, currency_code: "EUR"}},
        }
      }
      if (request.url.endsWith("/transactions/txn_broken")) {
        return {status: 400, body: {error: {code: "invalid_request"}}}
      }
      return {status: 200, body: {data: {id: "x"}}}
    })
    const provider = new PaddlePaymentProvider({apiKey: "pdl_test_secret", webhookSecret: "pdl_whsec", transport: http})
    const session = await provider.createCheckoutSession({
      customerId: "cus_1", planKey: "pro", priceId: "pri_1", amount: 2000, currency: "EUR", interval: "month",
      idempotencyKey: "paddle-idem", successUrl: "https://app.test/ok",
    })
    expect(session).toMatchObject({id: "txn_1", url: "https://pay.paddle.test/txn_1", status: "open", amount: 2000, currency: "EUR"})
    expect(requests[0].url).toBe("https://api.paddle.com/transactions")
    expect(requests[0].headers.authorization).toBe("Bearer pdl_test_secret")
    expect(requests[0].headers["paddle-version"]).toBe("1")
    expect(requests[0].body).toContain("pri_1")
    const subscription = await provider.createSubscription({
      customerId: "cus_1", planKey: "pro", priceId: "pri_1", amount: 2000, currency: "EUR", interval: "month", trialDays: 7,
    })
    expect(subscription).toMatchObject({id: "sub_p1", status: "active", amount: 2000, currency: "EUR"})
    const refund = await provider.refund({paymentId: "txn_1", amount: 500, currency: "EUR", reason: "goodwill"})
    expect(refund).toMatchObject({id: "adj_1", status: "succeeded", amount: 500})
    const error = await expectPaymentsErrorAsync(
      () => provider.retrieveCheckoutSession("txn_broken"),
      PAYMENTS_ERRORS.PROVIDER_ERROR.code,
    )
    expect(error.details).toMatchObject({provider: "paddle", httpStatus: 400})
    expect(JSON.stringify(error.toJSON())).not.toContain("pdl_test_secret")
    await expectPaymentsErrorAsync(
      () => provider.createCheckoutSession({
        customerId: "cus_1", planKey: "pro", priceId: "pri_1", amount: 2000, currency: "EUR", interval: "month",
        metadata: {cvv: "123"},
      }),
      PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN.code,
    )
  })

  it("verifies Paddle webhook signatures and maps events", () => {
    const now = 1_767_225_600_000
    const secret = "pdl_whsec"
    const provider = new PaddlePaymentProvider({apiKey: "pdl_test", webhookSecret: secret, clock: () => now})
    const timestamp = Math.floor(now / 1000)
    const payload = JSON.stringify({
      event_id: "evt_paddle_1",
      event_type: "transaction.completed",
      occurred_at: new Date(now).toISOString(),
      data: {
        id: "txn_1", subscription_id: "sub_p1",
        details: {totals: {total: 2000, currency_code: "EUR"}},
      },
    })
    const signature = `ts=${timestamp};h1=${hmacHex(secret, `${timestamp}:${payload}`)}`
    const verified = provider.verifyWebhook({payload, signature})
    expect(verified.valid).toBe(true)
    expect(verified.event).toMatchObject({
      eventId: "evt_paddle_1",
      type: "checkout.completed",
      data: {sessionId: "txn_1", providerSubscriptionId: "sub_p1", paymentId: "txn_1", amount: 2000, currency: "EUR"},
    })
    expect(provider.verifyWebhook({payload, signature: `ts=${timestamp};h1=${"0".repeat(64)}`})).toMatchObject({valid: false, reason: "signature_mismatch"})
    const stale = timestamp - 900
    expect(provider.verifyWebhook({
      payload,
      signature: `ts=${stale};h1=${hmacHex(secret, `${stale}:${payload}`)}`,
    })).toMatchObject({valid: false, reason: "timestamp_out_of_tolerance"})
  })
})

describe("provider factory", () => {
  it("uses fake by default and refuses custom providers without an injected instance", () => {
    const {kernel} = setupKernel()
    expect(kernel.provider).toBeInstanceOf(FakePaymentProvider)
    expect(kernel.provider.name).toBe("fake")
    const defaultProvider = createPaymentProvider(resolvePaymentsConfig({}), {PAYMENTS_API_KEY: "k", PAYMENTS_WEBHOOK_SECRET: "s"})
    expect(defaultProvider).toBeInstanceOf(FakePaymentProvider)
    const stripe = createPaymentProvider(resolvePaymentsConfig({provider: {name: "stripe"}}), {
      PAYMENTS_API_KEY: "sk_test", PAYMENTS_WEBHOOK_SECRET: "whsec",
    })
    expect(stripe).toBeInstanceOf(StripePaymentProvider)
    const paddle = createPaymentProvider(resolvePaymentsConfig({provider: {name: "paddle"}}), {
      PAYMENTS_API_KEY: "pdl_test", PAYMENTS_WEBHOOK_SECRET: "pdl_whsec",
    })
    expect(paddle).toBeInstanceOf(PaddlePaymentProvider)
    let thrown: any
    try {
      createPaymentProvider(resolvePaymentsConfig({provider: {name: "custom"}}), {})
    } catch (error) {
      thrown = error
    }
    expect(thrown?.code).toBe(PAYMENTS_ERRORS.PROVIDER_INVALID.code)
  })
})
