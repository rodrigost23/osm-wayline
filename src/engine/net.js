// HTTP layer. The transport is a function, so tests and other hosts can
// record, replay or replace the traffic:
//   transport(method, url, body, headers, timeoutSeconds) -> { status, text }
import { VERSION } from "./config.js"
import { HttpStatusError, NetworkError } from "./errors.js"

// Outside of a browser the engine has to say who is asking: the OpenStreetMap
// API turns away clients with a generic User-Agent. A browser sends its own,
// and an extra header there would turn simple cross-origin requests into
// preflighted ones, which the Postpass server does not answer.
const IN_BROWSER = typeof navigator !== "undefined" && !/^(Node\.js|Deno|Bun)/.test(navigator.userAgent ?? "")
const OWN_HEADERS = IN_BROWSER ? {} : { "User-Agent": `humpty-osm/${VERSION}` }

export const fetchTransport = async (method, url, body, headers, timeout) => {
    const options = { method, headers: { ...OWN_HEADERS, ...headers }, signal: AbortSignal.timeout(Math.round(timeout * 1000)) }
    if (body != null) options.body = body
    const response = await fetch(url, options)
    return { status: response.status, text: await response.text() }
}

class Response {
    constructor(service, statusCode, text) {
        this.service = service
        this.statusCode = statusCode
        this.text = text
    }

    get isSuccess() {
        return this.statusCode >= 200 && this.statusCode < 300
    }

    json() {
        return JSON.parse(this.text)
    }

    raiseForStatus() {
        if (!this.isSuccess) throw new HttpStatusError(this.service, this.statusCode, this.text)
    }
}

const urlencode = (params) => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()

export const makeRequest =
    (transport) =>
    async (service, method, url, { params = null, form = null, content = null, headers = null, timeout = 30 } = {}) => {
        headers = { ...headers }
        if (params) url = `${url}?${urlencode(params)}`
        let body = content
        if (form !== null) {
            body = urlencode(form)
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
        }

        let result
        try {
            result = await transport(method, url, body, headers, timeout)
        } catch (error) {
            // Never include the error text verbatim: it may contain the URL.
            throw new NetworkError(service, error?.name || "Error")
        }
        return new Response(service, result.status, result.text)
    }
