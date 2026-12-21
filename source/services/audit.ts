import * as eventsModule from "../events.ts"
import {redactSensitive} from "../providers/security.ts"
import type {Audit, PaymentsOperationContext} from "../types.ts"
import type {PaymentsKernel} from "../kernel.ts"

export interface AuditRecordInput {
  resourceType: string
  resourceId: string
  action: string
  decision: string
  actorId?: string | null
  tenantId?: string | null
  correlationId?: string | null
  metadata?: Record<string, unknown>
}

export interface AuditFilter {
  resourceType?: string
  resourceId?: string
  action?: string
  actorId?: string
  decision?: string
  limit?: number
}

/** Append-only audit trail used by services, CQRS, HTTP, MCP and the CLI. */
export class AuditService {
  constructor(private readonly kernel: PaymentsKernel) {}

  async record(input: AuditRecordInput, ctx: PaymentsOperationContext = {}): Promise<Audit> {
    let metadata = input.metadata ? redactSensitive(input.metadata) as Record<string, unknown> : undefined
    if (metadata && this.kernel.hooks.vault?.sign) {
      const signature = await this.kernel.signValue({
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        action: input.action,
        decision: input.decision,
        actorId: input.actorId ?? ctx.actorId ?? null,
        tenantId: input.tenantId !== undefined ? input.tenantId : ctx.tenantId ?? null,
        correlationId: input.correlationId ?? ctx.correlationId ?? ctx.requestId ?? null,
      })
      if (signature) metadata = {...metadata, signature}
    }
    const audit = await this.kernel.adapter.audits.create({
      tenantId: input.tenantId !== undefined ? input.tenantId : (ctx.tenantId ?? this.kernel.tenantOf(ctx)),
      actorId: input.actorId ?? ctx.actorId ?? null,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      action: input.action,
      decision: input.decision,
      correlationId: input.correlationId ?? ctx.correlationId ?? ctx.requestId ?? null,
      at: this.kernel.iso(),
      ...(metadata ? {metadata} : {}),
    })
    await this.kernel.publish(eventsModule.AuditRecorded, {
      auditId: audit.id,
      resourceType: audit.resourceType,
      resourceId: audit.resourceId,
      action: audit.action,
      decision: audit.decision,
    }, {
      ...ctx,
      ...(audit.tenantId !== undefined ? {tenantId: audit.tenantId} : {}),
    })
    if (this.kernel.hooks.compliance?.evidence) {
      try {
        await this.kernel.hooks.compliance.evidence({
          resourceType: audit.resourceType,
          resourceId: audit.resourceId,
          action: audit.action,
          decision: audit.decision,
          actorId: audit.actorId ?? null,
          tenantId: audit.tenantId ?? null,
          correlationId: audit.correlationId ?? null,
          metadata: audit.metadata,
        })
      } catch {
        // Compliance hook failures are observable by the host without corrupting the transition.
      }
    }
    return audit
  }

  async list(ctx: PaymentsOperationContext = {}, filter: AuditFilter = {}): Promise<Audit[]> {
    const tenant = ctx.tenantId ?? this.kernel.tenantOf(ctx)
    const audits = (await this.kernel.adapter.audits.findMany({
      tenantId: tenant as any,
      ...(filter.resourceType ? {resourceType: filter.resourceType} : {}),
      ...(filter.resourceId ? {resourceId: filter.resourceId} : {}),
      ...(filter.action ? {action: filter.action} : {}),
      ...(filter.actorId ? {actorId: filter.actorId} : {}),
      ...(filter.decision ? {decision: filter.decision} : {}),
    })).filter(audit => (audit.tenantId ?? null) === tenant)
      .sort((left, right) => left.at.localeCompare(right.at))
    if (filter.limit !== undefined) {
      const limit = Math.max(0, filter.limit)
      return audits.slice(Math.max(0, audits.length - limit))
    }
    return audits
  }
}
