import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"
import {assertNoCardData} from "../providers/security.ts"
import type {Customer, PaymentsOperationContext} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"
import {requireString} from "./helpers.ts"

export interface CustomerInput {
  email?: string
  name?: string
  organizationId?: string | null
  userId?: string | null
  jurisdiction?: string | null
  taxId?: string | null
  metadata?: Record<string, unknown>
}

function sameTenant(recordTenant: string | null | undefined, tenant: string | null): boolean {
  return (recordTenant ?? null) === tenant
}

export async function resolveCustomer(
  kernel: PaymentsKernel,
  tenant: string | null,
  input: {customerId?: string; customer?: CustomerInput},
  defaultCurrency: string,
  ctx: PaymentsOperationContext,
  operation: string,
): Promise<Customer> {
  assertNoCardData(input, operation)
  const adapter = kernel.adapter
  if (input.customerId) {
    const existing = await adapter.customers.findById(input.customerId)
    if (!existing || !sameTenant(existing.tenantId, tenant)) {
      throw new PaymentsError(PAYMENTS_ERRORS.CUSTOMER_NOT_FOUND, {customerId: input.customerId})
    }
    return existing
  }
  if (!input.customer) {
    throw new PaymentsError(PAYMENTS_ERRORS.VALIDATION_FAILED, {
      field: "customerId",
      hint: "Fournissez customerId ou un objet customer {email, name}.",
    })
  }
  const email = requireString(input.customer.email, "customer.email")
  const name = typeof input.customer.name === "string" && input.customer.name.trim()
    ? input.customer.name.trim()
    : email
  const created = await adapter.customers.create({
    tenantId: tenant,
    email,
    name,
    organizationId: input.customer.organizationId ?? ctx.organizationId ?? null,
    userId: input.customer.userId ?? ctx.userId ?? null,
    currency: defaultCurrency,
    jurisdiction: input.customer.jurisdiction ? input.customer.jurisdiction.trim().toUpperCase() : null,
    taxId: input.customer.taxId ?? null,
    ...(input.customer.metadata ? {metadata: input.customer.metadata} : {}),
  })
  await kernel.recordAudit("customer", created.id, "customer.created", "created", ctx, {
    organizationId: created.organizationId ?? undefined,
  })
  return created
}
