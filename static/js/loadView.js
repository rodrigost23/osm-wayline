// The load view: the form that opens a relation, and the list of unsaved changes.
import { call, describeError, onEngineStatus } from "./api.js"
import { listDrafts, loadDraft, relationIdOfDraftKey, removeDraft } from "./core/drafts.js"
import { escapeHtml, formatSavedAt } from "./core/text.js"
import { showMessage } from "./messageBox.js"
import { session } from "./session.js"
import { wantSubmit } from "./views.js"

const busAnimationElement = document.getElementById("bus-animation")
const loadRelationForm = document.getElementById("load-relation-form")
const loadRelationBtn = loadRelationForm.querySelector("button[type=submit]")
const relationIdInput = loadRelationForm.querySelector("input[name=relation-id]")
const loadTitle = document.getElementById("load-title")
const loadTitleSub = document.getElementById("load-title-sub")
const draftsElement = document.getElementById("drafts")
const draftsList = document.getElementById("drafts-list")
const engineStatus = document.getElementById("engine-status")

relationIdInput.focus()

relationIdInput.addEventListener("input", (e) => {
    const match = relationIdInput.value.match(/\d+/)
    e.target.value = match !== null ? match[0] : ""
})

loadRelationForm.addEventListener("submit", (e) => {
    e.preventDefault()
    loadRelation(Number.parseInt(relationIdInput.value), { restoreDraft: true })
})

// Puts a relation ID into the form, as from the page's address.
export const prefillRelationId = (id) => {
    relationIdInput.value = `${id}`
}

// What the view is for, or the relation that is being opened.
const defaultTitle = loadTitle.innerText
const showTitle = (openingId = null) => {
    loadTitle.innerText = openingId === null ? defaultTitle : `Opening relation #${openingId}…`
    loadTitleSub.classList.toggle("d-none", openingId !== null)
}

// Loads the relation; with restoreDraft, unsaved changes to it are restored.
export const loadRelation = (id, { restoreDraft }) => {
    if (loadRelationBtn.classList.contains("is-loading")) return

    session.open(id)
    showTitle(id)
    relationIdInput.value = `${id}`
    relationIdInput.disabled = true
    loadRelationBtn.classList.add("btn-secondary")
    loadRelationBtn.classList.add("is-loading")
    loadRelationBtn.innerHTML = busAnimationElement.innerHTML

    // A draft is restored on fresh data: the same map cells are downloaded
    // again, and the saved decisions put back.
    const draft = restoreDraft ? loadDraft(id) : null
    const request = draft?.downloadHistory
        ? { relationId: id, downloadHistory: draft.downloadHistory, downloadTargets: [], reload: true }
        : { relationId: id }

    call("query", request)
        .then((data) => {
            session.load(data, draft)
        })
        .catch((error) => {
            console.error(error)
            wantSubmit(false)
            showMessage("danger", "Relation load failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            showTitle()
            relationIdInput.disabled = false
            loadRelationBtn.classList.remove("btn-secondary")
            loadRelationBtn.classList.remove("is-loading")
            loadRelationBtn.innerHTML = "Load"
        })
}

// Lists the drafts on the load view, so changes can be found again after a
// crash or a power cut without remembering the relation ID.
const renderDraftsList = () => {
    const drafts = listDrafts()
    draftsList.innerHTML = ""
    draftsElement.classList.toggle("d-none", drafts.length === 0)

    for (const draft of drafts) {
        const item = document.createElement("div")
        item.className = "list-group-item d-flex align-items-center p-0"

        const open = document.createElement("button")
        open.className = "btn btn-link btn-sm text-start text-decoration-none flex-grow-1 px-2 py-1"
        open.title = "Continue editing"
        const name = document.createElement("div")
        name.innerText = draft.nameOrRef ? `#${draft.relationId} · ${draft.nameOrRef}` : `#${draft.relationId}`
        const savedAt = document.createElement("div")
        savedAt.className = "text-muted"
        savedAt.innerText = `saved ${formatSavedAt(draft.savedAt)}`
        open.append(name, savedAt)
        open.onclick = () => loadRelation(draft.relationId, { restoreDraft: true })

        const discard = document.createElement("button")
        discard.className = "btn btn-sm btn-link text-danger text-decoration-none px-2"
        discard.title = "Discard these changes"
        discard.innerHTML = '<span class="ph ph-x" aria-hidden="true"></span>'
        discard.onclick = () => {
            if (!confirm(`Discard your unsaved changes to relation ${draft.relationId}?`)) return
            removeDraft(draft.relationId)
            renderDraftsList()
        }

        item.append(open, discard)
        draftsList.appendChild(item)
    }
}

renderDraftsList()

// drafts saved, uploaded or discarded in another tab or window
window.addEventListener("storage", (e) => {
    if (e.key === null || relationIdOfDraftKey(e.key) !== null) renderDraftsList()
})

// The engine starts in a moment; this mostly shows when it could not.
onEngineStatus((status) => {
    const text = {
        starting: "Starting…",
        ready: "",
        failed: `Could not start: ${status.detail}`,
    }[status.stage]

    engineStatus.innerText = text
    engineStatus.classList.toggle("d-none", text === "")
    engineStatus.classList.toggle("text-danger", status.stage === "failed")
})

// the list is shown again when a relation is closed, with its draft if it has one
session.on("clear", renderDraftsList)
