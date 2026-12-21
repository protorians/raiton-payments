import {PAYMENTS_ERRORS, PaymentsError} from "../errors.ts"

export interface HttpRequest {
  method: string
  url: string
  headers: Record<string, string>
  body?: string
}

export interface HttpResponse {
  status: number
  body: any
}

export type HttpTransport = (request: HttpRequest) => Promise<HttpResponse>

/** Default transport based on global fetch. Never called unless a provider method runs. */
export function defaultHttpTransport(): HttpTransport {
  return async (request: HttpRequest): Promise<HttpResponse> => {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    })
    const text = await response.text()
    let body: any = null
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
    }
    return {status: response.status, body}
  }
}

export interface ProviderRequestOptions {
  provider: string
  transport: HttpTransport
  method: string
  url: string
  headers: Record<string, string>
  body?: unknown
  contentType?: string
}

function encodeForm(value: unknown, prefix: string, output: URLSearchParams): void {
  if (value === undefined || value === null) return
  if (Array.isArray(value)) {
    value.forEach((item, index) => encodeForm(item, `${prefix}[${index}]`, output))
    return
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      encodeForm(entry, prefix ? `${prefix}[${key}]` : key, output)
    }
    return
  }
  output.append(prefix, String(value))
}

export function encodeFormBody(body: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(body)) encodeForm(value, key, params)
  return params.toString()
}

/**
 * Perform a provider HTTP call and map transport/HTTP failures to stable
 * PaymentsError codes. Request headers and secrets are never echoed in errors.
 */
export async function providerRequest(options: ProviderRequestOptions): Promise<any> {
  let response: HttpResponse
  try {
    response = await options.transport({
      method: options.method,
      url: options.url,
      headers: {
        accept: "application/json",
        ...(options.body !== undefined ? {"content-type": options.contentType ?? "application/json"} : {}),
        ...options.headers,
      },
      ...(options.body !== undefined
        ? {
            body: options.contentType === "application/x-www-form-urlencoded"
              ? encodeFormBody(options.body as Record<string, unknown>)
              : JSON.stringify(options.body),
          }
        : {}),
    })
  } catch (error: any) {
    throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_UNAVAILABLE, {
      provider: options.provider,
      method: options.method,
      reason: error?.name ?? "network_error",
      hint: "Vérifiez la connectivité du fournisseur puis réessayez selon la politique de retry.",
    })
  }
  if (response.status < 200 || response.status >= 300) {
    const body = response.body
    const providerCode = body?.error?.code ?? body?.error?.type ?? body?.code ?? undefined
    throw new PaymentsError(PAYMENTS_ERRORS.PROVIDER_ERROR, {
      provider: options.provider,
      httpStatus: response.status,
      ...(providerCode ? {providerCode: String(providerCode)} : {}),
      method: options.method,
    })
  }
  return response.body
}
