import "reflect-metadata"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import {PluginScope, RaitonConfig} from "raiton/core"
import {
  CAPABILITIES,
  CAPABILITY_DEFINITIONS,
  DEFAULT_PAYMENTS_CONFIG,
  PAYMENTS_CONFIG_FILE,
  capabilityCode,
  capabilityDefinition,
  loadModuleConfig,
  normalizeCapability,
  resolveCapabilities,
  resolvePaymentsConfig,
  validateCapabilityComposition,
  validatePaymentsSecrets,
  writeModuleConfig,
} from "../source/config.ts"
import {MemoryPaymentsAdapter, validatePaymentsAdapter} from "../source/adapters/memory.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../source/errors.ts"
import {createPaymentsKernel, PaymentsRuntime, setPaymentsAdapter} from "../source/kernel.ts"
import {PaymentsPlugin, paymentsHealth} from "../source/plugin.ts"
import {ALL_CAPABILITIES, WEBHOOK_SECRET, expectPaymentsError, expectPaymentsErrorAsync, setupKernel} from "./helpers.ts"

describe("capabilities and configuration", () => {
  it("declares all eight capabilities with code, dependencies, routes and surfaces", () => {
    expect(CAPABILITIES).toEqual([
      "foundation", "checkout", "subscriptions", "plans", "entitlements", "invoices", "taxes", "dunning",
    ])
    expect(CAPABILITY_DEFINITIONS).toHaveLength(8)
    for (const definition of CAPABILITY_DEFINITIONS) {
      expect(definition.code).toMatch(/^00[1-8]$/)
      expect(definition.label).toBeTruthy()
      expect(definition.summary).toBeTruthy()
      expect(Array.isArray(definition.routes)).toBe(true)
      expect(Array.isArray(definition.commands)).toBe(true)
      expect(Array.isArray(definition.mcpTools)).toBe(true)
      expect(Array.isArray(definition.events)).toBe(true)
    }
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "checkout")?.requires).toEqual(["foundation"])
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "subscriptions")?.requires).toEqual(["checkout"])
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "entitlements")?.requires).toEqual(["subscriptions"])
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "invoices")?.requires).toEqual(["subscriptions"])
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "taxes")?.requires).toEqual(["invoices"])
    expect(CAPABILITY_DEFINITIONS.find(definition => definition.id === "dunning")?.requires).toEqual(["subscriptions"])
    expect(DEFAULT_PAYMENTS_CONFIG.capabilities).toContain("foundation")
  })

  it("normalizes canonical names, 3-digit codes and aliases; foundation is always included", () => {
    expect(normalizeCapability("PAYMENT-LINKS")).toBe("checkout")
    expect(capabilityCode("abonnements")).toBe("003")
    expect(capabilityDefinition("tva").id).toBe("taxes")
    expect(resolveCapabilities(["checkout"])).toEqual(["foundation", "checkout"])
    expect(resolveCapabilities("002,004")).toEqual(["foundation", "checkout", "plans"])
    expect(resolveCapabilities(["paiement", "tarifs"])).toEqual(["foundation", "checkout", "plans"])
    expect(resolveCapabilities(["checkout", "abonnements", "droits"])).toEqual([
      "foundation", "checkout", "subscriptions", "entitlements",
    ])
    expect(resolveCapabilities(["checkout", "subscriptions", "invoices", "taxes", "8"])).toEqual([
      "foundation", "checkout", "subscriptions", "invoices", "taxes", "dunning",
    ])
  })

  it("refuses unknown capabilities and missing dependencies fail-closed", () => {
    expectPaymentsError(() => resolveCapabilities(["unknown"]), PAYMENTS_ERRORS.CAPABILITY_UNKNOWN.code)
    expectPaymentsError(() => resolveCapabilities(["subscriptions"]), PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectPaymentsError(() => resolveCapabilities(["entitlements"]), PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectPaymentsError(() => resolveCapabilities(["invoices"]), PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectPaymentsError(() => resolveCapabilities(["taxes"]), PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectPaymentsError(() => resolveCapabilities(["dunning"]), PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expect(resolveCapabilities(["plans"])).toEqual(["foundation", "plans"])
    expectPaymentsError(
      () => validateCapabilityComposition({...DEFAULT_PAYMENTS_CONFIG, capabilities: ["foundation", "taxes"]}),
      PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code,
    )
  })

  it("validates currencies, intervals, trials, dunning, taxes and quotas", () => {
    expect(resolvePaymentsConfig({}).capabilities).toEqual(["foundation", "checkout", "plans"])
    expect(resolvePaymentsConfig({currencies: ["eur", "usd"], defaultCurrency: "eur"}).currencies).toEqual(["EUR", "USD"])
    const invalid = [
      {currencies: ["EURO"]},
      {currencies: ["USD"], defaultCurrency: "EUR"},
      {intervals: ["hour"]},
      {trials: {maxDays: 10, defaultDays: 20}},
      {trials: {maxDays: -1}},
      {dunning: {maxAttempts: 0}},
      {dunning: {retryDelaysSeconds: []}},
      {dunning: {retryDelaysSeconds: [-5]}},
      {dunning: {graceDays: -1}},
      {dunning: {finalAction: "explode" as any}},
      {dunning: {channel: "sms" as any}},
      {invoices: {dueDays: 999}},
      {taxes: {rules: [{jurisdiction: "FR", name: "TVA", rate: 1.5}]}},
      {taxes: {rules: [{jurisdiction: "", name: "TVA", rate: 0.2}]}},
      {checkout: {sessionTtlSeconds: 10}},
      {provider: {name: "square" as any}},
      {quotas: {maxActiveSubscriptions: 0}},
      {quotas: {maxCheckoutSessionsPerTenant: -1}},
      {persistence: {dialect: "oracle" as any}},
      {secrets: {apiKeyEnv: ""}},
    ]
    for (const input of invalid) {
      expectPaymentsError(() => resolvePaymentsConfig(input as any), PAYMENTS_ERRORS.CONFIG_INVALID.code)
    }
  })

  it("validates secrets fail-closed with configurable env names", () => {
    const config = resolvePaymentsConfig({})
    const error = expectPaymentsError(() => validatePaymentsSecrets(config, {}), PAYMENTS_ERRORS.SECRET_MISSING.code)
    expect(error.details?.missing).toEqual(["PAYMENTS_API_KEY", "PAYMENTS_WEBHOOK_SECRET"])
    expect(() => validatePaymentsSecrets(config, {
      PAYMENTS_API_KEY: "k",
      PAYMENTS_WEBHOOK_SECRET: "s",
    })).not.toThrow()
    const custom = resolvePaymentsConfig({secrets: {apiKeyEnv: "CUSTOM_KEY", webhookSecretEnv: "CUSTOM_HOOK"}})
    expectPaymentsError(() => validatePaymentsSecrets(custom, {PAYMENTS_API_KEY: "k", PAYMENTS_WEBHOOK_SECRET: "s"}), PAYMENTS_ERRORS.SECRET_MISSING.code)
    expect(() => validatePaymentsSecrets(custom, {CUSTOM_KEY: "k", CUSTOM_HOOK: "s"})).not.toThrow()
  })

  it("loads and writes the config file with conflict protection", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-payments-config-"))
    try {
      expect(await loadModuleConfig(workdir)).toBeNull()
      const target = writeModuleConfig(workdir, {capabilities: ["foundation", "plans", "checkout"], multiTenant: false})
      expect(target.endsWith(PAYMENTS_CONFIG_FILE)).toBe(true)
      const loaded = await loadModuleConfig(workdir)
      expect(loaded?.capabilities).toEqual(["foundation", "plans", "checkout"])
      expectPaymentsError(
        () => writeModuleConfig(workdir, {capabilities: ["foundation"]}),
        PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code,
      )
      writeModuleConfig(workdir, {capabilities: ["foundation"]}, true)
      expect((await loadModuleConfig(workdir))?.capabilities).toEqual(["foundation"])
    } finally {
      fs.rmSync(workdir, {recursive: true, force: true})
    }
  })
})

describe("adapter, kernel and health", () => {
  it("validates the memory adapter and names missing operations on incomplete adapters", () => {
    expect(() => validatePaymentsAdapter(new MemoryPaymentsAdapter())).not.toThrow()
    try {
      validatePaymentsAdapter({
        name: "broken", version: "1", capabilities: [], transaction: async () => undefined,
        invoices: {findById: async () => null},
      })
      throw new Error("expected failure")
    } catch (error) {
      expect(error).toBeInstanceOf(PaymentsError)
      expect((error as PaymentsError).code).toBe(PAYMENTS_ERRORS.ADAPTER_INCOMPLETE.code)
      const missing = (error as PaymentsError).details?.missing as string[]
      expect(missing).toContain("invoices.findOne")
      expect(missing).toContain("customers.findById")
    }
    expectPaymentsError(() => validatePaymentsAdapter(null), PAYMENTS_ERRORS.ADAPTER_MISSING.code)
  })

  it("refuses adapters that do not support active capabilities and validates provider", () => {
    const adapter = new MemoryPaymentsAdapter()
    ;(adapter as any).capabilities = ["foundation", "checkout"]
    expectPaymentsError(
      () => createPaymentsKernel({capabilities: ["foundation", "checkout", "subscriptions"]}, {
        adapter, validateSecrets: false,
      }),
      PAYMENTS_ERRORS.ADAPTER_INCOMPLETE.code,
    )
    expectPaymentsError(
      () => createPaymentsKernel({capabilities: ["foundation"]}, {
        adapter: new MemoryPaymentsAdapter(), validateSecrets: false, provider: {name: "bad"} as any,
      }),
      PAYMENTS_ERRORS.PROVIDER_INVALID.code,
    )
    expectPaymentsError(
      () => createPaymentsKernel({capabilities: ["foundation"]}, {
        adapter: new MemoryPaymentsAdapter(), validateSecrets: true, env: {},
      }),
      PAYMENTS_ERRORS.SECRET_MISSING.code,
    )
    PaymentsRuntime.reset()
  })

  it("supports snapshot rollback inside memory transactions", async () => {
    const adapter = new MemoryPaymentsAdapter()
    await adapter.customers.create({tenantId: null, email: "a@example.test", name: "A", currency: "EUR"})
    await expect(adapter.transaction(async tx => {
      await tx.customers.create({tenantId: null, email: "b@example.test", name: "B", currency: "EUR"})
      expect(await tx.customers.count()).toBe(2)
      throw new Error("rollback")
    })).rejects.toThrow("rollback")
    expect(await adapter.customers.count()).toBe(1)
  })

  it("returns a healthy report on a healthy installation and an actionable report without kernel", async () => {
    const {kernel} = setupKernel()
    const health = await paymentsHealth(kernel)
    expect(health.status).toBe("healthy")
    expect(health.adapter).toBe("memory")
    expect(health.provider).toBe("fake")
    expect(health.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(health.pendingMigrations).toEqual([])
    expect(health.checks.find(check => check.name === "secret:PAYMENTS_WEBHOOK_SECRET")?.status).toBe("pass")
    expect(health.checks.find(check => check.name === "provider")?.status).toBe("pass")

    const missing = await paymentsHealth(null)
    expect(missing.status).toBe("unhealthy")
    expect(missing.checks[0].remediation).toContain("PaymentsPlugin")
  })

  it("reports pending migrations as degraded when an ORM is configured without a manifest", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-payments-health-"))
    try {
      const {kernel} = setupKernel({config: {persistence: {orm: "drizzle"}}})
      const health = await paymentsHealth(kernel, {workdir})
      expect(health.status).toBe("degraded")
      expect(health.pendingMigrations).toContain("drizzle:initial")
      const migrationCheck = health.checks.find(check => check.name === "migrations")
      expect(migrationCheck?.remediation).toContain("raiton payments generate")
    } finally {
      fs.rmSync(workdir, {recursive: true, force: true})
    }
  })
})

describe("PaymentsPlugin", () => {
  beforeEach(() => {
    PaymentsRuntime.reset()
    setPaymentsAdapter(null)
    RaitonConfig.reset()
  })
  afterEach(() => {
    PaymentsRuntime.reset()
    setPaymentsAdapter(null)
    RaitonConfig.reset()
    process.env.PAYMENTS_API_KEY = "test-payments-api-key"
    process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET
  })

  it("configures the runtime, adapter, provider and health report idempotently", async () => {
    const adapter = new MemoryPaymentsAdapter()
    ;(RaitonConfig.current as any).set("payments", {
      enabled: true,
      module: {capabilities: [...ALL_CAPABILITIES]},
    })
    setPaymentsAdapter(adapter)
    const scope = new PluginScope()
    await new PaymentsPlugin().setup(scope)
    const kernel = PaymentsRuntime.current!
    expect(kernel.adapter.name).toBe("memory")
    expect(kernel.provider.name).toBe("fake")
    const health = await paymentsHealth(kernel)
    expect(health.status).toBe("healthy")
    await new PaymentsPlugin().setup(scope)
    expect(PaymentsRuntime.current).toBe(kernel)
    expect(PaymentsRuntime.require().config.capabilities).toEqual([...ALL_CAPABILITIES])
  })

  it("refuses missing secrets when the module is enabled (fail-closed)", async () => {
    delete process.env.PAYMENTS_API_KEY
    ;(RaitonConfig.current as any).set("payments", {
      enabled: true,
      module: {capabilities: ["checkout"]},
    })
    await expectPaymentsErrorAsync(
      () => new PaymentsPlugin().setup(new PluginScope()),
      PAYMENTS_ERRORS.SECRET_MISSING.code,
    )
  })
})
