// An error with an HTTP-like status code and a message that is safe to show to the user.
export class ApiError extends Error {
    declare status: number
    declare detail: string
    // which error it is, where that matters to the caller (see codes.ts)
    declare code: string | null
    // the OpenStreetMap object the error is about
    declare element: { type: string; id: number } | null

    constructor(status: number, detail: string, code: string | null = null, element: { type: string; id: number } | null = null) {
        super(detail)
        this.name = "ApiError"
        this.status = status
        this.detail = detail
        this.code = code
        this.element = element
    }
}

// A remote server answered with an error status. The URL is deliberately not
// part of the message: endpoints can be private.
export class HttpStatusError extends Error {
    declare service: string
    declare statusCode: number
    declare text: string

    constructor(service: string, statusCode: number, text = "") {
        super(`${service} responded with status ${statusCode}`)
        this.name = "HttpStatusError"
        this.service = service
        this.statusCode = statusCode
        this.text = text
    }
}

// A request did not produce a response (connection failure, CORS, timeout).
export class NetworkError extends Error {
    declare service: string
    declare reason: string

    constructor(service: string, reason: string) {
        super(`${service} request failed: ${reason}`)
        this.name = "NetworkError"
        this.service = service
        this.reason = reason
    }
}

// A broken precondition; reported to the user as a bad request.
export class AssertionError extends Error {
    constructor(message?: string) {
        super(message || "Assertion failed")
        this.name = "AssertionError"
    }
}

export const assert: (condition: unknown, message?: string) => asserts condition = (condition, message) => {
    if (!condition) throw new AssertionError(message)
}
