// What the page's two sign-in buttons do, and what is said when it fails.
import { OSMAuthError } from "osm-auth"
import { login } from "./auth.ts"
import { escapeHtml } from "./core/text.ts"
import { showMessage } from "./messageBox.ts"

// Call it straight from a click (see login in auth.ts).
export const signIn = async (): Promise<void> => {
    try {
        await login()
    } catch (error) {
        console.error(error)
        const blocked = error instanceof OSMAuthError && error.code === "popup-blocked"
        const reason = blocked ? "Allow popups for this site, then try again." : error instanceof Error ? error.message : String(error)
        showMessage("danger", "Sign-in failed", escapeHtml(reason))
    }
}
