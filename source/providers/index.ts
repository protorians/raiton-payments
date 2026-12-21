import type {PaymentProvider, PaymentsModuleConfig} from "../types.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import {FakePaymentProvider} from "./fake.ts"
import {StripePaymentProvider} from "./stripe.ts"
import {PaddlePaymentProvider} from "./paddle.ts"
import type {HttpTransport} from "./http.ts"

export interface ProviderFactoryOptions {
  clock?: () => number
  transport?: HttpTransport
  apiKey?: string
  webhookSecret?: string
}

const PROVIDER_METHODS = [
  "createCheckoutSession", "retrieveCheckoutSession", "createSubscription", "updateSubscription",
  "cancelSubscription", "syncSubscription", "createInvoice", "retrieveInvoice", "payInvoice",
  "refund", "verifyWebhook",
] as const

/** Fail-closed provider validation: name the missing operations. */
export function validatePaymentProvider(provider: unknown): asserts provider is PaymentProvider {
  if (!provider || typeof provider !== "object") {
    throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_INVALID, {
      hint: "Fournissez un PaymentProvider valide (FakePaymentProvider par défaut).",
    })
  }
  const candidate = provider as Record<string, any>
  const missing: string[] = []
  if (typeof candidate.name !== "string" || !candidate.name) missing.push("name")
  if (typeof candidate.version !== "string" || !candidate.version) missing.push("version")
  for (const method of PROVIDER_METHODS) {
    if (typeof candidate[method] !== "function") missing.push(method)
  }
  if (missing.length) {
    throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_INVALID, {
      provider: typeof candidate.name === "string" ? candidate.name : "unknown",
      missing,
      hint: `Implémentez les opérations fournisseur manquantes: ${missing.join(", ")}.`,
    })
  }
}

/**
 * Resolve the configured payment provider. Fake is deterministic and offline.
 * Stripe and Paddle are only instantiated when explicitly configured and use
 * an injected transport whenever provided.
 */
export function createPaymentProvider(
  config: PaymentsModuleConfig,
  env: NodeJS.ProcessEnv = process.env,
  options: ProviderFactoryOptions = {},
): PaymentProvider {
  const apiKey = options.apiKey ?? env[config.secrets.apiKeyEnv]
  const webhookSecret = options.webhookSecret ?? env[config.secrets.webhookSecretEnv]
  const name = config.provider.name
  if (name === "fake") {
    return new FakePaymentProvider({
      ...(webhookSecret ? {webhookSecret} : {}),
      toleranceSeconds: config.provider.webhookToleranceSeconds,
      ...(options.clock ? {clock: options.clock} : {}),
    })
  }
  if (name === "stripe") {
    return new StripePaymentProvider({
      ...(apiKey ? {apiKey} : {}),
      ...(webhookSecret ? {webhookSecret} : {}),
      ...(config.provider.apiBaseUrl ? {apiBaseUrl: config.provider.apiBaseUrl} : {}),
      ...(options.transport ? {transport: options.transport} : {}),
      toleranceSeconds: config.provider.webhookToleranceSeconds,
      ...(options.clock ? {clock: options.clock} : {}),
    })
  }
  if (name === "paddle") {
    return new PaddlePaymentProvider({
      ...(apiKey ? {apiKey} : {}),
      ...(webhookSecret ? {webhookSecret} : {}),
      ...(config.provider.apiBaseUrl ? {apiBaseUrl: config.provider.apiBaseUrl} : {}),
      ...(options.transport ? {transport: options.transport} : {}),
      toleranceSeconds: config.provider.webhookToleranceSeconds,
      ...(options.clock ? {clock: options.clock} : {}),
    })
  }
  throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_INVALID, {
    provider: name,
    hint: "Passez une instance de provider via les options du kernel pour un fournisseur personnalisé.",
  })
}

export {FakePaymentProvider, StripePaymentProvider, PaddlePaymentProvider}
