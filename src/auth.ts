// OpenStreetMap login: OAuth 2 authorization code flow with PKCE, entirely in
// the browser. There is no client secret; the access token is kept in
// localStorage and sent only to the OpenStreetMap API.
import { config } from "./config.ts"
import { KEY_PREFIX } from "./core/storageKeys.ts"

const TOKEN_KEY = `${KEY_PREFIX}osmAccessToken`
const PENDING_KEY = `${KEY_PREFIX}oauthPending`
const SCOPES = "read_prefs write_api"
const OSM_WEBSITE = "https://www.openstreetmap.org"
const OSM_API = "https://api.openstreetmap.org/api"

// The logged-in user, as OpenStreetMap gives it (only the fields the page reads).
export type OsmUser = { display_name: string; img?: { href?: string } | null }

const redirectUri = (): string => {
    const path = window.location.pathname.replace(/index\.html$/, "")
    return window.location.origin + path
}

const base64Url = (bytes: Uint8Array): string =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "")

const randomString = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)))

export const loginAvailable = (): boolean => config.osmClientId.length > 0

export const getAccessToken = (): string | null => localStorage.getItem(TOKEN_KEY)

export const logout = (): void => localStorage.removeItem(TOKEN_KEY)

export const login = async (): Promise<void> => {
    const state = randomString()
    const verifier = randomString()
    const challenge = base64Url(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    )

    // sessionStorage: the pending login belongs to this tab only
    sessionStorage.setItem(
        PENDING_KEY,
        JSON.stringify({ state, verifier, search: window.location.search, hash: window.location.hash }),
    )

    const params = new URLSearchParams({
        response_type: "code",
        client_id: config.osmClientId,
        redirect_uri: redirectUri(),
        scope: SCOPES,
        state: state,
        code_challenge: challenge,
        code_challenge_method: "S256",
    })
    window.location.assign(`${OSM_WEBSITE}/oauth2/authorize?${params}`)
}

// Whether the page was opened by the OAuth redirect, after a login that went
// well or not. completeLogin rewrites the address, so ask before it runs.
export const isLoginReturn = (): boolean => {
    const params = new URLSearchParams(window.location.search)
    return params.has("state") && (params.has("code") || params.has("error"))
}

// Call once on page load. Completes a login if the page was opened by the
// OAuth redirect. Returns an error message, or null.
export const completeLogin = async (): Promise<string | null> => {
    if (!isLoginReturn()) return null
    const params = new URLSearchParams(window.location.search)

    const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null")
    sessionStorage.removeItem(PENDING_KEY)

    // restore the address the user was at before logging in
    const restored = pending ? `${pending.search}${pending.hash}` : ""
    window.history.replaceState(null, "", window.location.pathname + restored)

    if (!pending || pending.state !== params.get("state")) return "Sign-in failed: the response did not match the request."
    if (params.has("error")) return `Sign-in was not completed: ${params.get("error_description") ?? params.get("error")}`

    try {
        const resp = await fetch(`${OSM_WEBSITE}/oauth2/token`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
                code: params.get("code")!,
                redirect_uri: redirectUri(),
                client_id: config.osmClientId,
                code_verifier: pending.verifier,
            }),
        })
        if (!resp.ok) return `Sign-in failed: OpenStreetMap responded with status ${resp.status}.`
        localStorage.setItem(TOKEN_KEY, (await resp.json()).access_token)
        return null
    } catch (error) {
        console.error(error)
        return "Sign-in failed: could not reach OpenStreetMap."
    }
}

// Returns the logged-in user's details, or null when not logged in.
export const fetchUser = async (): Promise<OsmUser | null> => {
    const token = getAccessToken()
    if (!token) return null

    try {
        const resp = await fetch(`${OSM_API}/0.6/user/details.json`, {
            headers: { Authorization: `Bearer ${token}` },
        })
        if (resp.status === 401 || resp.status === 403) {
            logout()
            return null
        }
        if (!resp.ok) return null
        return (await resp.json()).user
    } catch (error) {
        console.error(error)
        return null
    }
}
