import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"

const SECRET_KEY = /pass(word)?|token|secret|pin|api[-_]?key|authorization|cookie|credential/i

const CARD_KEYS = new Set([
  "cardnumber", "card", "pan", "primaryaccountnumber", "cvv", "cvc", "cvv2", "cvc2",
  "cardcvc", "cardcvv", "securitycode", "cardsecuritycode", "cardexpiry", "expiry",
  "expirymonth", "expiryyear", "expdate", "cardholder", "cardholdername", "carddata",
  "creditcard", "debitcard", "creditcardnumber", "debitcardnumber", "ccnumber", "ccnum",
])

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "")
}

/** True when an object key names card data that must never be accepted or stored. */
export function isCardKey(key: string): boolean {
  const normalized = normalizeKey(key)
  if (CARD_KEYS.has(normalized)) return true
  return /(cvv|cvc|cardnumber|cardexpiry|creditcard|debitcard)/.test(normalized)
}

/** True when the payload contains a non-empty card field at any depth. */
export function containsCardData(value: unknown): boolean {
  if (value === null || value === undefined || typeof value !== "object") return false
  if (Array.isArray(value)) return value.some(item => containsCardData(item))
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isCardKey(key) && entry !== undefined && entry !== null && entry !== "") return true
    if (containsCardData(entry)) return true
  }
  return false
}

export function findCardField(value: unknown, prefix = ""): string | null {
  if (value === null || value === undefined || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findCardField(value[index], `${prefix}[${index}]`)
      if (found) return found
    }
    return null
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (isCardKey(key) && entry !== undefined && entry !== null && entry !== "") return path
    const nested = findCardField(entry, path)
    if (nested) return nested
  }
  return null
}

/**
 * Reject card fields (PAN, CVV, expiry, cardholder data) fail-closed. The
 * error names the offending field path but never echoes the value.
 */
export function assertNoCardData(value: unknown, operation = "payments"): void {
  const field = findCardField(value)
  if (field) {
    throw new PaymentsError(PAYMENTS_ERRORS.CARD_DATA_FORBIDDEN, {
      operation,
      field,
      hint: "Utilisez une session ou un jeton fournisseur : ne transmettez jamais de numéro de carte ni de CVV.",
    })
  }
}

/** Recursively redact secrets and card-like fields for events, audits and logs. */
export function redactSensitive<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => redactSensitive(item)) as unknown as T
  if (typeof value !== "object") return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key) || isCardKey(key)) output[key] = "[redacted]"
    else output[key] = redactSensitive(entry)
  }
  return output as T
}

/** Stable JSON stringification for idempotency request hashes. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(",")}]`
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}
