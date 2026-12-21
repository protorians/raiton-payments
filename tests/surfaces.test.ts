import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {validateContract} from "raiton/contracts"
import * as C from "../source/cqrs/contracts.ts"
import {
  CheckoutBody,
  CheckoutSessionOutput,
  CreateInvoiceBody,
  CreatePlanBody,
  CreatePriceBody,
  HealthOutput,
  PAYMENTS_HTTP_CONTRACTS,
  PlanOutput,
  SubscribeBody,
  TaxQuoteBody,
  UpdatePlanBody,
  WebhookBody,
} from "../source/http/contracts.ts"
import {PaymentsController, requestContext, run} from "../source/controllers/payments.controller.ts"
import {PaymentsMcpServer, PAYMENTS_MCP_TOOLS} from "../source/mcp/server.ts"
import {PaymentsGraphQLResolver} from "../source/graphql/resolvers.ts"
import {
  CheckEntitlementHandler,
  CreateCheckoutHandler,
  CreateInvoiceHandler,
  CreatePlanHandler,
  PaymentsHealthHandler,
  ProcessDunningHandler,
  ReconcileWebhookHandler,
  SubscribeHandler,
  TaxQuoteHandler,
} from "../source/cqrs/handlers.ts"
import {PAYMENTS_STUDIO_RESOURCES} from "../source/studio/resources.ts"
import {PAYMENTS_AGENT_TOOLS, paymentsCheckoutTool, paymentsEntitlementTool, paymentsInvoiceTool, paymentsSubscribeTool} from "../source/agents/tools.ts"
import {PAYMENTS_JOBS, planPaymentsJobs} from "../source/jobs.ts"
import {CAPABILITIES, resolvePaymentsConfig} from "../source/config.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../source/errors.ts"
import {Entitled, PciSensitive, entitledFields, pciSensitiveFields} from "../source/decorators.ts"
import {context, seedPlan, setupKernel} from "./helpers.ts"

describe("schema-first contracts", () => {
  it("validates CQRS command and query payloads", () => {
    expect(C.CreatePlanCommand.validate({key: "pro", name: "Pro", entitlements: [{feature: "api", kind: "limit", limit: 10}]}).success).toBe(true)
    expect(C.CreatePlanCommand.validate({name: "Pro"}).success).toBe(false)
    expect(C.UpdatePlanCommand.validate({planId: "p1", name: "Pro 2"}).success).toBe(true)
    expect(C.CreatePriceCommand.validate({planKey: "pro", amount: 1000, interval: "month"}).success).toBe(true)
    expect(C.CreatePriceCommand.validate({planKey: "pro", interval: "month"}).success).toBe(false)
    expect(C.CreateCheckoutCommand.validate({planKey: "pro", idempotencyKey: "k"}).success).toBe(true)
    expect(C.CreateCheckoutCommand.validate({planKey: "pro"}).success).toBe(false)
    expect(C.SubscribeCommand.validate({planKey: "pro", trialDays: 14}).success).toBe(true)
    expect(C.UpgradeSubscriptionCommand.validate({subscriptionId: "s1", planKey: "enterprise"}).success).toBe(true)
    expect(C.DowngradeSubscriptionCommand.validate({subscriptionId: "s1", planKey: "starter"}).success).toBe(true)
    expect(C.CancelSubscriptionCommand.validate({subscriptionId: "s1", immediate: true}).success).toBe(true)
    expect(C.CheckEntitlementQuery.validate({feature: "api_calls"}).success).toBe(true)
    expect(C.CheckEntitlementQuery.validate({organizationId: "org"}).success).toBe(false)
    expect(C.GrantEntitlementCommand.validate({feature: "reports", kind: "limit", limit: 5}).success).toBe(true)
    expect(C.CreateInvoiceCommand.validate({
      customerId: "c1", lineItems: [{description: "Seat", quantity: 2, unitAmount: 500}],
    }).success).toBe(true)
    expect(C.CreateInvoiceCommand.validate({customerId: "c1", lineItems: [{description: "Seat"}]}).success).toBe(false)
    expect(C.PayInvoiceCommand.validate({invoiceId: "i1"}).success).toBe(true)
    expect(C.CreditInvoiceCommand.validate({invoiceId: "i1", amount: 100, reason: "gesture"}).success).toBe(true)
    expect(C.TaxQuoteQuery.validate({amount: 1000, jurisdiction: "FR"}).success).toBe(true)
    expect(C.ReconcileWebhookCommand.validate({payload: "{}"}).success).toBe(true)
    expect(C.PaymentsHealthQuery.validate({}).success).toBe(true)
  })

  it("validates REST bodies and outputs from the same schema-first contracts", async () => {
    expect((await validateContract(CreatePlanBody, {key: "pro", name: "Pro"})).success).toBe(true)
    expect((await validateContract(CreatePlanBody, {name: "Pro"})).success).toBe(false)
    expect((await validateContract(UpdatePlanBody, {status: "archived"})).success).toBe(true)
    expect((await validateContract(CreatePriceBody, {planKey: "pro", amount: 1000, interval: "month"})).success).toBe(true)
    expect((await validateContract(CheckoutBody, {planKey: "pro", idempotencyKey: "k"})).success).toBe(true)
    expect((await validateContract(CheckoutBody, {planKey: "pro"})).success).toBe(false)
    expect((await validateContract(SubscribeBody, {planKey: "pro"})).success).toBe(true)
    expect((await validateContract(CreateInvoiceBody, {
      customerId: "c1", lineItems: [{description: "Seat", unitAmount: 100}],
    })).success).toBe(true)
    expect((await validateContract(CreateInvoiceBody, {customerId: "c1", lineItems: []})).success).toBe(true)
    expect((await validateContract(CreateInvoiceBody, {lineItems: []})).success).toBe(false)
    expect((await validateContract(TaxQuoteBody, {amount: 100, jurisdiction: "FR"})).success).toBe(true)
    expect((await validateContract(TaxQuoteBody, {amount: 100})).success).toBe(false)
    expect((await validateContract(WebhookBody, {payload: "{}", signature: "t=1,v1=abc"})).success).toBe(true)
    expect((await validateContract(HealthOutput, {
      status: "healthy", adapter: "memory", adapterVersion: "0.1.0", provider: "fake", providerVersion: "0.1.0",
      capabilities: ["foundation"], pendingMigrations: [], checks: [],
    })).success).toBe(true)
  })

  it("declares the HTTP contract map with guarded scopes and a public webhook", () => {
    const paths = Object.values(PAYMENTS_HTTP_CONTRACTS).map(contract => `${contract.method} ${contract.path}`)
    expect(new Set(paths).size).toBe(paths.length)
    for (const contract of Object.values(PAYMENTS_HTTP_CONTRACTS)) {
      expect(contract.path.startsWith("/payments")).toBe(true)
      if (contract.public) expect(contract.scopes).toEqual([])
      else expect(contract.scopes.length).toBeGreaterThan(0)
    }
    expect(PAYMENTS_HTTP_CONTRACTS.health.public).toBe(true)
    expect(PAYMENTS_HTTP_CONTRACTS.providerWebhook.public).toBe(true)
    expect(PAYMENTS_HTTP_CONTRACTS.providerWebhook.path).toBe("/payments/webhooks/provider")
    expect(PAYMENTS_HTTP_CONTRACTS.createCheckout.scopes).toContain("payments:checkout")
    expect(PAYMENTS_HTTP_CONTRACTS.taxQuote.capability).toBe("taxes")
    expect(PAYMENTS_HTTP_CONTRACTS.createPlan.body).toBe(CreatePlanBody)
    expect(PAYMENTS_HTTP_CONTRACTS.providerWebhook.body).toBe(WebhookBody)
    expect(Object.keys(PAYMENTS_HTTP_CONTRACTS)).toEqual(expect.arrayContaining([
      "health", "createPlan", "listPlans", "createPrice", "createCheckout", "checkoutStatus",
      "providerWebhook", "subscribe", "upgradeSubscription", "downgradeSubscription", "cancelSubscription",
      "checkEntitlement", "listEntitlements", "grantEntitlement", "consumeEntitlement",
      "createInvoice", "payInvoice", "creditInvoice", "voidInvoice", "exportAccounting",
      "taxQuote", "processDunning", "listDunning", "reconcileExceptions", "detectDrift",
    ]))
  })

  it("registers a single handler per CQRS action", () => {
    for (const Handler of [
      CreatePlanHandler, CreateCheckoutHandler, SubscribeHandler, CheckEntitlementHandler,
      CreateInvoiceHandler, TaxQuoteHandler, ProcessDunningHandler, ReconcileWebhookHandler, PaymentsHealthHandler,
    ]) {
      expect(typeof new Handler().handle).toBe("function")
    }
    expect(Object.keys(C).length).toBeGreaterThan(25)
  })
})

describe("REST, GraphQL, MCP, agents and Studio surfaces", () => {
  it("exposes health, guarded routes, request context and a signature-verified webhook on the controller", async () => {
    const {kernel, provider} = setupKernel()
    const controller = new PaymentsController()
    const health = await controller.health() as any
    expect(health.status).toBe("healthy")
    expect(health.adapter).toBe("memory")
    for (const method of [
      "createPlan", "updatePlan", "listPlans", "createPrice", "createCheckout", "checkoutStatus",
      "providerWebhook", "subscribe", "upgrade", "downgrade", "cancelSubscription", "renewSubscription",
      "getSubscription", "listSubscriptions", "checkEntitlement", "listEntitlements", "grantEntitlement",
      "consumeEntitlement", "createInvoice", "payInvoice", "listInvoices", "getInvoice", "creditInvoice",
      "voidInvoice", "exportAccounting", "quoteTax", "processDunning", "listDunning", "reconcileExceptions",
      "detectDrift", "reconcileEvents",
    ]) {
      expect(typeof (PaymentsController.prototype as any)[method]).toBe("function")
    }
    const principal = {id: "user-1", attributes: {tenantId: "tenant-1", organizationId: "org-1"}} as any
    const req = {headers: {"x-correlation-id": "header-corr"}, state: {requestId: "req-1"}, query: {}}
    expect(requestContext(req, principal)).toMatchObject({
      actorId: "user-1", tenantId: "tenant-1", organizationId: "org-1", correlationId: "req-1", requestId: "req-1",
    })
    expect(requestContext({headers: {"x-tenant-id": "explicit-tenant"}}, principal)).toMatchObject({tenantId: "explicit-tenant"})

    const plan = await controller.createPlan(principal, {key: "pro", name: "Pro", entitlements: [{feature: "pro_features", kind: "boolean"}]}, req) as any
    expect(plan.key).toBe("pro")
    expect((await validateContract(PlanOutput, plan)).success).toBe(true)
    await controller.createPrice(principal, {planKey: "pro", amount: 2000, interval: "month"}, req)
    const session = await controller.createCheckout(principal, {
      planKey: "pro", customer: {email: "rest@example.test"}, idempotencyKey: "rest-1",
    }, req) as any
    expect(session.status).toBe("pending")
    expect((await validateContract(CheckoutSessionOutput, session)).success).toBe(true)
    expect((await controller.listPlans(principal, {query: {}})) as any[]).toHaveLength(1)
    expect(((await controller.checkoutStatus(principal, session.id, req)) as any).session.id).toBe(session.id)

    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    const forged = await controller.providerWebhook(
      {payload: hook.payload},
      {headers: {"x-payments-signature": "t=1,v1=deadbeef"}},
    ) as any
    expect(forged.error).toBe(true)
    expect(forged.code).toBe(PAYMENTS_ERRORS.WEBHOOK_INVALID.code)
    expect(forged.status).toBe(401)
    const processed = await controller.providerWebhook(
      {payload: hook.payload},
      {headers: {"x-payments-signature": hook.signature}, state: {requestId: "hook-1"}},
    ) as any
    expect(processed.status).toBe("processed")
    expect(processed.result.subscriptionId).toBeTruthy()

    const check = await controller.checkEntitlement(principal, {feature: "pro_features"}, req) as any
    expect(check.allowed).toBe(true)
    const audit = await kernel.audit.list(context(), {resourceType: "checkout"})
    expect(audit.some(entry => entry.actorId === "provider:webhook" && entry.correlationId === "hook-1")).toBe(true)

    const list = await controller.listSubscriptions(principal, req) as any
    expect(Array.isArray(list)).toBe(true)
    const subId = processed.result.subscriptionId as string
    const invoice = await controller.createInvoice(principal, {
      customerId: (await kernel.subscriptions.get(subId, context())).customerId,
      subscriptionId: subId,
      lineItems: [{description: "Monthly", quantity: 1, unitAmount: 2000}],
    }, req) as any
    const paid = await controller.payInvoice(principal, invoice.id, req) as any
    expect(paid.invoice.status).toBe("paid")
    expect(((await controller.getInvoice(principal, invoice.id, req)) as any).status).toBe("paid")
    const credited = await controller.creditInvoice(principal, invoice.id, {amount: 100, reason: "gesture"}, req) as any
    expect(credited.creditNote.amount).toBe(100)
    const tax = await controller.quoteTax(principal, {amount: 1000, jurisdiction: "FR"}, req) as any
    expect(tax.taxAmount).toBe(200)
    const exported = await controller.exportAccounting(principal, {query: {format: "json"}}) as any
    expect(exported.count).toBe(1)

    expect(() => controller.createPlan(null, {key: "x", name: "X"}, req)).toThrow(expect.objectContaining({
      code: PAYMENTS_ERRORS.PERMISSION_DENIED.code,
    }))
    const handled = await run(() => {
      throw new PaymentsError(PAYMENTS_ERRORS.INVOICE_NOT_FOUND, {invoiceId: "missing"})
    })
    expect(handled).toMatchObject({error: true, code: PAYMENTS_ERRORS.INVOICE_NOT_FOUND.code, status: 404})
  })

  it("exposes GraphQL fields and mutations delegating to the same services", async () => {
    const {kernel, provider} = setupKernel()
    await seedPlan(kernel, context(), {
      key: "pro", amount: 2000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const resolver = new PaymentsGraphQLResolver()
    const principal = {id: "gql-user", attributes: {}} as any
    const gqlCtx = {req: {headers: {"x-correlation-id": "gql-corr"}, state: {requestId: "gql-req"}}}
    expect(await resolver.plans(principal, gqlCtx)).toHaveLength(1)
    const session = await resolver.createCheckout(principal, "pro", "gql-idem", undefined, "gql@example.test", gqlCtx)
    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    await kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature}, context({actorId: "provider"}))
    const subscriptions = await kernel.subscriptions.list(context(), {})
    expect(subscriptions).toHaveLength(1)
    const subscription = await resolver.subscription(principal, subscriptions[0].id, gqlCtx)
    expect(subscription.id).toBe(subscriptions[0].id)
    const entitlement = await resolver.entitlement(principal, "pro_features", undefined, undefined, gqlCtx)
    expect(entitlement.allowed).toBe(true)
    const subscribed = await resolver.subscribe(principal, "pro", undefined, "gql-sub@example.test", 0, gqlCtx)
    expect(subscribed.status).toBe("active")
    const canceled = await resolver.cancelSubscription(principal, subscribed.id, true, gqlCtx)
    expect(canceled.status).toBe("canceled")
    const granted = await resolver.grantEntitlement(principal, "gql_feature", "limit", 5, "org-gql", "user-gql", gqlCtx)
    expect(granted.feature).toBe("gql_feature")
    expect(granted.limit).toBe(5)
    const invoice = await kernel.invoices.create({
      customerId: subscription.customerId,
      lineItems: [{description: "GQL", quantity: 1, unitAmount: 1000}],
    }, context())
    const paid = await resolver.payInvoice(principal, invoice.id, gqlCtx)
    expect(paid.invoice.status).toBe("paid")
    expect(await resolver.invoices(principal, subscription.customerId, gqlCtx)).toHaveLength(1)
    expect((await resolver.invoice(principal, invoice.id, gqlCtx)).number).toBe(invoice.number)
    const quote = await resolver.taxQuote(principal, 1000, "FR", "EUR", gqlCtx)
    expect(quote.total).toBe(1200)
    expect(() => resolver.plans(null, gqlCtx)).toThrow(expect.objectContaining({code: PAYMENTS_ERRORS.PERMISSION_DENIED.code}))
  })

  it("declares MCP tools with scopes and delegates to the kernel", async () => {
    expect(PAYMENTS_MCP_TOOLS.map(tool => ({name: tool.name, scope: tool.scope}))).toEqual([
      {name: "payments.checkout", scope: "payments:checkout"},
      {name: "payments.subscribe", scope: "payments:subscribe"},
      {name: "payments.entitlement", scope: "payments:entitlement:read"},
      {name: "payments.invoice", scope: "payments:invoice"},
    ])
    const {kernel, provider} = setupKernel()
    await seedPlan(kernel, context(), {
      key: "pro", amount: 2000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const server = new PaymentsMcpServer()
    const session = await server.checkout("mcp-idem", "pro", undefined, "mcp@example.test", undefined, "agent-1", undefined, "corr-mcp")
    expect(session.status).toBe("pending")
    const hook = provider.completeSession(session.providerSessionId, "succeeded")
    await kernel.checkout.handleWebhook({payload: hook.payload, signature: hook.signature}, context({actorId: "provider"}))
    const check = await server.entitlement("pro_features", undefined, undefined, "agent-1", undefined, "corr-mcp")
    expect(check.allowed).toBe(true)
    const subscription = await server.subscribe("pro", undefined, "mcp-sub@example.test", undefined, "create", undefined, "agent-1")
    expect(subscription.status).toBe("active")
    const canceled = await server.subscribe("pro", undefined, undefined, subscription.id, "cancel", undefined, "agent-1")
    expect(canceled.status).toBe("canceled")
    const invoice = await server.invoice("create", undefined, subscription.customerId, undefined, "Mission", 1500, "EUR", undefined, "agent-1")
    expect(invoice.total).toBe(1500)
    const listed = await server.invoice("list", undefined, subscription.customerId, undefined, undefined, undefined, undefined, undefined, "agent-1")
    expect(Array.isArray(listed)).toBe(true)
    const paid = await server.invoice("pay", invoice.id, undefined, undefined, undefined, undefined, undefined, undefined, "agent-1")
    expect(paid.invoice.status).toBe("paid")
    const credited = await server.invoice("credit", invoice.id, undefined, undefined, undefined, 500, undefined, "gesture", "agent-1")
    expect(credited.creditNote.amount).toBe(500)
  })

  it("exposes agent tools delegating to the kernel services", async () => {
    expect(PAYMENTS_AGENT_TOOLS.map(tool => ({name: tool.name, scopes: tool.scopes}))).toEqual([
      {name: "payments.checkout", scopes: ["payments:checkout"]},
      {name: "payments.subscribe", scopes: ["payments:subscribe"]},
      {name: "payments.entitlement", scopes: ["payments:entitlement:read"]},
      {name: "payments.invoice", scopes: ["payments:invoice"]},
    ])
    const {kernel} = setupKernel()
    await seedPlan(kernel, context(), {
      key: "pro", amount: 2000, entitlements: [{feature: "pro_features", kind: "boolean"}],
    })
    const aiCtx = {runId: "run-1", agent: "test-agent"}
    const session = await paymentsCheckoutTool.execute({
      planKey: "pro", email: "agent@example.test", idempotencyKey: "agent-idem", actorId: "agent-1",
    }, aiCtx)
    expect((session as any).status).toBe("pending")
    const subscription = await paymentsSubscribeTool.execute({
      planKey: "pro", email: "agent-sub@example.test", actorId: "agent-1",
    }, aiCtx) as any
    expect(subscription.status).toBe("active")
    const check = await paymentsEntitlementTool.execute({feature: "pro_features", actorId: "agent-1"}, aiCtx)
    expect((check as any).allowed).toBe(true)
    const invoice = await paymentsInvoiceTool.execute({
      action: "generate", subscriptionId: subscription.id, actorId: "agent-1",
    }, aiCtx) as any
    expect(invoice.number).toBeTruthy()
    const paid = await paymentsInvoiceTool.execute({action: "pay", invoiceId: invoice.id, actorId: "agent-1"}, aiCtx) as any
    expect(paid.invoice.status).toBe("paid")
  })

  it("generates Studio resources from the same contracts", () => {
    expect(PAYMENTS_STUDIO_RESOURCES.map(resource => resource.id)).toEqual([
      "payment-plans", "payment-checkout", "payment-subscriptions", "payment-entitlements",
      "payment-invoices", "payment-taxes", "payment-dunning", "payment-reconciliation", "payment-health",
    ])
    for (const resource of PAYMENTS_STUDIO_RESOURCES) {
      expect(CAPABILITIES).toContain(resource.capability as any)
      expect(Boolean(resource.list || resource.detail || resource.inspect) || resource.actions.length > 0).toBe(true)
      for (const action of resource.actions) {
        expect(typeof (action as any).name).toBe("string")
        expect((action as any).name.startsWith("payments.")).toBe(true)
      }
    }
    const invoiceResource = PAYMENTS_STUDIO_RESOURCES.find(resource => resource.id === "payment-invoices")!
    expect(invoiceResource.actions.length).toBe(5)
  })

  it("plans jobs filtered by capability with dedupe keys, retry and DLQ", () => {
    const all = planPaymentsJobs(resolvePaymentsConfig({capabilities: [...CAPABILITIES]}))
    expect(all.jobs.map(job => job.name)).toEqual([
      "payments.dunning.process", "payments.invoice.renew", "payments.provider.sync",
      "payments.webhook.process", "payments.cleanup",
    ])
    expect(all.outbox).toBe(true)
    expect(all.deadLetterQueue).toBe("payments-dlq")
    expect(new Set(all.queues).size).toBe(all.queues.length)
    for (const job of all.jobs) {
      expect(job.deduplicationKey).toContain("payments:")
      expect(job.retry.attempts).toBeGreaterThan(0)
      expect(typeof job.dlq).toBe("boolean")
      expect(job.timeoutMs).toBeGreaterThan(0)
    }
    expect(PAYMENTS_JOBS).toHaveLength(5)
    const checkoutOnly = planPaymentsJobs(resolvePaymentsConfig({capabilities: ["checkout"]}))
    expect(checkoutOnly.jobs.map(job => job.name)).toEqual(["payments.webhook.process", "payments.cleanup"])
    const withDunning = planPaymentsJobs(resolvePaymentsConfig({capabilities: ["checkout", "subscriptions", "dunning"]}))
    expect(withDunning.jobs.map(job => job.name)).toEqual(["payments.dunning.process", "payments.provider.sync", "payments.webhook.process", "payments.cleanup"])
  })

  it("exposes metadata decorators for PCI and entitlement fields", () => {
    class Sample {
      @PciSensitive({reason: "card-token"})
      cardToken?: string
      @Entitled("api_calls", {kind: "limit", limit: 10, organizationScoped: true})
      apiCalls?: number
    }
    expect(pciSensitiveFields(Sample).cardToken).toMatchObject({property: "cardToken", reason: "card-token"})
    expect(entitledFields(Sample).apiCalls).toMatchObject({
      feature: "api_calls", kind: "limit", limit: 10, organizationScoped: true,
    })
  })
})
