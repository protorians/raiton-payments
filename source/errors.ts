/**
 * Stable public error catalogue.
 *
 * Codes are stable across releases, safe to expose to API clients and never
 * vary with the existence of a record or a tenant. Messages are French by
 * default. Error details never contain secrets or card data.
 */
export interface PaymentsErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-payments/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): PaymentsErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const PAYMENTS_ERRORS = {
  CONFIG_INVALID: define("PAYMENTS_CONFIG_INVALID", 500, "La configuration de paiements est invalide."),
  CAPABILITY_UNKNOWN: define("PAYMENTS_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("PAYMENTS_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("PAYMENTS_CAPABILITY_DISABLED", 403, "Cette capacité de paiements est désactivée."),
  SECRET_MISSING: define("PAYMENTS_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("PAYMENTS_ADAPTER_MISSING", 500, "Aucun adaptateur de persistance n'est configuré."),
  ADAPTER_INCOMPLETE: define("PAYMENTS_ADAPTER_INCOMPLETE", 500, "L'adaptateur de persistance est incomplet."),
  PROVIDER_INVALID: define("PAYMENTS_PROVIDER_INVALID", 500, "Le fournisseur de paiement configuré est invalide."),
  PROVIDER_ERROR: define("PAYMENTS_PROVIDER_ERROR", 502, "Le fournisseur de paiement a retourné une erreur."),
  PROVIDER_UNAVAILABLE: define("PAYMENTS_PROVIDER_UNAVAILABLE", 503, "Le fournisseur de paiement est indisponible."),
  PROVIDER_PAYMENT_FAILED: define("PAYMENTS_PROVIDER_PAYMENT_FAILED", 402, "Le paiement a échoué auprès du fournisseur."),
  CARD_DATA_FORBIDDEN: define("PAYMENTS_CARD_DATA_FORBIDDEN", 422, "Les données de carte bancaire sont interdites et ne sont jamais stockées."),
  VALIDATION_FAILED: define("PAYMENTS_VALIDATION_FAILED", 422, "La requête est invalide."),
  IDEMPOTENCY_REQUIRED: define("PAYMENTS_IDEMPOTENCY_REQUIRED", 422, "Une clé d'idempotence est requise."),
  IDEMPOTENCY_CONFLICT: define("PAYMENTS_IDEMPOTENCY_CONFLICT", 409, "Cette opération a déjà été traitée avec un autre contenu."),
  TENANT_FORBIDDEN: define("PAYMENTS_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("PAYMENTS_PERMISSION_DENIED", 403, "Permission refusée."),
  CUSTOMER_NOT_FOUND: define("PAYMENTS_CUSTOMER_NOT_FOUND", 404, "Client introuvable."),
  PLAN_NOT_FOUND: define("PAYMENTS_PLAN_NOT_FOUND", 404, "Plan introuvable."),
  PLAN_CONFLICT: define("PAYMENTS_PLAN_CONFLICT", 409, "Cette version de plan existe déjà."),
  PLAN_INVALID: define("PAYMENTS_PLAN_INVALID", 422, "Le plan est invalide."),
  PRICE_NOT_FOUND: define("PAYMENTS_PRICE_NOT_FOUND", 404, "Prix introuvable."),
  PRICE_INVALID: define("PAYMENTS_PRICE_INVALID", 422, "Le prix est invalide."),
  CURRENCY_UNSUPPORTED: define("PAYMENTS_CURRENCY_UNSUPPORTED", 422, "La devise n'est pas prise en charge."),
  INTERVAL_UNSUPPORTED: define("PAYMENTS_INTERVAL_UNSUPPORTED", 422, "L'intervalle de facturation n'est pas pris en charge."),
  TRIAL_INVALID: define("PAYMENTS_TRIAL_INVALID", 422, "La durée d'essai est hors bornes."),
  CHECKOUT_NOT_FOUND: define("PAYMENTS_CHECKOUT_NOT_FOUND", 404, "Session de checkout introuvable."),
  CHECKOUT_NOT_PAYABLE: define("PAYMENTS_CHECKOUT_NOT_PAYABLE", 409, "Cette session de checkout n'est plus payable."),
  CHECKOUT_INVALID: define("PAYMENTS_CHECKOUT_INVALID", 422, "La demande de checkout est invalide."),
  WEBHOOK_INVALID: define("PAYMENTS_WEBHOOK_INVALID", 401, "La signature ou l'horodatage du webhook est invalide."),
  WEBHOOK_STALE: define("PAYMENTS_WEBHOOK_STALE", 401, "Le webhook est hors de la fenêtre de tolérance."),
  SUBSCRIPTION_NOT_FOUND: define("PAYMENTS_SUBSCRIPTION_NOT_FOUND", 404, "Abonnement introuvable."),
  SUBSCRIPTION_NOT_ACTIVE: define("PAYMENTS_SUBSCRIPTION_NOT_ACTIVE", 409, "Cet abonnement n'est pas actif."),
  SUBSCRIPTION_CHANGE_INVALID: define("PAYMENTS_SUBSCRIPTION_CHANGE_INVALID", 422, "Le changement d'abonnement est invalide."),
  SUBSCRIPTION_CANCELED: define("PAYMENTS_SUBSCRIPTION_CANCELED", 409, "Cet abonnement est déjà annulé."),
  ENTITLEMENT_DENIED: define("PAYMENTS_ENTITLEMENT_DENIED", 403, "Ce droit n'est pas accordé."),
  ENTITLEMENT_NOT_FOUND: define("PAYMENTS_ENTITLEMENT_NOT_FOUND", 404, "Droit introuvable."),
  INVOICE_NOT_FOUND: define("PAYMENTS_INVOICE_NOT_FOUND", 404, "Facture introuvable."),
  INVOICE_INVALID: define("PAYMENTS_INVOICE_INVALID", 422, "La facture est invalide."),
  INVOICE_NOT_PAYABLE: define("PAYMENTS_INVOICE_NOT_PAYABLE", 409, "Cette facture n'est pas payable."),
  INVOICE_NOT_EDITABLE: define("PAYMENTS_INVOICE_NOT_EDITABLE", 409, "Cette facture ne peut plus être modifiée."),
  CREDIT_NOTE_EXCEEDED: define("PAYMENTS_CREDIT_NOTE_EXCEEDED", 422, "Le montant de l'avoir dépasse le montant facturé."),
  REFUND_EXCEEDED: define("PAYMENTS_REFUND_EXCEEDED", 422, "Le montant du remboursement dépasse le montant payé."),
  REFUND_NOT_FOUND: define("PAYMENTS_REFUND_NOT_FOUND", 404, "Remboursement introuvable."),
  PAYMENT_NOT_FOUND: define("PAYMENTS_PAYMENT_NOT_FOUND", 404, "Paiement introuvable."),
  TAX_JURISDICTION_UNKNOWN: define("PAYMENTS_TAX_JURISDICTION_UNKNOWN", 422, "Aucune règle fiscale n'est définie pour cette juridiction."),
  TAX_EXEMPTION_INVALID: define("PAYMENTS_TAX_EXEMPTION_INVALID", 422, "L'exonération fiscale est invalide."),
  TAX_PROVIDER_ERROR: define("PAYMENTS_TAX_PROVIDER_ERROR", 502, "L'adaptateur fiscal a retourné une erreur."),
  DUNNING_NOT_FOUND: define("PAYMENTS_DUNNING_NOT_FOUND", 404, "Tentative de recouvrement introuvable."),
  DUNNING_CAPACITY: define("PAYMENTS_DUNNING_CAPACITY", 409, "Aucune tentative de recouvrement ne peut être planifiée."),
  RECONCILIATION_NOT_FOUND: define("PAYMENTS_RECONCILIATION_NOT_FOUND", 404, "Écart de réconciliation introuvable."),
  QUOTA_EXCEEDED: define("PAYMENTS_QUOTA_EXCEEDED", 429, "Le quota configuré est dépassé."),
  NOT_IMPLEMENTED: define("PAYMENTS_NOT_IMPLEMENTED", 501, "Cette opération n'est pas encore implémentée."),
} as const

export type PaymentsErrorCode = (typeof PAYMENTS_ERRORS)[keyof typeof PAYMENTS_ERRORS]["code"]

export class PaymentsError extends Error {
  public readonly code: string
  public readonly status: number
  public readonly details?: Record<string, unknown>
  public readonly docsUrl: string

  constructor(
    definition: PaymentsErrorDefinition | string,
    details?: Record<string, unknown>,
    message?: string,
  ) {
    const resolved = typeof definition === "string"
      ? Object.values(PAYMENTS_ERRORS).find(error => error.code === definition) ?? PAYMENTS_ERRORS.NOT_IMPLEMENTED
      : definition
    const hint = details?.hint ? ` ${String(details.hint)}` : ""
    super(message ?? `${resolved.message}${hint}`)
    this.name = "PaymentsError"
    this.code = resolved.code
    this.status = resolved.status
    this.details = details
    this.docsUrl = resolved.docsUrl ?? DOCS
  }

  toJSON(): Record<string, unknown> {
    return {
      error: true,
      name: this.name,
      code: this.code,
      status: this.status,
      message: this.message,
      ...(this.details ? {details: this.details} : {}),
      docsUrl: this.docsUrl,
    }
  }
}

export function isPaymentsError(error: unknown): error is PaymentsError {
  return error instanceof PaymentsError
    || Boolean(error && typeof error === "object"
      && (error as any).name === "PaymentsError"
      && typeof (error as any).code === "string")
}

export function paymentsErrorFor(code: string): PaymentsErrorDefinition {
  return Object.values(PAYMENTS_ERRORS).find(error => error.code === code) ?? PAYMENTS_ERRORS.NOT_IMPLEMENTED
}
