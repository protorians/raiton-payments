import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {PaymentsStarted} from "../source/events.ts"
import type {PublishedPaymentsEvent} from "../source/events.ts"
import {context, seedPlan, setupKernel} from "./helpers.ts"

describe("audit, events and optional hooks", () => {
  it("audits with actor, tenant, resource, decision, correlation and signature; sanitizes secrets and card data", async () => {
    const {kernel} = setupKernel()
    const evidence: any[] = []
    kernel.hooks.vault = {
      sign: () => "vault-sig-1",
      encrypt: value => `enc:${String(value)}`,
      decrypt: value => String(value).replace(/^enc:/, ""),
    }
    kernel.hooks.compliance = {
      evidence(entry) {
        evidence.push(entry)
      },
    }
    kernel.hooks.agents = {
      resources: () => [{id: "payments-overview", description: "Résumé paiements"}],
    }
    const ctx = context({actorId: "user-42", tenantId: "tenant-x", correlationId: "corr-77"})
    const audit = await kernel.recordAudit("subscription", "sub-1", "subscription.checked", "allowed", ctx, {
      apiKey: "super-secret-key",
      token: "bearer-token",
      cardNumber: "4242424242424242",
      cvv: "999",
      nested: {password: "p@ss", note: "visible"},
      note: "visible",
    })
    expect(audit.actorId).toBe("user-42")
    expect(audit.tenantId).toBe("tenant-x")
    expect(audit.resourceType).toBe("subscription")
    expect(audit.resourceId).toBe("sub-1")
    expect(audit.decision).toBe("allowed")
    expect(audit.correlationId).toBe("corr-77")
    expect(audit.metadata?.apiKey).toBe("[redacted]")
    expect(audit.metadata?.token).toBe("[redacted]")
    expect(audit.metadata?.cardNumber).toBe("[redacted]")
    expect(audit.metadata?.cvv).toBe("[redacted]")
    expect(audit.metadata?.note).toBe("visible")
    expect((audit.metadata?.nested as any).password).toBe("[redacted]")
    expect((audit.metadata?.nested as any).note).toBe("visible")
    expect(audit.metadata?.signature).toBe("vault-sig-1")
    expect(evidence).toHaveLength(1)
    expect(evidence[0]).toMatchObject({
      resourceType: "subscription", resourceId: "sub-1", action: "subscription.checked",
      decision: "allowed", actorId: "user-42", tenantId: "tenant-x", correlationId: "corr-77",
    })
    const listed = await kernel.audit.list(context({tenantId: "tenant-x"}), {resourceType: "subscription"})
    expect(listed).toHaveLength(1)

    const encrypted = await kernel.encryptValue("tax-id-123", ctx, "customer.taxId")
    expect(encrypted).toBe("enc:tax-id-123")
    expect(await kernel.decryptValue(encrypted, ctx, "customer.taxId")).toBe("tax-id-123")
    expect(kernel.hooks.agents?.resources?.()).toHaveLength(1)

    const failingKernel = setupKernel()
    failingKernel.kernel.hooks.compliance = {evidence() { throw new Error("compliance down") }}
    failingKernel.kernel.hooks.vault = {sign() { throw new Error("vault down") }}
    const fallback = await failingKernel.kernel.recordAudit("plan", "p1", "plan.checked", "ok", context(), {note: "x"})
    expect(fallback.metadata?.note).toBe("x")
    expect(fallback.metadata?.signature).toBeUndefined()
  })

  it("publishes typed, timestamped, attributed events without secrets and never fails on listener/host errors", async () => {
    const {kernel, clock} = setupKernel()
    const received: PublishedPaymentsEvent[] = []
    const host: Array<{name: string; payload: Record<string, unknown>}> = []
    const unsubscribe = kernel.events.on(event => {
      received.push(event)
    })
    kernel.events.setHost(async (definition, payload) => {
      host.push({name: definition.name, payload})
    })
    const ctx = context({actorId: "actor-9", correlationId: "corr-9"})
    await kernel.publish(PaymentsStarted, {
      capabilities: ["foundation"], adapter: "memory", provider: "fake",
      webhookSecret: "leak", cardNumber: "4242424242424242", cvv: "123",
    }, ctx)
    expect(received).toHaveLength(1)
    expect(received[0].name).toBe("payments.started")
    expect(received[0].occurredAt).toBe(new Date(clock.value).toISOString())
    expect(received[0].payload.webhookSecret).toBe("[redacted]")
    expect(received[0].payload.cardNumber).toBe("[redacted]")
    expect(received[0].payload.cvv).toBe("[redacted]")
    expect(received[0].payload.actorId).toBe("actor-9")
    expect(received[0].payload.correlationId).toBe("corr-9")
    expect(received[0].metadata.actorId).toBe("actor-9")
    expect(host).toHaveLength(1)
    expect(host[0].name).toBe("payments.started")

    unsubscribe()
    const failing = kernel.events.on(() => {
      throw new Error("consumer down")
    })
    kernel.events.setHost(async () => {
      throw new Error("bus down")
    })
    await kernel.publish(PaymentsStarted, {capabilities: [], adapter: "memory", provider: "fake"}, ctx)
    expect(received).toHaveLength(1)
    failing()
    expect(kernel.events.published().length).toBeGreaterThanOrEqual(2)
  })

  it("invokes notify, workflow, vault and compliance hooks on dunning exhaustion", async () => {
    const {kernel, provider, clock} = setupKernel({
      config: {
        dunning: {
          maxAttempts: 1,
          retryDelaysSeconds: [10],
          graceDays: 0,
          finalAction: "cancel",
          channel: "email",
        },
      },
    })
    const notified: any[] = []
    const workflows: any[] = []
    const evidence: any[] = []
    kernel.hooks.notify = {send(input) { notified.push(input) }}
    kernel.hooks.workflow = {start(input) { workflows.push(input) }}
    kernel.hooks.compliance = {evidence(entry) { evidence.push(entry) }}
    kernel.hooks.vault = {sign: value => `sig-${(value as any).action ?? "x"}`}
    const ctx = context()
    await seedPlan(kernel, ctx, {key: "pro", amount: 1000})
    const subscription = await kernel.subscriptions.create({
      planKey: "pro", customer: {email: "hooks@example.test"},
    }, ctx)
    provider.setFailureMode(true, "card_declined")
    await kernel.dunning.onPaymentFailure({subscriptionId: subscription.id, reason: "card_declined"}, ctx)
    clock.advance(11)
    const processed = await kernel.dunning.processDue(ctx)
    expect(processed).toHaveLength(1)
    expect(processed[0].status).toBe("failed")
    expect(notified).toHaveLength(1)
    expect(notified[0]).toMatchObject({channel: "email", template: "dunning.exhausted", recipient: "hooks@example.test"})
    expect(workflows).toHaveLength(1)
    expect(workflows[0]).toMatchObject({workflowName: "dunning-recovery"})
    expect(workflows[0].input.subscriptionId).toBe(subscription.id)
    expect(workflows[0].input.finalAction).toBe("cancel")
    expect(evidence.some(entry => entry.action === "dunning.exhausted" && entry.decision === "cancel")).toBe(true)
    const audits = await kernel.audit.list(ctx, {resourceType: "dunning"})
    expect(audits.some(audit => audit.metadata?.signature)).toBe(true)
  })
})
