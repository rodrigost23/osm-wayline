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

const listeners: (() => void)[] = []

// listener(): called after a login and after a logout.
export const onAuthChange = (listener: () => void): void => {
    listeners.push(listener)
}

const changed = (): void => {
    for (const listener of listeners) listener()
}

export const loginAvailable = (): boolean => config.osmClientId.length > 0

export const getAccessToken = (): string | null => client.getAccessToken() || null

export const logout = (): void => {
    client.logout()
    changed()
}

// Opens OpenStreetMap's login in a popup: call it straight from a click, or the
// browser blocks it. Resolves once signed in, rejects with an OSMAuthError.
// Neither happens when the user just closes the popup.
export const login = async (): Promise<void> => {
    await client.authenticateAsync()
    changed()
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
