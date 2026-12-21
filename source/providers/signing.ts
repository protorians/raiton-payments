import crypto from "node:crypto"

export function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex")
}

export function safeEqualString(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8")
  const b = Buffer.from(right, "utf8")
  if (a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(a, b)
  } catch {
    return false
  }
}

/**
 * Parse provider signature headers of the form `t=123,v1=abc` (Stripe) or
 * `ts=123;h1=abc` (Paddle). Returns the embedded timestamp and every signature
 * value so rotated secrets can be checked.
 */
export function parseSignatureHeader(signature: string | null | undefined): {timestamp?: string; values: string[]} {
  if (!signature) return {values: []}
  const values: string[] = []
  let timestamp: string | undefined
  for (const part of signature.split(/[,;]/)) {
    const index = part.indexOf("=")
    if (index < 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (!value) continue
    if (key === "t" || key === "ts" || key === "timestamp") timestamp = value
    else if (["v1", "v0", "h1", "sig", "signature"].includes(key)) values.push(value)
  }
  if (!values.length && /^[0-9a-f]+$/i.test(signature.trim())) values.push(signature.trim())
  return {timestamp, values}
}

export function checkTimestampFresh(
  timestamp: string | number | null | undefined,
  toleranceSeconds: number,
  nowMs: number,
): {fresh: boolean; reason?: string} {
  if (timestamp === undefined || timestamp === null || timestamp === "") {
    return {fresh: false, reason: "missing_timestamp"}
  }
  const seconds = Number(timestamp)
  if (!Number.isFinite(seconds)) return {fresh: false, reason: "invalid_timestamp"}
  const age = Math.abs(nowMs / 1000 - seconds)
  if (age > toleranceSeconds) return {fresh: false, reason: "timestamp_out_of_tolerance"}
  return {fresh: true}
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}
