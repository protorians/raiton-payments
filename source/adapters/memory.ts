import {randomUUID} from "node:crypto"
import {CAPABILITIES} from "../types.ts"
import type {
  Audit,
  BaseRecord,
  CapabilityId,
  CheckoutSession,
  Customer,
  DunningAttempt,
  Entitlement,
  IdempotencyRecord,
  Invoice,
  Payment,
  PaymentsAdapter,
  Plan,
  Price,
  ProviderEventRecord,
  ReconciliationException,
  Refund,
  Repository,
  RepositoryQuery,
  Subscription,
  TaxExemption,
} from "../types.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"

type Data<T extends BaseRecord> = Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

function matches<T extends BaseRecord>(record: T, where?: Partial<T>): boolean {
  if (!where) return true
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue
    const actual = (record as any)[key]
    if (expected && typeof expected === "object") {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return false
    } else if (actual !== expected) return false
  }
  return true
}

function compareRecords<T extends BaseRecord>(left: T, right: T, orderBy?: string): number {
  if (!orderBy) return 0
  const a = (left as any)[orderBy]
  const b = (right as any)[orderBy]
  if (a === b) return 0
  return a > b ? 1 : -1
}

export class MemoryRepository<T extends BaseRecord> implements Repository<T> {
  private readonly records = new Map<string, T>()

  async findById(id: string): Promise<T | null> {
    const record = this.records.get(id)
    return record ? clone(record) : null
  }

  async findOne(where: Partial<T>): Promise<T | null> {
    for (const record of this.records.values()) {
      if (matches(record, where)) return clone(record)
    }
    return null
  }

  async findMany(where?: Partial<T>, query: RepositoryQuery = {}): Promise<T[]> {
    let items = [...this.records.values()].filter(record => matches(record, where))
    if (query.orderBy) {
      const direction = query.order === "desc" ? -1 : 1
      items = items.sort((left, right) => direction * compareRecords(left, right, query.orderBy))
    }
    const offset = Math.max(0, query.offset ?? 0)
    const limit = query.limit === undefined ? items.length : Math.max(0, query.limit)
    return items.slice(offset, offset + limit).map(clone)
  }

  async count(where?: Partial<T>): Promise<number> {
    return [...this.records.values()].filter(record => matches(record, where)).length
  }

  async create(data: Data<T>): Promise<T> {
    const now = new Date().toISOString()
    const record = {
      ...clone(data),
      id: data.id ?? randomUUID(),
      createdAt: data.createdAt ?? now,
      updatedAt: data.updatedAt ?? now,
    } as T
    this.records.set(record.id, record)
    return clone(record)
  }

  async update(id: string, patch: Partial<T>): Promise<T | null> {
    const current = this.records.get(id)
    if (!current) return null
    const next = {
      ...current,
      ...clone(patch),
      id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    } as T
    this.records.set(id, next)
    return clone(next)
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id)
  }

  async clear(): Promise<void> {
    this.records.clear()
  }

  snapshot(): Map<string, T> {
    return new Map([...this.records].map(([id, record]) => [id, clone(record)]))
  }

  restore(snapshot: Map<string, T>): void {
    this.records.clear()
    for (const [id, record] of snapshot) this.records.set(id, clone(record))
  }
}

/**
 * Dependency-free adapter used for tests, examples and local development.
 * Every repository follows the same CRUD semantics as generated ORM adapters.
 */
export class MemoryPaymentsAdapter implements PaymentsAdapter {
  readonly name = "memory"
  readonly version = "0.1.0-beta.2"
  readonly capabilities: CapabilityId[] = [...CAPABILITIES]

  readonly customers = new MemoryRepository<Customer>()
  readonly plans = new MemoryRepository<Plan>()
  readonly prices = new MemoryRepository<Price>()
  readonly checkoutSessions = new MemoryRepository<CheckoutSession>()
  readonly subscriptions = new MemoryRepository<Subscription>()
  readonly entitlements = new MemoryRepository<Entitlement>()
  readonly invoices = new MemoryRepository<Invoice>()
  readonly payments = new MemoryRepository<Payment>()
  readonly refunds = new MemoryRepository<Refund>()
  readonly dunningAttempts = new MemoryRepository<DunningAttempt>()
  readonly audits = new MemoryRepository<Audit>()
  readonly idempotency = new MemoryRepository<IdempotencyRecord>()
  readonly providerEvents = new MemoryRepository<ProviderEventRecord>()
  readonly reconciliation = new MemoryRepository<ReconciliationException>()
  readonly taxExemptions = new MemoryRepository<TaxExemption>()

  private queue: Promise<unknown> = Promise.resolve()
  private depth = 0

  private repositories(): Array<MemoryRepository<any>> {
    return [
      this.customers, this.plans, this.prices, this.checkoutSessions, this.subscriptions,
      this.entitlements, this.invoices, this.payments, this.refunds, this.dunningAttempts,
      this.audits, this.idempotency, this.providerEvents, this.reconciliation, this.taxExemptions,
    ]
  }

  /**
   * Serialized transaction for the memory adapter. Snapshots are restored if
   * the callback throws; nested calls reuse the outer transaction so services
   * can compose atomically.
   */
  async transaction<T>(fn: (adapter: PaymentsAdapter) => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      this.depth += 1
      try {
        return await fn(this)
      } finally {
        this.depth -= 1
      }
    }
    const run = async (): Promise<T> => {
      const repositories = this.repositories()
      const snapshots = repositories.map(repository => repository.snapshot())
      this.depth = 1
      try {
        return await fn(this)
      } catch (error) {
        repositories.forEach((repository, index) => repository.restore(snapshots[index]))
        throw error
      } finally {
        this.depth = 0
      }
    }
    const next = this.queue.then(run, run)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }
}

const COLLECTIONS: Array<keyof Omit<PaymentsAdapter, "name" | "version" | "capabilities" | "transaction">> = [
  "customers", "plans", "prices", "checkoutSessions", "subscriptions", "entitlements",
  "invoices", "payments", "refunds", "dunningAttempts", "audits", "idempotency",
  "providerEvents", "reconciliation", "taxExemptions",
]

const REPOSITORY_METHODS = [
  "findById", "findOne", "findMany", "count", "create", "update", "delete",
] as const

/**
 * Fail-closed adapter validation: an incomplete adapter is refused before the
 * first request, and every missing operation is named.
 */
export function validatePaymentsAdapter(adapter: unknown): asserts adapter is PaymentsAdapter {
  if (!adapter || typeof adapter !== "object") {
    throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_MISSING, {
      hint: "Fournissez un adaptateur via payments.adapter, setPaymentsAdapter() ou MemoryPaymentsAdapter.",
    })
  }
  const candidate = adapter as Record<string, any>
  const missing: string[] = []
  if (typeof candidate.name !== "string" || !candidate.name) missing.push("name")
  if (typeof candidate.version !== "string" || !candidate.version) missing.push("version")
  if (!Array.isArray(candidate.capabilities)) missing.push("capabilities")
  if (typeof candidate.transaction !== "function") missing.push("transaction")
  for (const collection of COLLECTIONS) {
    if (!candidate[collection] || typeof candidate[collection] !== "object") {
      for (const method of REPOSITORY_METHODS) missing.push(`${collection}.${method}`)
      continue
    }
    for (const method of REPOSITORY_METHODS) {
      if (typeof candidate[collection][method] !== "function") {
        missing.push(`${collection}.${method}`)
      }
    }
  }
  if (missing.length) {
    throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_INCOMPLETE, {
      adapter: typeof candidate.name === "string" ? candidate.name : "unknown",
      missing,
      hint: `Implémentez les opérations manquantes: ${missing.join(", ")}.`,
    })
  }
}
