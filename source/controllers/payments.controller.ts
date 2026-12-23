import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Get, HealthCheck, Hookable, Param, Patch, Post, Req} from "raiton/framework"
import {Input, Output} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {PaymentsRuntime} from "../kernel.ts"
import {paymentsHealth} from "../plugin.ts"
import {isPaymentsError, PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import type {PaymentsOperationContext} from "../types.ts"
import {
  CancelSubscriptionBody,
  ChangePlanBody,
  CheckoutBody,
  CheckoutSessionOutput,
  CheckoutStatusOutput,
  ConsumeEntitlementBody,
  CreateInvoiceBody,
  CreatePlanBody,
  CreatePriceBody,
  CreditInvoiceBody,
  EntitlementCheckBody,
  EntitlementCheckOutput,
  EntitlementOutput,
  ExportAccountingHttpQuery,
  GrantEntitlementBody,
  HealthOutput,
  InvoiceOutput,
  ListDunningHttpQuery,
  ListEntitlementsHttpQuery,
  ListInvoicesHttpQuery,
  ListPlansHttpQuery,
  ListSubscriptionsHttpQuery,
  PlanOutput,
  PriceOutput,
  ReconcileStatusHttpQuery,
  ReconciliationResultOutput,
  RenewSubscriptionBody,
  SubscribeBody,
  SubscriptionOutput,
  TaxQuoteBody,
  UpdatePlanBody,
  View,
  VoidInvoiceBody,
  WebhookBody,
} from "../http/contracts.ts"

function payments() {
  return PaymentsRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isPaymentsError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(error.details ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): PaymentsOperationContext {
  const attributes = (principal?.attributes ?? {}) as Record<string, any>
  const tenantHeader = header(req, "x-tenant-id") ?? header(req, "x-organization-id")
  const principalTenant = attributes.tenantId ?? attributes.organizationId ?? null
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? principalTenant ?? null,
    organizationId: header(req, "x-organization-id") ?? attributes.organizationId ?? null,
    userId: attributes.userId ?? null,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
    requestId: req?.state?.requestId ?? null,
    ip: req?.ip ?? header(req, "x-forwarded-for") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new PaymentsError(PAYMENTS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal!
}

@Hookable()
@Controllable("/payments")
export class PaymentsController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/payments"})
  @Output(HealthOutput)
  health() {
    return run(() => paymentsHealth())
  }

  // -------------------------------------------------------------------------
  // Plans & prices
  // -------------------------------------------------------------------------

  @Get("/plans")
  @Authenticate("jwt")
  @Scopes("payments:plan:read")
  @Input({query: ListPlansHttpQuery})
  @Output(View)
  listPlans(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().plans.listPlans(requestContext(req, principal), {
      ...(query.key ? {key: query.key} : {}),
      ...(query.status ? {status: query.status} : {}),
    }))
  }

  @Post("/plans")
  @Authenticate("jwt")
  @Scopes("payments:plan:write")
  @Input(CreatePlanBody)
  @Output(PlanOutput)
  createPlan(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().plans.createPlan(body, requestContext(req, principal)))
  }

  @Patch("/plans/:id")
  @Authenticate("jwt")
  @Scopes("payments:plan:write")
  @Input(UpdatePlanBody)
  @Output(PlanOutput)
  updatePlan(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().plans.updatePlan(id, body, requestContext(req, principal)))
  }

  @Post("/prices")
  @Authenticate("jwt")
  @Scopes("payments:plan:write")
  @Input(CreatePriceBody)
  @Output(PriceOutput)
  createPrice(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().plans.createPrice(body, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Checkout & webhooks
  // -------------------------------------------------------------------------

  @Post("/checkout")
  @Authenticate("jwt")
  @Scopes("payments:checkout")
  @Input(CheckoutBody)
  @Output(CheckoutSessionOutput)
  createCheckout(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().checkout.createSession(body, requestContext(req, principal)))
  }

  @Get("/checkout/:id/status")
  @Authenticate("jwt")
  @Scopes("payments:checkout:read")
  @Output(CheckoutStatusOutput)
  checkoutStatus(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().checkout.status(id, requestContext(req, principal)))
  }

  /**
   * Provider webhook: public route, fail-closed HMAC signature verification,
   * timestamp tolerance and event-id replay guard (no JWT).
   */
  @Post("/webhooks/provider")
  @Public()
  @Input(WebhookBody)
  @Output(ReconciliationResultOutput)
  providerWebhook(@Body() body: any, @Req() req: any) {
    const kernel = payments()
    const payload = body?.payload !== undefined
      ? (typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload))
      : JSON.stringify(body ?? {})
    const signature = header(req, "x-payments-signature")
      ?? header(req, "stripe-signature")
      ?? header(req, "paddle-signature")
      ?? body?.signature
      ?? null
    const timestamp = header(req, "x-payments-timestamp") ?? body?.timestamp ?? null
    const ctx = {...requestContext(req, null), actorId: "provider:webhook"}
    return run(() => kernel.reconciliation.handleWebhook({payload, signature, timestamp}, ctx))
  }

  // -------------------------------------------------------------------------
  // Subscriptions
  // -------------------------------------------------------------------------

  @Post("/subscriptions")
  @Authenticate("jwt")
  @Scopes("payments:subscribe")
  @Input(SubscribeBody)
  @Output(SubscriptionOutput)
  subscribe(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.create(body, requestContext(req, principal)))
  }

  @Post("/subscriptions/:id/upgrade")
  @Authenticate("jwt")
  @Scopes("payments:subscribe")
  @Input(ChangePlanBody)
  @Output(View)
  upgrade(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.changePlan(id, body, requestContext(req, principal)))
  }

  @Post("/subscriptions/:id/downgrade")
  @Authenticate("jwt")
  @Scopes("payments:subscribe")
  @Input(ChangePlanBody)
  @Output(View)
  downgrade(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.changePlan(id, body, requestContext(req, principal)))
  }

  @Post("/subscriptions/:id/cancel")
  @Authenticate("jwt")
  @Scopes("payments:subscribe")
  @Input(CancelSubscriptionBody)
  @Output(SubscriptionOutput)
  cancelSubscription(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.cancel(id, body, requestContext(req, principal)))
  }

  @Post("/subscriptions/:id/renew")
  @Authenticate("jwt")
  @Scopes("payments:subscribe")
  @Input(RenewSubscriptionBody)
  @Output(View)
  renewSubscription(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.renew(id, body ?? {}, requestContext(req, principal)))
  }

  @Get("/subscriptions/:id")
  @Authenticate("jwt")
  @Scopes("payments:subscribe:read")
  @Output(SubscriptionOutput)
  getSubscription(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().subscriptions.get(id, requestContext(req, principal)))
  }

  @Get("/subscriptions")
  @Authenticate("jwt")
  @Scopes("payments:subscribe:read")
  @Input({query: ListSubscriptionsHttpQuery})
  @Output(View)
  listSubscriptions(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().subscriptions.list(requestContext(req, principal), {
      ...(query.customerId ? {customerId: query.customerId} : {}),
      ...(query.status ? {status: query.status} : {}),
      ...(query.organizationId ? {organizationId: query.organizationId} : {}),
    }))
  }

  // -------------------------------------------------------------------------
  // Entitlements
  // -------------------------------------------------------------------------

  @Post("/entitlements/check")
  @Authenticate("jwt")
  @Scopes("payments:entitlement:read")
  @Input(EntitlementCheckBody)
  @Output(EntitlementCheckOutput)
  checkEntitlement(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().entitlements.check(body, requestContext(req, principal)))
  }

  @Get("/entitlements")
  @Authenticate("jwt")
  @Scopes("payments:entitlement:read")
  @Input({query: ListEntitlementsHttpQuery})
  @Output(View)
  listEntitlements(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().entitlements.list(requestContext(req, principal), {
      ...(query.feature ? {feature: query.feature} : {}),
      ...(query.organizationId ? {organizationId: query.organizationId} : {}),
      ...(query.userId ? {userId: query.userId} : {}),
      ...(query.subscriptionId ? {subscriptionId: query.subscriptionId} : {}),
      ...(query.customerId ? {customerId: query.customerId} : {}),
      ...(query.planKey ? {planKey: query.planKey} : {}),
      ...(query.status ? {status: query.status} : {}),
    }))
  }

  @Post("/entitlements/grant")
  @Authenticate("jwt")
  @Scopes("payments:entitlement:write")
  @Input(GrantEntitlementBody)
  @Output(EntitlementOutput)
  grantEntitlement(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().entitlements.grant(body, requestContext(req, principal)))
  }

  @Post("/entitlements/consume")
  @Authenticate("jwt")
  @Scopes("payments:entitlement:write")
  @Input(ConsumeEntitlementBody)
  @Output(View)
  consumeEntitlement(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().entitlements.consume(body, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Invoices & taxes
  // -------------------------------------------------------------------------

  @Post("/invoices")
  @Authenticate("jwt")
  @Scopes("payments:invoice")
  @Input(CreateInvoiceBody)
  @Output(InvoiceOutput)
  createInvoice(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().invoices.create(body, requestContext(req, principal)))
  }

  @Get("/invoices/export")
  @Authenticate("jwt")
  @Scopes("payments:invoice:read")
  @Input({query: ExportAccountingHttpQuery})
  @Output(View)
  exportAccounting(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().invoices.exportAccounting(query.format ?? "json", {
      ...(query.from ? {from: query.from} : {}),
      ...(query.to ? {to: query.to} : {}),
      ...(query.status ? {status: query.status} : {}),
    }, requestContext(req, principal)))
  }

  @Get("/invoices")
  @Authenticate("jwt")
  @Scopes("payments:invoice:read")
  @Input({query: ListInvoicesHttpQuery})
  @Output(View)
  listInvoices(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().invoices.list(requestContext(req, principal), {
      ...(query.customerId ? {customerId: query.customerId} : {}),
      ...(query.subscriptionId ? {subscriptionId: query.subscriptionId} : {}),
      ...(query.status ? {status: query.status} : {}),
      ...(query.overdue !== undefined ? {overdue: query.overdue === true || query.overdue === "true"} : {}),
    }))
  }

  @Get("/invoices/:id")
  @Authenticate("jwt")
  @Scopes("payments:invoice:read")
  @Output(InvoiceOutput)
  getInvoice(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().invoices.get(id, requestContext(req, principal)))
  }

  @Post("/invoices/:id/pay")
  @Authenticate("jwt")
  @Scopes("payments:invoice")
  @Output(View)
  payInvoice(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().invoices.payInvoice(id, requestContext(req, principal)))
  }

  @Post("/invoices/:id/credit")
  @Authenticate("jwt")
  @Scopes("payments:invoice")
  @Input(CreditInvoiceBody)
  @Output(View)
  creditInvoice(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().invoices.creditInvoice(id, {amount: body.amount, reason: body.reason}, requestContext(req, principal)))
  }

  @Post("/invoices/:id/void")
  @Authenticate("jwt")
  @Scopes("payments:invoice:write")
  @Input(VoidInvoiceBody)
  @Output(InvoiceOutput)
  voidInvoice(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => payments().invoices.voidInvoice(id, body.reason, requestContext(req, principal)))
  }

  @Post("/taxes/quote")
  @Authenticate("jwt")
  @Scopes("payments:tax:read")
  @Input(TaxQuoteBody)
  @Output(View)
  quoteTax(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().taxes.quote(body, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Dunning & reconciliation
  // -------------------------------------------------------------------------

  @Post("/dunning/process")
  @Authenticate("jwt")
  @Scopes("payments:dunning:write")
  @Output(View)
  processDunning(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().dunning.processDue(requestContext(req, principal)))
  }

  @Get("/dunning")
  @Authenticate("jwt")
  @Scopes("payments:dunning:read")
  @Input({query: ListDunningHttpQuery})
  @Output(View)
  listDunning(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().dunning.list(requestContext(req, principal), {
      ...(query.subscriptionId ? {subscriptionId: query.subscriptionId} : {}),
      ...(query.invoiceId ? {invoiceId: query.invoiceId} : {}),
      ...(query.status ? {status: query.status} : {}),
      ...(query.customerId ? {customerId: query.customerId} : {}),
    }))
  }

  @Get("/reconciliation/exceptions")
  @Authenticate("jwt")
  @Scopes("payments:reconcile:read")
  @Input({query: ReconcileStatusHttpQuery})
  @Output(View)
  reconcileExceptions(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const query = req?.query ?? {}
    return run(() => payments().reconciliation.listExceptions(requestContext(req, principal), {
      ...(query.status ? {status: query.status} : {}),
      ...(query.subscriptionId ? {subscriptionId: query.subscriptionId} : {}),
      ...(query.invoiceId ? {invoiceId: query.invoiceId} : {}),
    }))
  }

  @Get("/reconciliation/events")
  @Authenticate("jwt")
  @Scopes("payments:reconcile:read")
  @Output(View)
  reconcileEvents(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().reconciliation.listEvents(requestContext(req, principal), {}))
  }

  @Post("/reconciliation/detect-drift")
  @Authenticate("jwt")
  @Scopes("payments:reconcile:write")
  @Output(View)
  detectDrift(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => payments().reconciliation.detectDrift(requestContext(req, principal)))
  }
}
