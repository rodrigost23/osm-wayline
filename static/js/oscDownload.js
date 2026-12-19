// Downloading the change as an osmChange (.osc) file, to open in another
// editor such as JOSM. The summary has a button for it, and so has the edit
// view, where it works even when warnings keep the route from being uploaded.
import { call, describeErrorHtml } from "./engineClient.js"
import { showMessage } from "./messageBox.js"
import { session } from "./session.js"

// button: disabled while the file is built.
export const downloadOsmChange = (button) => {
    if (!session.route) return

    button.disabled = true

    const relationId = session.relationId

    call("download_osm_change", {
        relationId: relationId,
        route: session.route,
        tags: session.tags,
        relationVersion: session.baseVersion,
    })
        .then((osmChange) => {
            const a = document.createElement("a")
            a.href = URL.createObjectURL(new Blob([osmChange], { type: "text/xml; charset=utf-8" }))
            a.download = `humpty_${relationId}_${new Date().toISOString().replace(/:/g, "_")}.osc`
            a.click()
            URL.revokeObjectURL(a.href)
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Download failed", describeErrorHtml(error))
        })
        .finally(() => {
            button.disabled = false
        })
}
