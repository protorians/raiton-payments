import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {PaymentsRuntime} from "../kernel.ts"
import {requestContext} from "../controllers/payments.controller.ts"

function payments() {
  return PaymentsRuntime.require()
}

function principalId(principal: AuthPrincipal | null): string {
  if (!principal) {
    throw Object.assign(new Error("UNAUTHENTICATED"), {code: "PAYMENTS_PERMISSION_DENIED", status: 401})
  }
  return principal.id
}

/**
 * Optional GraphQL surface. Every field delegates to the same kernel service
 * and guards as REST, without duplicating business rules or tenant filters.
 */
@Hookable()
@Resolver("PaymentsQuery")
@Authenticate("jwt")
export class PaymentsGraphQLResolver {
  @Query("paymentPlans", {result: t.array(t.any())})
  plans(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return payments().plans.listPlans(requestContext(context, principal), {})
  }

  @Query("paymentSubscription", {result: t.any()})
  subscription(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("subscriptionId", t.string()) subscriptionId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().subscriptions.get(subscriptionId, requestContext(context, principal))
  }

  @Query("paymentEntitlement", {result: t.any()})
  entitlement(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("feature", t.string()) feature: string,
    @Arg("organizationId", t.optional(t.string())) organizationId: string | undefined,
    @Arg("userId", t.optional(t.string())) userId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().entitlements.check({
      feature,
      ...(organizationId ? {organizationId} : {}),
      ...(userId ? {userId} : {}),
    }, requestContext(context, principal))
  }

  @Query("paymentInvoices", {result: t.array(t.any())})
  invoices(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("customerId", t.optional(t.string())) customerId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().invoices.list(requestContext(context, principal), {
      ...(customerId ? {customerId} : {}),
    })
  }

  @Query("paymentInvoice", {result: t.any()})
  invoice(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("invoiceId", t.string()) invoiceId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().invoices.get(invoiceId, requestContext(context, principal))
  }

  @Query("paymentTaxQuote", {result: t.any()})
  taxQuote(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("amount", t.number()) amount: number,
    @Arg("jurisdiction", t.string()) jurisdiction: string,
    @Arg("currency", t.optional(t.string())) currency: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().taxes.quote({
      amount,
      jurisdiction,
      ...(currency ? {currency} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("createPaymentCheckout", {result: t.any()})
  createCheckout(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("planKey", t.string()) planKey: string,
    @Arg("idempotencyKey", t.string()) idempotencyKey: string,
    @Arg("customerId", t.optional(t.string())) customerId: string | undefined,
    @Arg("email", t.optional(t.string())) email: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().checkout.createSession({
      planKey,
      idempotencyKey,
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("subscribePayment", {result: t.any()})
  subscribe(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("planKey", t.string()) planKey: string,
    @Arg("customerId", t.optional(t.string())) customerId: string | undefined,
    @Arg("email", t.optional(t.string())) email: string | undefined,
    @Arg("trialDays", t.optional(t.number())) trialDays: number | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().subscriptions.create({
      planKey,
      ...(customerId ? {customerId} : {}),
      ...(!customerId && email ? {customer: {email}} : {}),
      ...(trialDays !== undefined ? {trialDays} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("cancelPaymentSubscription", {result: t.any()})
  cancelSubscription(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("subscriptionId", t.string()) subscriptionId: string,
    @Arg("immediate", t.optional(t.boolean())) immediate: boolean | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().subscriptions.cancel(subscriptionId, {
      ...(immediate !== undefined ? {immediate} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("grantPaymentEntitlement", {result: t.any()})
  grantEntitlement(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("feature", t.string()) feature: string,
    @Arg("kind", t.optional(t.string())) kind: string | undefined,
    @Arg("limit", t.optional(t.number())) limit: number | undefined,
    @Arg("organizationId", t.optional(t.string())) organizationId: string | undefined,
    @Arg("userId", t.optional(t.string())) userId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().entitlements.grant({
      feature,
      ...(kind ? {kind: kind as "boolean" | "limit"} : {}),
      ...(limit !== undefined ? {limit} : {}),
      ...(organizationId ? {organizationId} : {}),
      ...(userId ? {userId} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("payPaymentInvoice", {result: t.any()})
  payInvoice(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("invoiceId", t.string()) invoiceId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return payments().invoices.payInvoice(invoiceId, requestContext(context, principal))
  }
}
