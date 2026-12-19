// Downloading the change as an osmChange (.osc) file, to open in another
// editor such as JOSM. The summary has a button for it, and so has the edit
// view, where it works even when warnings keep the route from being uploaded.
import { call, describeErrorHtml } from "./engineClient.ts"
import { showMessage } from "./messageBox.ts"
import { session } from "./session.ts"
import type { CalcRoute, MethodModel } from "./engine/engine.ts"

// button: disabled while the file is built.
export const downloadOsmChange = (button: HTMLButtonElement): void => {
    if (!session.route) return

    button.disabled = true

    const relationId = session.relationId

    call("download_osm_change", {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        relationId: relationId!,
        // TODO(ts-migration): the session's route type is looser than the engine's CalcRoute, so it is cast
        route: session.route as CalcRoute,
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        tags: session.tags!,
        relationVersion: session.baseVersion,
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    } as MethodModel<"download_osm_change">)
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
