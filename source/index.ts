/**
 * Public barrel for `@raiton/payments`.
 *
 * Payments and billing for the Raiton framework: checkout, subscriptions,
 * plans, entitlements, invoices, taxes, dunning and reconciliation. Card data
 * is never stored; PCI-DSS compliance is delegated to the payment provider.
 */
export const PACKAGE_NAME = "@raiton/payments"
export const PACKAGE_VERSION = "0.1.0-beta.1"

export * from "./types.ts"
export * from "./errors.ts"
export * from "./config.ts"
export * from "./kernel.ts"
export * from "./plugin.ts"
export * from "./decorators.ts"
export * from "./events.ts"
export * from "./adapters/memory.ts"
export * from "./providers/fake.ts"
export * from "./providers/stripe.ts"
export * from "./providers/paddle.ts"
export {createPaymentProvider, validatePaymentProvider, type ProviderFactoryOptions} from "./providers/index.ts"
export * from "./providers/security.ts"
export * from "./services/audit.ts"
export * from "./services/plans.ts"
export * from "./services/checkout.ts"
export * from "./services/subscriptions.ts"
export * from "./services/entitlements.ts"
export * from "./services/invoices.ts"
export * from "./services/taxes.ts"
export * from "./services/dunning.ts"
export * from "./services/reconciliation.ts"
export * from "./cqrs/contracts.ts"
export * from "./cqrs/handlers.ts"
export * from "./http/contracts.ts"
export * from "./controllers/payments.controller.ts"
export * from "./jobs.ts"
export * from "./mcp/server.ts"
export * from "./agents/tools.ts"
export * from "./studio/resources.ts"
export * from "./graphql/resolvers.ts"
export * from "./persistence/model.ts"
export * from "./persistence/generator.ts"
export * from "./cli/service.ts"
