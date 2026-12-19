// Signing in from the editor, without losing the relation that is open.
import { login } from "./auth.ts"
import { saveCurrentDraft } from "./draftSaver.ts"
import { session } from "./session.ts"

// Logging in leaves the page. Any changes are already saved as a draft; come
// back to the open relation, restore them and, with toSummary, return to the
// summary to upload.
export const loginAndReturn = ({ toSummary = false } = {}) => {
    if (session.relationId !== null) {
        saveCurrentDraft()
        const url = new URL(window.location.href)
        url.searchParams.set("relation", String(session.relationId))
        url.searchParams.set("load", "1")
        if (toSummary) url.searchParams.set("upload", "1")
        window.history.replaceState(null, "", url)
    }
    login()
}
