// OpenStreetMap login, in a popup, with osm-auth (the library iD uses): OAuth 2
// authorization code flow with PKCE, entirely in the browser. There is no client
// secret; the access token is kept in localStorage and sent only to the
// OpenStreetMap API.
import { osmAuth } from "osm-auth"
import { config } from "./config.ts"
import { KEY_PREFIX } from "./core/storageKeys.ts"

const OSM_API = "https://api.openstreetmap.org/api"

// The logged-in user, as OpenStreetMap gives it (only the fields the page reads).
export type OsmUser = { display_name: string; img?: { href?: string } | null }

// The popup comes back to public/oauth-callback.html, beside the page, which
// hands the answer to it. href: the page's address.
export const redirectUri = (href: string): string => new URL("oauth-callback.html", href).href

const client = new osmAuth({
    client_id: config.osmClientId,
    redirect_uri: redirectUri(window.location.href),
    scope: "read_prefs write_api",
})

// where the token was kept before osm-auth: it is not read any more
localStorage.removeItem(`${KEY_PREFIX}osmAccessToken`)

export const loginAvailable = (): boolean => config.osmClientId.length > 0

export const getAccessToken = (): string | null => client.getAccessToken() || null

const listeners: (() => void)[] = []

// listener(): called when the token changes: a login or a logout, in this tab or
// in another one.
export const onAuthChange = (listener: () => void): void => {
    listeners.push(listener)
}

// the token the listeners were last told of
let knownToken = getAccessToken()

// Tells them once for each change, however many report it: a popup closed and
// tried again ends two logins with one token.
const notifyAuthChange = (): void => {
    const token = getAccessToken()
    if (token === knownToken) return
    knownToken = token
    for (const listener of listeners) listener()
}

// another tab signed in or out
window.addEventListener("storage", notifyAuthChange)

export const logout = (): void => {
    client.logout()
    notifyAuthChange()
}

// Opens OpenStreetMap's login in a popup: call it straight from a click, or the
// browser blocks it. Resolves once signed in, rejects with an OSMAuthError. When
// the user just closes the popup, neither happens until a later attempt ends,
// which ends this one too.
export const login = async (): Promise<void> => {
    // osm-auth opens no popup while it has a token. "Log in" is also offered when
    // one is kept but fetchUser got no user for it.
    logout()
    await client.authenticateAsync()
    notifyAuthChange()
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
