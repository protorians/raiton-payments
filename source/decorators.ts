import "reflect-metadata"

const PCI_SENSITIVE = Symbol.for("@raiton/payments:pci-sensitive-fields")
const ENTITLED = Symbol.for("@raiton/payments:entitled-fields")

export interface PciSensitiveOptions {
  reason?: string
  redact?: boolean
}

export interface PciSensitiveMetadata extends PciSensitiveOptions {
  property: string
}

/**
 * Declare a field as PCI-sensitive metadata only. The module never stores card
 * data; the metadata lets hosts mask or reject such fields at their boundary.
 */
export function PciSensitive(options: PciSensitiveOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = pciSensitiveFields(target.constructor)
    fields[propertyKey] = {...options, property: propertyKey}
    Reflect.defineMetadata(PCI_SENSITIVE, fields, target.constructor)
  }
}

export function pciSensitiveFields(target: Function): Record<string, PciSensitiveMetadata> {
  return {...(Reflect.getMetadata(PCI_SENSITIVE, target) ?? {})}
}

export interface EntitledOptions {
  kind?: "boolean" | "limit"
  limit?: number
  organizationScoped?: boolean
}

export interface EntitledMetadata extends EntitledOptions {
  feature: string
  property: string
}

/** Declare a property guarded by a server-side entitlement feature. */
export function Entitled(feature: string, options: EntitledOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = entitledFields(target.constructor)
    fields[propertyKey] = {...options, feature, property: propertyKey}
    Reflect.defineMetadata(ENTITLED, fields, target.constructor)
  }
}

export function entitledFields(target: Function): Record<string, EntitledMetadata> {
  return {...(Reflect.getMetadata(ENTITLED, target) ?? {})}
}
