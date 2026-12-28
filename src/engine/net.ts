// HTTP layer. The transport is a function, so tests and other hosts can
// record, replay or replace the traffic:
//   transport(method, url, body, headers, timeoutSeconds) -> { status, text }
import { VERSION } from "./config.ts"
import { HttpStatusError, NetworkError } from "./errors.ts"
import { parseJson } from "./json.ts"

export type Transport = (method: string, url: string, body: string | null, headers: Record<string, string>, timeout: number) => Promise<{ status: number; text: string }>

// Outside of a browser the engine has to say who is asking: the OpenStreetMap
// API turns away clients with a generic User-Agent. A browser sends its own,
// and an extra header there would turn simple cross-origin requests into
// preflighted ones, which the Postpass server does not answer.
const IN_BROWSER = typeof navigator !== "undefined" && !/^(Node\.js|Deno|Bun)/.test(navigator.userAgent ?? "")
const OWN_HEADERS: Record<string, string> = IN_BROWSER ? {} : { "User-Agent": `wayline/${VERSION}` }

export const fetchTransport: Transport = async (method, url, body, headers, timeout) => {
    const options: RequestInit = { method, headers: { ...OWN_HEADERS, ...headers }, signal: AbortSignal.timeout(Math.round(timeout * 1000)) }
    if (body != null) options.body = body
    const response = await fetch(url, options)
    return { status: response.status, text: await response.text() }
}

class Response {
    declare service: string
    declare statusCode: number
    declare text: string

    constructor(service: string, statusCode: number, text: string) {
        this.service = service
        this.statusCode = statusCode
        this.text = text
    }

    get isSuccess() {
        return this.statusCode >= 200 && this.statusCode < 300
    }

    // the shape is the server's: the caller checks what it reads
    json(): unknown {
        return parseJson(this.text)
    }

    raiseForStatus() {
        if (!this.isSuccess) throw new HttpStatusError(this.service, this.statusCode, this.text)
    }
}

const urlencode = (params: Record<string, unknown>): string => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()

export type RequestOptions = {
    params?: Record<string, unknown> | null
    form?: Record<string, unknown> | null
    content?: string | null
    headers?: Record<string, string> | null
    timeout?: number // in seconds
}

export const makeRequest =
    (transport: Transport) =>
    async (service: string, method: string, url: string, { params = null, form = null, content = null, headers = null, timeout = 30 }: RequestOptions = {}): Promise<Response> => {
        headers = { ...headers }
        if (params) url = `${url}?${urlencode(params)}`
        let body = content
        if (form !== null) {
            body = urlencode(form)
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
        }

        let result: { status: number; text: string }
        try {
            result = await transport(method, url, body, headers, timeout)
        } catch (error) {
            // Never include the error text verbatim: it may contain the URL.
            // TODO(ts-migration): the thrown value is assumed to have this shape, not checked
            throw new NetworkError(service, (error as Error | null)?.name || "Error")
        }
        return new Response(service, result.status, result.text)
    }

export type Request = ReturnType<typeof makeRequest>
