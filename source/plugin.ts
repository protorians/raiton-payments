import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig, type PluginScope} from "raiton/core"
import {
  loadModuleConfig,
  resolvePaymentsConfig,
  validateCapabilityComposition,
  validatePaymentsSecrets,
} from "./config.ts"
import {MemoryPaymentsAdapter} from "./adapters/memory.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "./errors.ts"
import {getPaymentsAdapter, getPaymentsKernel, PaymentsKernel, PaymentsRuntime, setPaymentsAdapter} from "./kernel.ts"
import type {
  PaymentProvider,
  PaymentsAdapter,
  PaymentsHealthCheck,
  PaymentsHealthReport,
  PaymentsHooks,
  PaymentsModuleConfigInput,
  TaxProvider,
} from "./types.ts"

let lastKernel: PaymentsKernel | null = getPaymentsKernel()
const configuredScopes = new WeakSet<object>()

async function generatedAdapter(config: ReturnType<typeof resolvePaymentsConfig>, project: Record<string, any>): Promise<PaymentsAdapter | undefined> {
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "payments", "persistence", orm, "adapter.ts"),
    path.join(config.persistence.directory, "payments", "persistence", orm, "adapter.ts"),
    path.join("source", "payments", "persistence", "adapter.ts"),
    path.join(config.persistence.directory, "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*PaymentsAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && typeof module.default.transaction === "function") return module.default as PaymentsAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) {
          throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        }
        const adapter = module[factoryName](db)
        if (adapter && typeof adapter.transaction === "function") return adapter as PaymentsAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez l'adaptateur ORM et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

async function moduleConfig(project: Record<string, any>): Promise<{input: PaymentsModuleConfigInput; payments: Record<string, any>; nested: Record<string, any>}> {
  const payments = (project.payments ?? {}) as Record<string, any>
  const nested = (payments.module ?? project.paymentsModule ?? {}) as Record<string, any>
  const adapter = payments.adapter
  if (adapter && typeof adapter === "object" && typeof adapter.transaction === "function") {
    setPaymentsAdapter(adapter as PaymentsAdapter)
  } else if (typeof adapter === "function") {
    setPaymentsAdapter(adapter as () => PaymentsAdapter)
  }
  let fileConfig: PaymentsModuleConfigInput | null = null
  try {
    fileConfig = await loadModuleConfig(process.cwd())
  } catch {
    fileConfig = null
  }
  return {input: {...(fileConfig ?? {}), ...nested} as PaymentsModuleConfigInput, payments, nested}
}

/**
 * Idempotent module plugin. It configures the payments runtime, resolves the
 * adapter and provider, publishes lifecycle events and exposes the scope
 * context. It creates no second router, scheduler or event bus.
 */
@Plugin({name: "raiton-payments"})
export class PaymentsPlugin {
  async setup(scope: PluginScope): Promise<void> {
    const scopeKey = scope as unknown as object
    if (configuredScopes.has(scopeKey)) return
    const project = RaitonConfig.toObject() as Record<string, any>
    const {input, payments, nested} = await moduleConfig(project)
    const config = resolvePaymentsConfig(input)
    validateCapabilityComposition(config)
    const enabled = Boolean(payments.enabled)
    if (enabled) validatePaymentsSecrets(config)
    const configuredAdapter = await generatedAdapter(config, project)
    if (!configuredAdapter && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new PaymentsError(PAYMENTS_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via payments.adapter / setPaymentsAdapter().",
      })
    }
    const adapter = configuredAdapter ?? getPaymentsAdapter()
    const hooks = (nested.hooks ?? payments.hooks ?? {}) as PaymentsHooks
    const provider = (nested.providerInstance ?? payments.providerInstance) as PaymentProvider | undefined
    const taxProvider = (nested.taxProvider ?? payments.taxProvider ?? null) as TaxProvider | null
    const now = nested.now ?? payments.now
    const kernel = new PaymentsKernel(config, adapter, {
      hooks,
      ...(provider ? {provider} : {}),
      taxProvider,
      ...(typeof now === "function" ? {now} : {}),
    })
    try {
      kernel.events.setHost((definition, payload, metadata) => EventBus.current.publish(definition, payload, metadata) as any)
    } catch {
      // The host event bus may not be configured outside a full Raiton app.
    }
    lastKernel = kernel
    PaymentsRuntime.use(kernel)

    if (typeof (scope as any).use === "function") {
      configuredScopes.add(scopeKey)
      ;(scope as any).use(async ({context, next}: any) => {
        context.state.paymentsModule = {
          name: "@raiton/payments",
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
          provider: kernel.provider.name,
        }
        return next()
      })
      scope.addHook("onStart", async () => {
        const current = lastKernel ?? kernel
        await current.publish(current.eventsModule.PaymentsStarted, {
          capabilities: current.config.capabilities,
          adapter: current.adapter.name,
          provider: current.provider.name,
        }, {})
      })
    }
  }
}

export async function paymentsHealth(
  kernel: PaymentsKernel | null = PaymentsRuntime.current ?? lastKernel,
  options: {workdir?: string} = {},
): Promise<PaymentsHealthReport> {
  if (!kernel) {
    const checks: PaymentsHealthCheck[] = [{
      name: "kernel",
      status: "fail",
      message: "Kernel non configuré",
      remediation: "Montez PaymentsPlugin ou appelez PaymentsRuntime.configure().",
    }]
    return {
      status: "unhealthy",
      adapter: "none",
      adapterVersion: "none",
      provider: "none",
      providerVersion: "none",
      capabilities: [],
      pendingMigrations: [],
      checks,
    }
  }
  return kernel.health(options.workdir ?? process.cwd())
}

export {MemoryPaymentsAdapter, setPaymentsAdapter}
