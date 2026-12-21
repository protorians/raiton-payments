import "reflect-metadata"
import {MemoryPaymentsAdapter} from "../source/adapters/memory.ts"
import {createPaymentsKernel, PaymentsKernel, PaymentsRuntime} from "../source/kernel.ts"
import {FakePaymentProvider} from "../source/providers/fake.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../source/errors.ts"
import type {PaymentsModuleConfigInput, PaymentsOperationContext} from "../source/types.ts"

export const WEBHOOK_SECRET = "test-payments-webhook-secret"
process.env.PAYMENTS_API_KEY = "test-payments-api-key"
process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET

export const ALL_CAPABILITIES = [
  "foundation",
  "checkout",
  "subscriptions",
  "plans",
  "entitlements",
  "invoices",
  "taxes",
  "dunning",
] as const

export const TAX_RULES = [
  {jurisdiction: "FR", name: "TVA", rate: 0.2},
  {jurisdiction: "US-CA", name: "Sales tax", rate: 0.0825},
  {jurisdiction: "DE", name: "MwSt", rate: 0.19},
]

export interface TestClock {
  value: number
  now: () => number
  advance: (seconds: number) => void
}

export function createClock(start = Date.parse("2026-01-01T00:00:00.000Z")): TestClock {
  const clock: TestClock = {
    value: start,
    now: () => clock.value,
    advance: (seconds: number) => {
      clock.value += seconds * 1000
    },
  }
  return clock
}

export function context(overrides: PaymentsOperationContext = {}): PaymentsOperationContext {
  return {
    actorId: "actor-1",
    tenantId: null,
    correlationId: "corr-1",
    ...overrides,
  }
}

export interface SetupKernelOptions {
  config?: PaymentsModuleConfigInput
  adapter?: MemoryPaymentsAdapter
  clock?: TestClock
  provider?: FakePaymentProvider
}

export function setupKernel(options: SetupKernelOptions = {}): {
  kernel: PaymentsKernel
  adapter: MemoryPaymentsAdapter
  clock: TestClock
  provider: FakePaymentProvider
} {
  PaymentsRuntime.reset()
  const adapter = options.adapter ?? new MemoryPaymentsAdapter()
  const clock = options.clock ?? createClock()
  const provider = options.provider ?? new FakePaymentProvider({clock: clock.now, webhookSecret: WEBHOOK_SECRET})
  const base = {
    capabilities: [...ALL_CAPABILITIES],
    taxes: {rules: TAX_RULES},
  } satisfies PaymentsModuleConfigInput
  const input: PaymentsModuleConfigInput = {
    ...base,
    ...(options.config ?? {}),
    taxes: options.config?.taxes ?? base.taxes,
  }
  const kernel = createPaymentsKernel(input, {
    adapter,
    now: clock.now,
    validateSecrets: false,
    provider,
  })
  PaymentsRuntime.use(kernel)
  return {kernel, adapter, clock, provider}
}

export async function seedPlan(
  kernel: PaymentsKernel,
  ctx: PaymentsOperationContext = context(),
  options: {
    key?: string
    name?: string
    amount?: number
    currency?: string
    interval?: string
    trialDays?: number
    entitlements?: Array<{feature: string; kind?: "boolean" | "limit"; limit?: number | null}>
    createPrice?: boolean
  } = {},
) {
  const key = options.key ?? "pro"
  const plan = await kernel.plans.createPlan({
    key,
    name: options.name ?? key,
    entitlements: options.entitlements ?? [
      {feature: `${key}_features`, kind: "boolean"},
      {feature: "api_calls", kind: "limit", limit: 100},
    ],
  }, ctx)
  if (options.createPrice === false) return {plan, price: null}
  const price = await kernel.plans.createPrice({
    planKey: key,
    currency: options.currency ?? "EUR",
    amount: options.amount ?? 2000,
    interval: options.interval ?? "month",
    ...(options.trialDays !== undefined ? {trialDays: options.trialDays} : {}),
  }, ctx)
  return {plan, price}
}

export function expectPaymentsError(fn: () => unknown, code: string): PaymentsError {
  try {
    fn()
  } catch (error) {
    if (!(error instanceof PaymentsError)) throw error
    if (error.code !== code) {
      throw new Error(`Expected ${code}, got ${error.code}: ${error.message}`)
    }
    return error
  }
  throw new Error(`Expected ${code}`)
}

export async function expectPaymentsErrorAsync(fn: () => Promise<unknown>, code: string): Promise<PaymentsError> {
  try {
    await fn()
  } catch (error) {
    if (!(error instanceof PaymentsError)) throw error
    if (error.code !== code) {
      throw new Error(`Expected ${code}, got ${error.code}: ${error.message}`)
    }
    return error
  }
  throw new Error(`Expected ${code}`)
}

export {PAYMENTS_ERRORS}
