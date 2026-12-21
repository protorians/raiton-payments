import "reflect-metadata"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import {
  PAYMENTS_CONFIG_FILE,
  PERSISTENCE_MANIFEST,
  configPath,
  resolvePaymentsConfig,
} from "../source/config.ts"
import {PAYMENTS_ERRORS} from "../source/errors.ts"
import {PaymentsCliService} from "../source/cli/service.ts"
import {PaymentsRuntime} from "../source/kernel.ts"
import {
  MANIFEST_FILE,
  checkAgainstManifest,
  planPersistence,
  readManifest,
  writePersistence,
} from "../source/persistence/generator.ts"

let workdir: string
let counter = 0

function makeWorkdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-payments-cli-"))
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({name: `fixture-${++counter}`, dependencies: {}}))
  return dir
}

beforeEach(() => {
  workdir = makeWorkdir()
})

afterEach(() => {
  PaymentsRuntime.reset()
  fs.rmSync(workdir, {recursive: true, force: true})
})

describe("persistence model and generator", () => {
  it("generates multi-dialect SQL and ORM skeletons for active capabilities only", () => {
    for (const dialect of ["postgres", "mysql", "sqlite"] as const) {
      const plan = planPersistence({
        orm: dialect === "mysql" ? "typeorm" : dialect === "sqlite" ? "kysely" : "drizzle",
        dialect,
        capabilities: ["foundation", "plans", "checkout"],
      })
      expect(plan.files["schema.sql"]).toContain("@raiton-payments-generated")
      expect(plan.files["schema.sql"]).toContain("CREATE TABLE")
      expect(plan.files["schema.sql"]).toContain("payments_plan")
      expect(plan.files["schema.sql"]).toContain("payments_checkout_session")
      expect(plan.files["schema.sql"]).not.toContain("payments_subscription")
      expect(plan.files["adapter.ts"]).toContain("createPaymentsAdapter")
      expect(plan.files["model.ts"]).toContain("export interface PlanRecord")
      expect(plan.files["schema.ts"]).toBeTruthy()
      expect(plan.entities.some(entity => entity.name === "Invoice")).toBe(false)
      expect(plan.entities.some(entity => entity.name === "Plan")).toBe(true)
      expect(plan.manifest.capabilities).toEqual(["foundation", "checkout", "plans"])
      for (const content of Object.values(plan.files)) {
        expect(content).not.toMatch(/card_number|cardNumber|\bcvv\b/i)
      }
      if (dialect === "postgres") {
        expect(plan.files["schema.sql"]).toContain('"amount" numeric')
        expect(plan.sql).toContain("jsonb")
      }
      if (dialect === "mysql") {
        expect(plan.files["schema.sql"]).toContain("`amount` decimal(19,4)")
        expect(plan.files["schema.sql"]).toContain("CREATE INDEX")
      }
      if (dialect === "sqlite") {
        expect(plan.files["schema.sql"]).toContain('"amount" numeric')
        expect(plan.files["schema.sql"]).toContain('"entitlements" text')
      }
    }
    for (const orm of ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"] as const) {
      const plan = planPersistence({
        orm,
        dialect: "postgres",
        capabilities: ["foundation", "checkout", "subscriptions", "plans", "entitlements", "invoices", "taxes", "dunning"],
      })
      expect(plan.entities.map(entity => entity.name)).toEqual(expect.arrayContaining([
        "Customer", "Plan", "Price", "CheckoutSession", "Subscription", "Entitlement",
        "Invoice", "Payment", "Refund", "DunningAttempt", "Audit", "ProviderEventRecord",
        "ReconciliationException", "TaxExemption", "IdempotencyRecord",
      ]))
      if (orm === "prisma") {
        expect(plan.files["schema.prisma"]).toContain("model Invoice")
        expect(plan.files["schema.prisma"]).toContain('@@map("payments_invoice")')
        expect(plan.files["schema.prisma"]).not.toContain("model Icon")
      } else {
        expect(plan.files["schema.ts"]).toContain("TABLES")
      }
    }
    const filtered = planPersistence({orm: "generic", dialect: "postgres", entities: ["Plan"]})
    expect(filtered.entities.map(entity => entity.name)).toEqual(["Plan"])
    let thrown: any
    try {
      planPersistence({orm: "generic", dialect: "postgres", capabilities: ["foundation", "plans"], entities: ["Unknown"]})
    } catch (error) {
      thrown = error
    }
    expect(thrown?.code).toBe(PAYMENTS_ERRORS.CONFIG_INVALID.code)
  })

  it("writes files, manifest and extension-safe conflicts", () => {
    const plan = planPersistence({
      orm: "generic", dialect: "postgres", directory: "source/database", tablePrefix: "payments_",
      capabilities: ["foundation", "plans", "checkout"],
    })
    const written = writePersistence(plan, workdir)
    expect(written.conflicts).toEqual([])
    expect(written.manifest).toBe(MANIFEST_FILE)
    for (const relative of written.applied) {
      expect(fs.existsSync(path.join(workdir, relative))).toBe(true)
    }
    const manifest = readManifest(workdir).manifest!
    expect(manifest.orm).toBe("generic")
    expect(manifest.entities.map(entity => entity.name)).toContain("Plan")
    expect(() => checkAgainstManifest(workdir, "generic")).not.toThrow()
    expect(() => checkAgainstManifest(workdir, "prisma")).toThrow()

    fs.writeFileSync(path.join(workdir, "source/database/model.ts"), "export const manual = true\n", "utf-8")
    const conflict = writePersistence(plan, workdir)
    expect(conflict.conflicts.some(item => item.path.endsWith("model.ts"))).toBe(true)
    const forced = writePersistence(plan, workdir, {force: true})
    expect(forced.conflicts).toEqual([])
    expect(fs.readFileSync(path.join(workdir, "source/database/model.ts"), "utf-8")).toContain("@raiton-payments-generated")
  })
})

describe("CLI", () => {
  it("initializes configuration, CLI manifest, persistence and dry-run without writes", async () => {
    const cli = new PaymentsCliService(workdir)
    const init = await cli.init({
      yes: true,
      capabilities: "plans,checkout",
      provider: "fake",
      orm: "drizzle",
      withPersistence: true,
    })
    expect(init.code).toBe(0)
    const config = JSON.parse(fs.readFileSync(path.join(workdir, PAYMENTS_CONFIG_FILE), "utf-8"))
    expect(config.capabilities).toEqual(["foundation", "checkout", "plans"])
    expect(config.provider.name).toBe("fake")
    expect(config.persistence.orm).toBe("drizzle")
    expect(fs.existsSync(path.join(workdir, "main.console.ts"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, PERSISTENCE_MANIFEST))).toBe(true)
    expect((init.data as any).files).toContain(PERSISTENCE_MANIFEST)
    expect((init.data as any).files).toContain(PAYMENTS_CONFIG_FILE)
    const schema = fs.readFileSync(path.join(workdir, "source/database/schema.sql"), "utf-8")
    expect(schema).toContain("payments_plan")
    expect(schema).not.toContain("payments_invoice")

    const second = await cli.init({capabilities: "checkout"})
    expect(second.code).toBe(2)
    expect((second.data as any).error).toBe(true)
    expect((second.data as any).code).toBe(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT.code)
    const forced = await cli.init({yes: true, capabilities: "plans,checkout"})
    expect(forced.code).toBe(0)
    expect(JSON.parse(fs.readFileSync(path.join(workdir, PAYMENTS_CONFIG_FILE), "utf-8")).capabilities)
      .toEqual(["foundation", "checkout", "plans"])

    const dryDir = makeWorkdir()
    try {
      const dryCli = new PaymentsCliService(dryDir)
      const dry = await dryCli.init({yes: true, capabilities: "plans,checkout", dryRun: true, withPersistence: true})
      expect(dry.code).toBe(0)
      expect((dry.data as any).dryRun).toBe(true)
      expect(configPath(dryDir)).toBeNull()
      expect(fs.existsSync(path.join(dryDir, "main.console.ts"))).toBe(false)
      expect(fs.existsSync(path.join(dryDir, PERSISTENCE_MANIFEST))).toBe(false)
    } finally {
      fs.rmSync(dryDir, {recursive: true, force: true})
    }
  })

  it("exposes capabilities and stable errors with exit codes 0/1/2", async () => {
    const cli = new PaymentsCliService(workdir)
    const init = await cli.init({yes: true, capabilities: "plans,checkout"})
    expect(init.code).toBe(0)
    const caps = await cli.capabilities({})
    expect(caps.code).toBe(0)
    const list = caps.data as any[]
    expect(list).toHaveLength(8)
    expect(list.map(entry => entry.code)).toEqual(["001", "002", "003", "004", "005", "006", "007", "008"])
    expect(list.find(entry => entry.id === "plans").enabled).toBe(true)
    expect(list.find(entry => entry.id === "subscriptions").enabled).toBe(false)
    expect(list.find(entry => entry.id === "subscriptions").requires).toEqual(["checkout"])

    const unknown = await cli.init({force: true, capabilities: "nope"})
    expect(unknown.code).toBe(2)
    expect((unknown.data as any).code).toBe(PAYMENTS_ERRORS.CAPABILITY_UNKNOWN.code)
    const missingDep = await cli.init({force: true, capabilities: "subscriptions"})
    expect(missingDep.code).toBe(2)
    expect((missingDep.data as any).code).toBe(PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY.code)
    const badProvider = await cli.init({force: true, capabilities: "checkout", provider: "square"})
    expect(badProvider.code).toBe(2)
    expect((badProvider.data as any).code).toBe(PAYMENTS_ERRORS.PROVIDER_INVALID.code)
    const planMissing = await cli.plan({})
    expect(planMissing.code).toBe(1)
    expect((planMissing.data as any).code).toBe("PLAN_KEY_REQUIRED")
    const invoiceMissing = await cli.subscribe({})
    expect(invoiceMissing.code).toBe(1)
    expect((invoiceMissing.data as any).code).toBe("PLAN_KEY_REQUIRED")
  })

  it("diagnoses pending migrations and generates persistence artifacts", async () => {
    const cli = new PaymentsCliService(workdir)
    const init = await cli.init({yes: true, capabilities: "plans,checkout,subscriptions", orm: "drizzle"})
    expect(init.code).toBe(0)
    const doctor = await cli.doctor({})
    expect(doctor.code).toBe(2)
    expect((doctor.data as any).status).toBe("degraded")
    expect((doctor.data as any).pendingMigrations).toContain("drizzle:initial")
    expect((doctor.data as any).checks.find((check: any) => check.name === "migrations").remediation).toContain("raiton payments generate")

    const generated = await cli.generate({orm: "drizzle", dialect: "postgres"})
    expect(generated.code).toBe(0)
    expect((generated.data as any).manifest).toBe(PERSISTENCE_MANIFEST)
    expect((generated.data as any).entities).toContain("Subscription")
    expect((generated.data as any).files.length).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(workdir, "source/database/schema.sql"))).toBe(true)
    const healthy = await cli.doctor({orm: "drizzle"})
    expect(healthy.code).toBe(0)
    expect((healthy.data as any).status).toBe("healthy")
    expect((healthy.data as any).pendingMigrations).toEqual([])
  })

  it("supports generate dry-run and refuses to overwrite unmarked files without --force", async () => {
    const cli = new PaymentsCliService(workdir)
    await cli.init({yes: true, capabilities: "plans,checkout", orm: "generic"})
    const dry = await cli.generate({orm: "generic", dialect: "sqlite", dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).dryRun).toBe(true)
    expect((dry.data as any).sql).toContain("CREATE TABLE")
    expect(fs.existsSync(path.join(workdir, "source/database/schema.sql"))).toBe(false)
    expect(fs.existsSync(path.join(workdir, PERSISTENCE_MANIFEST))).toBe(false)

    const written = await cli.generate({orm: "generic", dialect: "sqlite"})
    expect(written.code).toBe(0)
    const sqlPath = path.join(workdir, "source/database/schema.sql")
    expect(fs.readFileSync(sqlPath, "utf-8")).toContain("@raiton-payments-generated")
    const adapterPath = path.join(workdir, "source/database/adapter.ts")
    expect(fs.readFileSync(adapterPath, "utf-8")).toContain("createPaymentsAdapter")

    const modelPath = path.join(workdir, "source/database/model.ts")
    fs.writeFileSync(modelPath, "export const manual = true\n", "utf-8")
    const refused = await cli.generate({orm: "generic", dialect: "sqlite"})
    expect(refused.code).toBe(2)
    expect((refused.data as any).error).toBe(true)
    expect((refused.data as any).conflicts[0].path).toContain("model.ts")
    expect(fs.readFileSync(modelPath, "utf-8")).toBe("export const manual = true\n")
    const forced = await cli.generate({orm: "generic", dialect: "sqlite", force: true})
    expect(forced.code).toBe(0)
    expect(fs.readFileSync(modelPath, "utf-8")).toContain("@raiton-payments-generated")
  })

  it("creates and versions plans with prices from the CLI", async () => {
    const cli = new PaymentsCliService(workdir)
    await cli.init({yes: true, capabilities: "plans,checkout"})
    const created = await cli.plan({
      key: "pro",
      name: "Pro",
      entitlements: "pro_features:boolean,api_calls:limit:100",
      price: 2000,
      currency: "EUR",
      interval: "month",
    })
    expect(created.code).toBe(0)
    const plan = (created.data as any).plan
    expect(plan.key).toBe("pro")
    expect(plan.version).toBe(1)
    expect(plan.entitlements).toEqual([
      {feature: "pro_features", kind: "boolean", limit: null},
      {feature: "api_calls", kind: "limit", limit: 100},
    ])
    expect((created.data as any).price).toMatchObject({amount: 2000, currency: "EUR", interval: "month"})
    const updated = await cli.plan({
      key: "pro",
      name: "Pro Plus",
      entitlements: JSON.stringify([{feature: "pro_features", kind: "boolean"}, {feature: "api_calls", kind: "limit", limit: 500}]),
      price: 3000,
    })
    expect(updated.code).toBe(0)
    expect((updated.data as any).plan.version).toBe(2)
    expect((updated.data as any).plan.name).toBe("Pro Plus")
    expect((updated.data as any).price).toMatchObject({amount: 3000, planKey: "pro"})
  })

  it("synchronizes seeded billing data idempotently and detects drift", async () => {
    const cli = new PaymentsCliService(workdir)
    await cli.init({
      yes: true,
      capabilities: "checkout,subscriptions,plans,entitlements,invoices,taxes,dunning",
    })
    const seed = {
      plans: [{
        key: "pro", name: "Pro",
        entitlements: [{feature: "pro_features", kind: "boolean"}],
        prices: [{amount: 2000, currency: "EUR", interval: "month"}],
      }],
      customers: [{email: "sync@example.test", name: "Sync"}],
      subscriptions: [{customerEmail: "sync@example.test", planKey: "pro", idempotencyKey: "sync-sub-1"}],
      invoices: [{
        customerEmail: "sync@example.test",
        lineItems: [{description: "Setup", quantity: 1, unitAmount: 5000}],
        idempotencyKey: "sync-inv-1",
      }],
    }
    fs.writeFileSync(path.join(workdir, "sync.json"), JSON.stringify(seed), "utf-8")
    const first = await cli.sync({file: "sync.json"})
    expect(first.code).toBe(0)
    expect((first.data as any).seeded).toEqual({plans: 1, prices: 1, customers: 1, subscriptions: 1, invoices: 1})
    expect((first.data as any).counts).toMatchObject({customers: 1, subscriptions: 1, invoices: 1, entitlements: 1})
    expect((first.data as any).drift.exceptions).toBe(0)

    const second = await cli.sync({file: "sync.json"})
    expect(second.code).toBe(0)
    expect((second.data as any).seeded).toEqual({plans: 0, prices: 0, customers: 0, subscriptions: 0, invoices: 0})
    expect((second.data as any).counts).toMatchObject({customers: 1, subscriptions: 1, invoices: 1, entitlements: 1})
  })

  it("supports checkout, subscribe, invoice and dunning CLI commands", async () => {
    const cli = new PaymentsCliService(workdir)
    await cli.init({
      yes: true,
      capabilities: "checkout,subscriptions,plans,entitlements,invoices,taxes,dunning",
    })
    await cli.plan({key: "pro", name: "Pro", entitlements: "pro_features:boolean", price: 2000, currency: "EUR", interval: "month"})
    const checkout = await cli.checkout({plan: "pro", email: "cli-checkout@example.test", idempotencyKey: "cli-co-1"})
    expect(checkout.code).toBe(0)
    expect((checkout.data as any).session.status).toBe("pending")
    expect((checkout.data as any).checkoutUrl).toContain("checkout.fake.raiton.local")

    const subscribed = await cli.subscribe({plan: "pro", email: "cli-sub@example.test"})
    expect(subscribed.code).toBe(0)
    const subscription = (subscribed.data as any).subscription
    expect(subscription.status).toBe("active")
    expect(subscription.amount).toBe(2000)

    const invoiced = await cli.invoice({subscription: subscription.id})
    expect(invoiced.code).toBe(0)
    const invoice = (invoiced.data as any).invoice
    expect(invoice.status).toBe("open")
    expect(invoice.total).toBe(2000)
    const paid = await cli.invoice({invoice: invoice.id, pay: true})
    expect(paid.code).toBe(0)
    expect((paid.data as any).invoice.status).toBe("paid")

    const dunning = await cli.dunning({process: true})
    expect(dunning.code).toBe(0)
    expect((dunning.data as any).processed).toEqual([])
    const listed = await cli.dunning({})
    expect(listed.code).toBe(0)
    expect((listed.data as any).attempts).toEqual([])
  })
})
