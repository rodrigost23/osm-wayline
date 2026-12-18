// The submit view: the summary of the route, and uploading it or downloading
// it as a file.
import { call, describeErrorHtml } from "./api.js"
import { getAccessToken, loginAvailable } from "./auth.js"
import { removeDraft } from "./core/drafts.js"
import { escapeHtml, getBusCollectionName, styleStopName } from "./core/text.js"
import { loginAndReturn } from "./loginReturn.js"
import { showMessage } from "./messageBox.js"
import { downloadOsmChange } from "./oscDownload.js"
import { session } from "./session.js"
import { createElementFromHTML } from "./utils.js"
import { switchView } from "./views.js"

const sumitBackBtn = document.querySelector("#view-submit .btn-back")
const routeSummary = document.getElementById("route-summary")
const submitUploadBtn = document.querySelector("#view-submit .btn-upload")
const submitDownloadBtn = document.querySelector("#view-submit .btn-download")

// --- the summary ---

const processRouteStops = (data) => {
    routeSummary.innerHTML = ""

    // the vehicle of the route, as on the map pins
    const vehicle = session.tags?.[session.tags.type]
    const stopKind = ["trolleybus", "tram"].includes(vehicle) ? vehicle : "bus"

    for (const collection of data.busStops) {
        const isPlatform = collection.platform != null
        const isStop = collection.stop != null

        routeSummary.appendChild(
            createElementFromHTML(`
        <div class="route-summary-item">
            <div class="stop-icon"><span class="ph ph-stop ph-stop-${stopKind}"></span><span class="ph ph-checkmark"></span></div>
            <div class="stop-name">${styleStopName(getBusCollectionName(collection))}</div>
            <div class="stop-info">
                ${
                    isPlatform
                        ? `<a class="stop-info-platform link-underline link-underline-opacity-0 link-underline-opacity-100-hover"
                    title="This stop has a platform"
                    href="https://www.openstreetmap.org/${encodeURIComponent(collection.platform.type)}/${encodeURIComponent(collection.platform.id)}"
                    target="_blank">P</a>`
                        : ""
                }<!--
                -->${
                    isStop
                        ? `<a class="stop-info-stop link-underline link-underline-opacity-0 link-underline-opacity-100-hover"
                    title="This stop has a stopping position"
                    href="https://www.openstreetmap.org/${encodeURIComponent(collection.stop.type)}/${encodeURIComponent(collection.stop.id)}"
                    target="_blank">S</a>`
                        : ""
                }
            </div>
        </div>`),
        )
    }

    const allItems = Array.from(routeSummary.querySelectorAll(".route-summary-item"))

    for (const [outerIndex, outerItem] of allItems.entries()) {
        outerItem.onclick = (e) => {
            e.stopPropagation()

            if (e.target.tagName === "A") return

            for (const [index, item] of allItems.entries()) {
                item.classList.toggle("route-summary-item-checked", index <= outerIndex)
            }
        }
    }
}

session.on("route", ({ route }) => {
    if (route) processRouteStops(route)
})

sumitBackBtn.onclick = () => switchView("edit")

// --- uploading and downloading ---

const pageElement = document.querySelector(".container-full-screen")
let uploading = false

// Uploading needs an OpenStreetMap login; everything else works without one.
export const updateUploadButton = () => {
    const label = submitUploadBtn.querySelector(".upload-label")
    if (uploading) {
        label.innerText = "Uploading…"
        submitUploadBtn.disabled = true
    } else if (getAccessToken()) {
        label.innerText = "Upload to OSM"
        submitUploadBtn.disabled = false
    } else if (loginAvailable()) {
        label.innerText = "Sign in to upload"
        submitUploadBtn.disabled = false
    } else {
        label.innerText = "Upload unavailable (sign-in is not configured)"
        submitUploadBtn.disabled = true
    }
}

updateUploadButton()

submitUploadBtn.onclick = () => {
    if (!getAccessToken()) {
        loginAndReturn({ toSummary: true })
        return
    }

    // no route of what is on the screen: nothing to upload
    if (!session.route || uploading) return

    const uploadRelationId = session.relationId
    const uploadEpoch = session.epoch
    setUploading(true)

    call("upload_osm", {
        relationId: uploadRelationId,
        route: session.route,
        tags: session.tags,
        relationVersion: session.baseVersion,
        accessToken: getAccessToken(),
    })
        .then((data) => {
            const changesetId = Number(data.changeset_id)
            const changesetLink = `<a href="https://www.openstreetmap.org/changeset/${changesetId}" target="_blank">${changesetId}</a>`
            const leftOpen = data.changeset_left_open
                ? `<br><br>The changeset could not be closed. OpenStreetMap closes it by itself after an hour.`
                : ""

            if (data.uncertain) {
                showMessage(
                    "warning",
                    "Upload not confirmed",
                    `OpenStreetMap did not answer in time, and changeset ${changesetLink} does not show the change. It may still go in.<br><br>Your changes are kept here. Look at the changeset before you upload again.${leftOpen}`,
                )
                return
            }
            if (!data.ok) {
                showMessage("danger", `Upload failed - ${data.error_code}`, escapeHtml(data.error_message) + leftOpen)
                return
            }

            showMessage(
                "success",
                "Upload successful",
                `The changeset ${changesetLink} has been uploaded.<br><br><i>Something broke? Use <a href="https://revert.monicz.dev/?changesets=${changesetId}" target="_blank">this tool</a> to revert it.</i>${leftOpen}`,
            )
            removeDraft(uploadRelationId)
            // only the relation that was uploaded is closed
            if (session.epoch === uploadEpoch) session.clear()
        })
        .catch((error) => {
            console.error(error)
            showMessage("danger", "Upload failed", describeErrorHtml(error))
        })
        .finally(() => setUploading(false))
}

// While an upload runs, the page cannot be used: an edit made then would be
// lost when the upload succeeds and the relation is closed.
const warnBeforeLeaving = (e) => e.preventDefault()

const setUploading = (value) => {
    uploading = value
    pageElement.inert = value
    document.body.classList.toggle("uploading", value)
    submitUploadBtn.querySelector(".spinner-border").classList.toggle("d-none", !value)
    if (value) window.addEventListener("beforeunload", warnBeforeLeaving)
    else window.removeEventListener("beforeunload", warnBeforeLeaving)
    updateUploadButton()
}

submitDownloadBtn.onclick = () => downloadOsmChange(submitDownloadBtn)
