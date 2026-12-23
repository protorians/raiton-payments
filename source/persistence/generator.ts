import fs from "node:fs"
import path from "node:path"
import {
  CANONICAL_ENTITIES,
  GENERATOR_VERSION,
  MODEL_VERSION,
  entityForCapabilities,
  type CanonicalEntity,
  type CanonicalField,
  type FieldType,
} from "./model.ts"
import {PERSISTENCE_MANIFEST, SUPPORTED_DIALECTS, SUPPORTED_ORMS, resolveCapabilities} from "../config.ts"
import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"

export type Dialect = "postgres" | "mysql" | "sqlite"
export type Orm = "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"

export const MANIFEST_FILE = PERSISTENCE_MANIFEST

export interface PlanOptions {
  orm?: Orm
  dialect?: Dialect
  directory?: string
  tablePrefix?: string
  capabilities?: string[]
  entities?: string[]
  mode?: "create" | "patch"
}

export interface PersistenceManifest {
  schemaVersion: number
  generatorVersion: string
  orm: Orm
  dialect: Dialect
  directory: string
  tablePrefix: string
  tenantStrategy: string
  capabilities: string[]
  entities: Array<{name: string; table: string; files: string[]}>
  generatedAt: string
}

export interface PersistencePlan {
  orm: Orm
  dialect: Dialect
  directory: string
  tablePrefix: string
  capabilities: string[]
  entities: CanonicalEntity[]
  sql: string
  files: Record<string, string>
  manifest: PersistenceManifest
}

export interface WriteResult {
  applied: string[]
  conflicts: Array<{path: string; reason: string}>
  manifest: string | null
}

const SQL_TYPES: Record<Dialect, Record<FieldType, string>> = {
  postgres: {
    uuid: "uuid", string: "varchar(255)", text: "text", number: "numeric", boolean: "boolean",
    timestamp: "timestamptz", json: "jsonb", enum: "varchar(64)",
  },
  mysql: {
    uuid: "char(36)", string: "varchar(255)", text: "text", number: "decimal(19,4)", boolean: "boolean",
    timestamp: "datetime(3)", json: "json", enum: "varchar(64)",
  },
  sqlite: {
    uuid: "text", string: "text", text: "text", number: "numeric", boolean: "integer",
    timestamp: "text", json: "text", enum: "text",
  },
}

function snake(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase()
}

function camel(name: string): string {
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

function quote(dialect: Dialect, identifier: string): string {
  return dialect === "mysql" ? `\`${identifier}\`` : `"${identifier}"`
}

export function tableName(entity: CanonicalEntity, prefix = "payments_"): string {
  const base = entity.table.replace(/^payments_/, "")
  return `${prefix}${base}`
}

export function generateSql(dialect: Dialect, entities: CanonicalEntity[], prefix = "payments_"): string {
  if (!SUPPORTED_DIALECTS.includes(dialect)) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {field: "persistence.dialect", value: dialect})
  }
  const statements: string[] = []
  for (const entity of entities) {
    const table = tableName(entity, prefix)
    const columns = entity.fields.map(field => {
      const parts = [quote(dialect, field.name), SQL_TYPES[dialect][field.type]]
      if (field.name === "id") parts.push("PRIMARY KEY")
      if (!field.nullable && field.name !== "id") parts.push("NOT NULL")
      if (field.unique && field.name !== "id") parts.push("UNIQUE")
      if (dialect === "postgres" && field.type === "timestamp"
        && (field.name === "created_at" || field.name === "updated_at")) {
        parts.push("DEFAULT now()")
      }
      return `  ${parts.join(" ")}`
    })
    statements.push(`CREATE TABLE IF NOT EXISTS ${quote(dialect, table)} (\n${columns.join(",\n")}\n);`)
    for (const field of entity.fields.filter(item => item.index && item.name !== "id")) {
      const indexName = `idx_${table}_${field.name}`
      statements.push(dialect === "mysql"
        ? `CREATE INDEX ${quote(dialect, indexName)} ON ${quote(dialect, table)} (${quote(dialect, field.name)});`
        : `CREATE INDEX IF NOT EXISTS ${quote(dialect, indexName)} ON ${quote(dialect, table)} (${quote(dialect, field.name)});`)
    }
    for (const index of entity.indexes) {
      const indexName = `idx_${table}_${index.join("_")}`
      const columnsList = index.map(item => quote(dialect, item)).join(", ")
      statements.push(dialect === "mysql"
        ? `CREATE INDEX ${quote(dialect, indexName)} ON ${quote(dialect, table)} (${columnsList});`
        : `CREATE INDEX IF NOT EXISTS ${quote(dialect, indexName)} ON ${quote(dialect, table)} (${columnsList});`)
    }
  }
  return `${statements.join("\n\n")}\n`
}

function generatePrisma(entities: CanonicalEntity[], prefix: string): string {
  return entities.map(entity => {
    const lines = [`model ${entity.name} {`]
    for (const field of entity.fields) {
      const type = field.type === "number" ? "Decimal"
        : field.type === "boolean" ? "Boolean"
          : field.type === "timestamp" ? "DateTime"
            : field.type === "json" ? "Json"
              : "String"
      const attrs: string[] = []
      if (field.name === "id") attrs.push("@id", "@default(uuid())")
      if (field.unique && field.name !== "id") attrs.push("@unique")
      if (field.index) attrs.push("@index")
      const attribute = attrs.length ? ` ${attrs.join(" ")}` : ""
      lines.push(`  ${camel(field.name)} ${type}${field.nullable && field.name !== "id" ? "?" : ""}${attribute}`)
      if (field.reference) lines.push(`  // reference: ${field.reference}`)
    }
    lines.push(`  @@map("${tableName(entity, prefix)}")`)
    if (entity.constraints.length) lines.push(`  // constraints: ${entity.constraints.join(", ")}`)
    lines.push("}")
    return lines.join("\n")
  }).join("\n\n")
}

function generateSchemaModule(
  orm: Orm,
  dialect: Dialect,
  entities: CanonicalEntity[],
  prefix: string,
): string {
  const tables = Object.fromEntries(entities.map(entity => [entity.name, tableName(entity, prefix)]))
  const columns = Object.fromEntries(entities.map(entity => [
    entity.name,
    Object.fromEntries(entity.fields.map(field => [camel(field.name), field.name])),
  ]))
  return [
    `/** ${orm} schema metadata (${dialect}). Do not edit by hand. */`,
    `export const TABLES = ${JSON.stringify(tables, null, 2)} as const`,
    "",
    `export const COLUMNS = ${JSON.stringify(columns, null, 2)} as const`,
    "",
    `export const CONSTRAINTS = ${JSON.stringify(
      Object.fromEntries(entities.map(entity => [entity.name, entity.constraints])), null, 2)} as const`,
  ].join("\n")
}

function tsType(field: CanonicalField): string {
  switch (field.type) {
    case "number": return "number"
    case "boolean": return "boolean"
    case "json": return "unknown"
    default: return "string"
  }
}

function generateModels(entities: CanonicalEntity[]): string {
  return entities.map(entity => {
    const fields = entity.fields.map(field =>
      `  ${camel(field.name)}${field.nullable ? "?" : ""}: ${tsType(field)}`).join("\n")
    return `export interface ${entity.name}Record {\n${fields}\n}`
  }).join("\n\n")
}

function generateAdapter(orm: Orm, capabilities: string[], entities: CanonicalEntity[], prefix: string): string {
  const collections = entities.map(entity => {
    const key = camel(entity.table.split("_").map((part, index) =>
      index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)).join(""))
    return `    ${snake(entity.name).replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}: db[${JSON.stringify(tableName(entity, prefix))}] ?? db.${key},`
  }).join("\n")
  return [
    `/** Generated PaymentsAdapter skeleton for ${orm}. Bind each collection to your ORM client. */`,
    "export function createPaymentsAdapter(db: any) {",
    "  if (!db || typeof db.transaction !== \"function\") {",
    "    throw new Error(\"Un client transactionnel est requis pour l'adaptateur @raiton/payments.\")",
    "  }",
    "  const repositories = {",
    collections,
    "  }",
    "  return {",
    `    name: ${JSON.stringify(orm)},`,
    "    version: \"0.1.0-beta.2\",",
    `    capabilities: ${JSON.stringify(capabilities)},`,
    "    ...repositories,",
    "    transaction: (fn: any) => db.transaction(fn),",
    "  } as any",
    "}",
  ].join("\n")
}

function header(artifact: string, orm: Orm, dialect: Dialect): string {
  return [
    "/**",
    " * @raiton-payments-generated",
    ` * artifact: ${artifact}`,
    ` * orm: ${orm}`,
    ` * dialect: ${dialect}`,
    ` * schema-version: ${MODEL_VERSION}`,
    ` * generator-version: ${GENERATOR_VERSION}`,
    " */",
  ].join("\n")
}

export function planPersistence(options: PlanOptions = {}): PersistencePlan {
  const orm = (options.orm ?? "generic") as Orm
  const dialect = (options.dialect ?? "postgres") as Dialect
  if (!SUPPORTED_ORMS.includes(orm)) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {field: "persistence.orm", value: orm, allowed: SUPPORTED_ORMS})
  }
  if (!SUPPORTED_DIALECTS.includes(dialect)) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {field: "persistence.dialect", value: dialect, allowed: SUPPORTED_DIALECTS})
  }
  const directory = options.directory ?? "source/database"
  const tablePrefix = options.tablePrefix ?? "payments_"
  const capabilities = resolveCapabilities(options.capabilities ?? ["foundation", "plans", "checkout"])
  let entities = entityForCapabilities(capabilities)
  if (options.entities?.length) {
    const wanted = new Set(options.entities)
    const unknown = options.entities.filter(name => !CANONICAL_ENTITIES.some(entity => entity.name === name))
    if (unknown.length) {
      throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {field: "entities", unknown})
    }
    entities = entities.filter(entity => wanted.has(entity.name))
  }
  const sql = generateSql(dialect, entities, tablePrefix)
  const schemaFile = orm === "prisma"
    ? generatePrisma(entities, tablePrefix)
    : generateSchemaModule(orm, dialect, entities, tablePrefix)
  const files: Record<string, string> = {
    "schema.sql": `${header("schema.sql", orm, dialect)}\n${sql}`,
    [orm === "prisma" ? "schema.prisma" : "schema.ts"]: `${header("schema", orm, dialect)}\n${schemaFile}\n`,
    "model.ts": `${header("model", orm, dialect)}\n${generateModels(entities)}\n`,
    "adapter.ts": `${header("adapter", orm, dialect)}\n${generateAdapter(orm, capabilities, entities, tablePrefix)}\n`,
  }
  const manifest: PersistenceManifest = {
    schemaVersion: MODEL_VERSION,
    generatorVersion: GENERATOR_VERSION,
    orm,
    dialect,
    directory,
    tablePrefix,
    tenantStrategy: "row",
    capabilities,
    entities: entities.map(entity => ({
      name: entity.name,
      table: tableName(entity, tablePrefix),
      files: Object.keys(files),
    })),
    generatedAt: new Date().toISOString(),
  }
  return {
    orm,
    dialect,
    directory,
    tablePrefix,
    capabilities,
    entities,
    sql,
    files,
    manifest,
  }
}

export function writePersistence(
  plan: PersistencePlan,
  workdir = process.cwd(),
  options: {force?: boolean; dryRun?: boolean; mode?: "create" | "patch"} = {},
): WriteResult {
  const targetDir = path.resolve(workdir, plan.directory)
  const conflicts: Array<{path: string; reason: string}> = []
  const applied: string[] = []
  for (const [name, content] of Object.entries(plan.files)) {
    const relative = path.join(plan.directory, name)
    const absolute = path.join(targetDir, name)
    if (fs.existsSync(absolute)) {
      const existing = fs.readFileSync(absolute, "utf-8")
      if (!existing.includes("@raiton-payments-generated") && !options.force) {
        conflicts.push({path: relative, reason: "Fichier non marqué comme généré (utilisez --force pour remplacer)."})
        continue
      }
    }
    if (!options.dryRun) {
      fs.mkdirSync(targetDir, {recursive: true})
      fs.writeFileSync(absolute, content, "utf-8")
    }
    applied.push(relative)
  }
  let manifestPath: string | null = null
  if (!conflicts.length) {
    manifestPath = MANIFEST_FILE
    if (!options.dryRun) {
      fs.writeFileSync(path.join(workdir, MANIFEST_FILE), JSON.stringify(plan.manifest, null, 2) + "\n", "utf-8")
    }
  }
  return {applied, conflicts, manifest: manifestPath}
}

export function readManifest(workdir: string): {manifest: PersistenceManifest | null; error?: string} {
  const file = path.join(workdir, MANIFEST_FILE)
  if (!fs.existsSync(file)) return {manifest: null}
  try {
    return {manifest: JSON.parse(fs.readFileSync(file, "utf-8")) as PersistenceManifest}
  } catch (error: any) {
    return {manifest: null, error: error?.message ?? String(error)}
  }
}

export function checkAgainstManifest(workdir: string, orm: string): void {
  const {manifest, error} = readManifest(workdir)
  if (error) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {manifest: MANIFEST_FILE, message: error})
  }
  if (manifest && manifest.orm !== orm) {
    throw new PaymentsError(PAYMENTS_ERRORS.CONFIG_INVALID, {
      field: "persistence.orm",
      configured: orm,
      manifest: manifest.orm,
      hint: "Alignez la configuration et le manifeste de persistance.",
    })
  }
}
