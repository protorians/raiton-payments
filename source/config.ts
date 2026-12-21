import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_BY_CODE,
  CAPABILITY_DEFINITIONS,
  type BillingInterval,
  type CapabilityCode,
  type CapabilityId,
  type CapabilityInput,
  type PaymentsModuleConfig,
  type PaymentsModuleConfigInput,
} from "./types.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "./errors.ts"

export {CAPABILITIES, CAPABILITY_DEFINITIONS} from "./types.ts"

const DEPENDENCIES: Record<CapabilityId, CapabilityId[]> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, [...definition.requires]]),
) as Record<CapabilityId, CapabilityId[]>

const CAPABILITY_ALIASES: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.flatMap(definition => [
    [definition.id, definition.id],
    ...definition.aliases.map(alias => [alias.toLowerCase(), definition.id]),
  ]),
) as Record<string, CapabilityId>

export const PAYMENTS_CONFIG_FILE = "raiton-payments.config.json"
export const PERSISTENCE_MANIFEST = "raiton-payments.persistence.json"
export const MODULE_CONFIG_STEMS = [PAYMENTS_CONFIG_FILE, "raiton-payments.config.mjs", "raiton-payments.config.js"]

export const SUPPORTED_INTERVALS: readonly BillingInterval[] = ["day", "week", "month", "year"]
export const SUPPORTED_PROVIDERS = ["fake", "stripe", "paddle", "custom"] as const
export const SUPPORTED_DIALECTS = ["postgres", "mysql", "sqlite"] as const
export const SUPPORTED_ORMS = ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"] as const

export const DEFAULT_PAYMENTS_CONFIG: PaymentsModuleConfig = {
  capabilities: ["foundation", "plans", "checkout"],
  multiTenant: false,
  currencies: ["EUR", "USD", "GBP"],
  defaultCurrency: "EUR",
  intervals: ["day", "week", "month", "year"],
  trials: {maxDays: 90, defaultDays: 0},
  dunning: {
    maxAttempts: 4,
    retryDelaysSeconds: [24 * 60 * 60, 3 * 24 * 60 * 60, 7 * 24 * 60 * 60],
    graceDays: 7,
    finalAction: "cancel",
    channel: "email",
  },
  entitlements: {allowPastDue: false, allowCanceled: false, enforceLimits: true},
  invoices: {dueDays: 30},
  taxes: {rules: [], requireJurisdiction: false},
  checkout: {sessionTtlSeconds: 1800, webhookToleranceSeconds: 300, successUrl: null, cancelUrl: null},
  provider: {name: "fake", mode: "test", apiBaseUrl: null, webhookToleranceSeconds: 300},
  secrets: {apiKeyEnv: "PAYMENTS_API_KEY", webhookSecretEnv: "PAYMENTS_WEBHOOK_SECRET"},
  persistence: {
    orm: undefined,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "payments_",
    strategy: "row",
    manifest: PERSISTENCE_MANIFEST,
  },
  observability: {logLevel: "info", metrics: false, traces: false},
  quotas: {
    maxActiveSubscriptions: 10000,
    maxActiveSubscriptionsPerTenant: null,
    maxCheckoutSessions: 10000,
    maxCheckoutSessionsPerTenant: null,
  },
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Partial<T>): T {
  if (!patch) return {...base}
  const result: any = {...base}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (value && typeof value === "object" && !Array.isArray(value)
      && base[key] && typeof base[key] === "object" && !Array.isArray(base[key])) {
      result[key] = mergeDefined(base[key], value as any)
    } else {
      result[key] = value
    }
  }
  return result
}

/** Normalize a capability spelling (canonical name, 3-digit code or alias). */
export function normalizeCapability(value: CapabilityInput): CapabilityId {
  const raw = String(value).trim().toLowerCase().replace(/[\s_]+/g, "-")
  const canonical = CAPABILITY_ALIASES[raw]
  if (canonical) return canonical
  if (/^[0-9]{1,3}$/.test(raw)) {
    const legacy = CAPABILITY_BY_CODE[raw.padStart(3, "0") as CapabilityCode]
    if (legacy) return legacy.id
  }
  throw new PaymentsError(PAYMENTS_ERRORS.CAPABILITY_UNKNOWN, {
    capability: value,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): CapabilityCode {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!.code
}

/**
 * Resolve a capability list to canonical names in declaration order.
 * `foundation` is always included; missing dependencies are a configuration
 * error and are never silently inferred.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : []
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!selected.has(dependency)) {
        throw new PaymentsError(PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

export function capabilityDefinition(capability: CapabilityInput) {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!
}

function validateValues(config: PaymentsModuleConfig): void {
  const issues: Array<{field: string; message: string}> = []
  const issue = (field: string, message: string) => issues.push({field, message})

  if (!Array.isArray(config.currencies) || config.currencies.length === 0) {
    issue("currencies", "Au moins une devise est requise.")
  } else {
    for (const currency of config.currencies) {
      if (!/^[A-Z]{3}$/.test(currency)) issue("currencies", `Devise invalide "${currency}" (format ISO 4217 attendu).`)
    }
    if (!config.currencies.includes(config.defaultCurrency)) {
      issue("defaultCurrency", "La devise par défaut doit figurer dans currencies.")
    }
  }
  if (!Array.isArray(config.intervals) || config.intervals.length === 0) {
    issue("intervals", "Au moins un intervalle est requis.")
  } else {
    for (const interval of config.intervals) {
      if (!SUPPORTED_INTERVALS.includes(interval)) {
        issue("intervals", `Intervalle invalide "${interval}" (jour, semaine, mois ou année).`)
      }
    }
  }
  if (!Number.isInteger(config.trials.maxDays) || config.trials.maxDays < 0 || config.trials.maxDays > 365) {
    issue("trials.maxDays", "Doit être un entier entre 0 et 365.")
  }
  if (!Number.isInteger(config.trials.defaultDays) || config.trials.defaultDays < 0) {
    issue("trials.defaultDays", "Doit être un entier positif ou nul.")
  } else if (config.trials.defaultDays > config.trials.maxDays) {
    issue("trials.defaultDays", "Doit être inférieur ou égal à trials.maxDays.")
  }
  if (!Number.isInteger(config.dunning.maxAttempts) || config.dunning.maxAttempts < 1 || config.dunning.maxAttempts > 20) {
    issue("dunning.maxAttempts", "Doit être un entier entre 1 et 20.")
  }
  if (!Array.isArray(config.dunning.retryDelaysSeconds) || config.dunning.retryDelaysSeconds.length === 0) {
    issue("dunning.retryDelaysSeconds", "Au moins un délai de relance est requis.")
  } else {
    if (config.dunning.retryDelaysSeconds.length > 20) {
      issue("dunning.retryDelaysSeconds", "Au plus 20 délais sont autorisés.")
    }
    for (const delay of config.dunning.retryDelaysSeconds) {
      if (!Number.isFinite(delay) || delay <= 0 || delay > 365 * 24 * 60 * 60) {
        issue("dunning.retryDelaysSeconds", "Chaque délai doit être un nombre de secondes positif (max 365 jours).")
      }
    }
  }
  if (!Number.isInteger(config.dunning.graceDays) || config.dunning.graceDays < 0 || config.dunning.graceDays > 365) {
    issue("dunning.graceDays", "Doit être un entier entre 0 et 365.")
  }
  if (!["cancel", "suspend", "terminate", "unpaid"].includes(config.dunning.finalAction)) {
    issue("dunning.finalAction", "Valeur attendue: cancel, suspend, terminate ou unpaid.")
  }
  if (!["email", "in_app", "webhook"].includes(config.dunning.channel)) {
    issue("dunning.channel", "Valeur attendue: email, in_app ou webhook.")
  }
  if (!Number.isInteger(config.invoices.dueDays) || config.invoices.dueDays < 0 || config.invoices.dueDays > 365) {
    issue("invoices.dueDays", "Doit être un entier entre 0 et 365.")
  }
  if (!Array.isArray(config.taxes.rules)) {
    issue("taxes.rules", "Doit être une liste de règles fiscales.")
  } else {
    const seen = new Set<string>()
    for (const rule of config.taxes.rules) {
      const jurisdiction = typeof rule.jurisdiction === "string" ? rule.jurisdiction.trim().toUpperCase() : ""
      if (!jurisdiction) issue("taxes.rules", "Chaque règle doit déclarer une juridiction.")
      if (seen.has(jurisdiction)) issue("taxes.rules", `Juridiction dupliquée "${jurisdiction}".`)
      seen.add(jurisdiction)
      if (!rule.name || typeof rule.name !== "string") issue("taxes.rules", "Chaque règle doit déclarer un nom.")
      if (!Number.isFinite(rule.rate) || rule.rate < 0 || rule.rate > 1) {
        issue("taxes.rules", `Taux invalide pour "${jurisdiction || "?"}" (décimal entre 0 et 1 attendu).`)
      }
    }
  }
  if (!Number.isFinite(config.checkout.sessionTtlSeconds) || config.checkout.sessionTtlSeconds < 60 || config.checkout.sessionTtlSeconds > 86_400) {
    issue("checkout.sessionTtlSeconds", "Doit être un nombre entre 60 et 86400.")
  }
  if (!Number.isFinite(config.checkout.webhookToleranceSeconds) || config.checkout.webhookToleranceSeconds < 1 || config.checkout.webhookToleranceSeconds > 3600) {
    issue("checkout.webhookToleranceSeconds", "Doit être un nombre entre 1 et 3600.")
  }
  if (!SUPPORTED_PROVIDERS.includes(config.provider.name as any)) {
    issue("provider.name", `Valeur attendue: ${SUPPORTED_PROVIDERS.join(", ")}.`)
  }
  if (!["test", "live"].includes(config.provider.mode)) {
    issue("provider.mode", "Valeur attendue: test ou live.")
  }
  if (!Number.isFinite(config.provider.webhookToleranceSeconds) || config.provider.webhookToleranceSeconds < 1 || config.provider.webhookToleranceSeconds > 3600) {
    issue("provider.webhookToleranceSeconds", "Doit être un nombre entre 1 et 3600.")
  }
  if (!config.secrets.apiKeyEnv || typeof config.secrets.apiKeyEnv !== "string") {
    issue("secrets.apiKeyEnv", "Le nom de la variable d'environnement est requis.")
  }
  if (!config.secrets.webhookSecretEnv || typeof config.secrets.webhookSecretEnv !== "string") {
    issue("secrets.webhookSecretEnv", "Le nom de la variable d'environnement est requis.")
  }
  if (!SUPPORTED_DIALECTS.includes(config.persistence.dialect as any)) {
    issue("persistence.dialect", "Valeur attendue: postgres, mysql ou sqlite.")
  }
  if (!["row", "schema", "database"].includes(config.persistence.strategy)) {
    issue("persistence.strategy", "Valeur attendue: row, schema ou database.")
  }
  if (config.persistence.orm !== undefined && config.persistence.orm !== null
    && !SUPPORTED_ORMS.includes(config.persistence.orm as any)) {
    issue("persistence.orm", `Valeur attendue: ${SUPPORTED_ORMS.join(", ")}.`)
  }
  if (!config.persistence.directory || typeof config.persistence.directory !== "string") {
    issue("persistence.directory", "Le répertoire de persistance est requis.")
  }
  if (!config.persistence.manifest || typeof config.persistence.manifest !== "string") {
    issue("persistence.manifest", "Le fichier manifeste est requis.")
  }
  if (!["debug", "info", "warn", "error", "silent"].includes(config.observability.logLevel)) {
    issue("observability.logLevel", "Valeur attendue: debug, info, warn, error ou silent.")
  }
  for (const field of ["maxActiveSubscriptions", "maxCheckoutSessions"] as const) {
    if (!Number.isInteger(config.quotas[field]) || config.quotas[field] < 1) {
      issue(`quotas.${field}`, "Doit être un entier positif.")
    }
  }
  for (const field of ["maxActiveSubscriptionsPerTenant", "maxCheckoutSessionsPerTenant"] as const) {
    const value = config.quotas[field]
    if (value !== null && (!Number.isInteger(value) || value < 1)) {
      issue(`quotas.${field}`, "Doit être un entier positif ou null.")
    }
  }
  if (typeof config.multiTenant !== "boolean") {
    issue("multiTenant", "Doit être un booléen.")
  }
  if (typeof config.taxes.requireJurisdiction !== "boolean") {
    issue("taxes.requireJurisdiction", "Doit être un booléen.")
  }
  if (issues.length) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {
      issues,
      hint: `Corrigez les champs signalés dans ${PAYMENTS_CONFIG_FILE}.`,
    })
  }
}

export function resolvePaymentsConfig(input: PaymentsModuleConfigInput = {}): PaymentsModuleConfig {
  const rawCapabilities = input.capabilities ?? DEFAULT_PAYMENTS_CONFIG.capabilities
  const capabilities = resolveCapabilities(rawCapabilities as CapabilityInput[] | string)
  const currencies = (input.currencies ?? DEFAULT_PAYMENTS_CONFIG.currencies)
    .map(currency => String(currency).trim().toUpperCase())
  const intervals = (input.intervals ?? DEFAULT_PAYMENTS_CONFIG.intervals)
    .map(interval => String(interval).trim().toLowerCase() as BillingInterval)
  const config: PaymentsModuleConfig = {
    capabilities,
    multiTenant: input.multiTenant ?? DEFAULT_PAYMENTS_CONFIG.multiTenant,
    currencies: [...new Set(currencies)],
    defaultCurrency: String(input.defaultCurrency ?? DEFAULT_PAYMENTS_CONFIG.defaultCurrency).trim().toUpperCase(),
    intervals: [...new Set(intervals)],
    trials: mergeDefined(DEFAULT_PAYMENTS_CONFIG.trials, input.trials),
    dunning: mergeDefined(DEFAULT_PAYMENTS_CONFIG.dunning, input.dunning),
    entitlements: mergeDefined(DEFAULT_PAYMENTS_CONFIG.entitlements, input.entitlements),
    invoices: mergeDefined(DEFAULT_PAYMENTS_CONFIG.invoices, input.invoices),
    taxes: mergeDefined(DEFAULT_PAYMENTS_CONFIG.taxes, input.taxes),
    checkout: mergeDefined(DEFAULT_PAYMENTS_CONFIG.checkout, input.checkout),
    provider: mergeDefined(DEFAULT_PAYMENTS_CONFIG.provider, input.provider),
    secrets: mergeDefined(DEFAULT_PAYMENTS_CONFIG.secrets, input.secrets),
    persistence: mergeDefined(DEFAULT_PAYMENTS_CONFIG.persistence, input.persistence),
    observability: mergeDefined(DEFAULT_PAYMENTS_CONFIG.observability, input.observability),
    quotas: mergeDefined(DEFAULT_PAYMENTS_CONFIG.quotas, input.quotas),
  }
  validateValues(config)
  validateCapabilityComposition(config)
  return config
}

export function validateCapabilityComposition(config: PaymentsModuleConfig): void {
  const active = new Set(config.capabilities)
  for (const capability of config.capabilities) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!active.has(dependency)) {
        throw new PaymentsError(PAYMENTS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
}

export function validatePaymentsSecrets(
  config: PaymentsModuleConfig,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const missing: Array<{name: string; description: string}> = []
  if (!env[config.secrets.apiKeyEnv]) {
    missing.push({name: config.secrets.apiKeyEnv, description: "Clé API du fournisseur de paiement."})
  }
  if (!env[config.secrets.webhookSecretEnv]) {
    missing.push({name: config.secrets.webhookSecretEnv, description: "Secret de signature des webhooks."})
  }
  if (missing.length) {
    throw new PaymentsError(PAYMENTS_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

export function configPath(workdir: string): string | null {
  for (const stem of MODULE_CONFIG_STEMS) {
    const target = path.join(workdir, stem)
    if (fs.existsSync(target)) return target
  }
  return null
}

export async function loadModuleConfig(workdir: string): Promise<PaymentsModuleConfigInput | null> {
  const file = configPath(workdir)
  if (!file) return null
  if (file.endsWith(".json")) {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as PaymentsModuleConfigInput
  }
  const module = await import(pathToFileURL(file).href)
  const value = module?.default ?? module
  return value && typeof value === "object" ? value as PaymentsModuleConfigInput : null
}

export function writeModuleConfig(workdir: string, config: PaymentsModuleConfigInput, force = false): string {
  const existing = configPath(workdir)
  if (existing && !force) {
    throw new PaymentsError(PAYMENTS_ERRORS.IDEMPOTENCY_CONFLICT, {
      file: path.relative(workdir, existing),
      hint: "Utilisez --force ou --yes pour remplacer la configuration existante.",
    })
  }
  const target = path.join(workdir, PAYMENTS_CONFIG_FILE)
  fs.writeFileSync(target, JSON.stringify(config, null, 2) + "\n", "utf-8")
  return target
}
