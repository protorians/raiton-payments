import fs from "node:fs"
import path from "node:path"
import {loadModuleConfig, resolvePaymentsConfig, writeModuleConfig} from "../config.ts"
import type {PaymentsModuleConfig, PaymentsModuleConfigInput} from "../types.ts"

export function projectExists(workdir: string): boolean {
  return fs.existsSync(path.join(workdir, "package.json"))
}

export async function loadResolvedConfig(workdir: string): Promise<PaymentsModuleConfig> {
  return resolvePaymentsConfig((await loadModuleConfig(workdir)) ?? {})
}

export function boolean(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback
  if (typeof value === "boolean") return value
  return String(value) === "true" || String(value) === "1"
}

export function list(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).flatMap(item => item.split(",")).map(item => item.trim()).filter(Boolean)
  }
  if (typeof value === "string") return value.split(",").map(item => item.trim()).filter(Boolean)
  return []
}

export function parseJsonInput(workdir: string, value: unknown): any {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return value
  const file = path.isAbsolute(value) ? value : path.join(workdir, value)
  if (fs.existsSync(file) && fs.statSync(file).isFile()) {
    return JSON.parse(fs.readFileSync(file, "utf-8"))
  }
  return JSON.parse(value)
}

export {loadModuleConfig, writeModuleConfig, resolvePaymentsConfig}
export type {PaymentsModuleConfig, PaymentsModuleConfigInput}
