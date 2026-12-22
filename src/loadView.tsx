// The load view: the form that opens a relation, and the list of unsaved changes.
import { render } from "preact"
import { call, describeError, onEngineStatus } from "./engineClient.ts"
import { listDrafts, loadDraft, relationIdOfDraftKey, removeDraft } from "./core/drafts.ts"
import type { Draft, DraftListing } from "./core/drafts.ts"
import type { QueryResult } from "./core/session.ts"
import type { DownloadHistory } from "./engine/overpass.ts"
import { Icon } from "./ui/Icon.tsx"
import { ListRow } from "./ui/ListRow.tsx"
import { rowAction } from "./ui/rowAction.ts"
import { escapeHtml, formatSavedAt, unsupportedWaysHtml } from "./core/text.ts"
import { confirmDialog } from "./confirmBox.ts"
import { showMessage } from "./messageBox.ts"
import { session } from "./session.ts"
import { wantSubmit } from "./views.ts"
import { byId } from "./elements.ts"

const loadRelationForm = byId("load-relation-form", HTMLFormElement)
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const loadRelationBtn = loadRelationForm.querySelector<HTMLButtonElement>("button[type=submit]")!
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const relationIdInput = loadRelationForm.querySelector<HTMLInputElement>("input[name=relation-id]")!
const draftsElement = byId("drafts", HTMLElement)
const draftsList = byId("drafts-list", HTMLElement)
const engineStatus = byId("engine-status", HTMLElement)

relationIdInput.focus()

// the event of the relation ID input, whose target is that input
relationIdInput.addEventListener("input", (e: Event & { target: any }) => {
    const match = relationIdInput.value.match(/\d+/)
    e.target.value = match !== null ? match[0] : ""
})

loadRelationForm.addEventListener("submit", (e) => {
    e.preventDefault()
    loadRelation(Number.parseInt(relationIdInput.value), { restoreDraft: true })
})

// Puts a relation ID into the form, as from the page's address.
export const prefillRelationId = (id: number): void => {
    relationIdInput.value = `${id}`
}

// Which relation is being opened: in the line under the heading, in the colour of the action
// (it takes the place of the subtitle, so the heading keeps its size), with the Load button's
// spinner and a thin progress bar under the heading. The rest of the form waits.
const openingSub = byId("load-title-sub", HTMLElement)
const openingProgress = byId("load-progress", HTMLElement)
const findRoutes = byId("find-routes", HTMLElement)
const reloadRoutes = byId("find-routes-reload", HTMLButtonElement)
const entryLists = byId("entry-lists", HTMLElement)
// what the line under the heading says while no relation is being opened: what the view opens,
// then how much of what a search found is listed (see showListed)
let idleSub = openingSub.textContent
// The relation that is being opened, or null. Its rows in the lists are in the colour of the
// action, with a spinner, and say "Opening…" where they said what else there is to say.
let openingId: number | null = null
const openingListeners: (() => void)[] = []
export const openingRelation = (): number | null => openingId
export const onOpeningChange = (listener: () => void): void => {
    openingListeners.push(listener)
}

// Says under the heading how much of what a search found is listed. It waits there while a
// relation is being opened, and comes back after.
export const showListed = (text: string): void => {
    idleSub = text
    if (openingId === null) openingSub.textContent = text
}

const showOpening = (id: number | null = null): void => {
    const opening = id !== null
    openingId = id
    openingSub.textContent = opening ? `Opening relation ${openingId}…` : idleSub
    openingSub.classList.toggle("title-sub-busy", opening)
    openingProgress.setAttribute("aria-hidden", opening ? "false" : "true")
    openingProgress.classList.toggle("view-progress-active", opening)

    // while it opens, the rest of the view waits, dimmed
    for (const element of [findRoutes, reloadRoutes, entryLists, draftsElement]) {
        element.inert = opening
        element.classList.toggle("is-waiting", opening)
    }

    renderDraftsList()
    for (const listener of openingListeners) listener()
}

// Loads the relation; with restoreDraft, unsaved changes to it are restored.
export const loadRelation = (id: number, { restoreDraft }: { restoreDraft: boolean }): void => {
    if (loadRelationBtn.classList.contains("is-loading")) return

    session.open(id)
    const epoch = session.epoch
    showOpening(id)
    relationIdInput.value = `${id}`
    relationIdInput.disabled = true
    // the label stays in place, hidden under the spinner (see .is-loading in theme.css), so the
    // button never changes size
    loadRelationBtn.classList.add("is-loading")
    loadRelationBtn.setAttribute("aria-busy", "true")

    // A draft is restored on fresh data: the same map cells are downloaded
    // again, and the saved decisions put back.
    const draft = restoreDraft ? loadDraft(id) : null
    const request = draft?.downloadHistory
        // TODO(ts-migration): a draft keeps its download history untyped, so it is cast
        ? { relationId: id, downloadHistory: draft.downloadHistory as DownloadHistory, downloadTargets: [], reload: true }
        : { relationId: id }

    // whether the draft is why it failed: it said what to download, or it
    // was being put back on what was downloaded
    let draftInvolved = Boolean(request.downloadHistory)

    call("query", request)
        .then((data) => {
            draftInvolved = Boolean(draft)
            // TODO(ts-migration): the engine's query result does not match QueryResult in core, so it is cast
            session.load(data as unknown as QueryResult, draft)
            draftInvolved = false
            if ((data.unsupportedWays?.length ?? 0) > 0) showUnsupportedWays(id, data.unsupportedWays)
        })
        .catch((error) => {
            console.error(error)
            wantSubmit(false)
            // Nothing is open: a draft that was put back in part must not
            // carry over into the next attempt (its base version, its history).
            if (session.epoch === epoch) session.clear()
            // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
            if (draftInvolved) showRestoreFailed(id, draft!, error)
            else showMessage("danger", "Relation load failed", escapeHtml(describeError(error)))
        })
        .finally(() => {
            showOpening()
            relationIdInput.disabled = false
            loadRelationBtn.classList.remove("is-loading")
            loadRelationBtn.setAttribute("aria-busy", "false")
        })
}

// The relation's route uses ways the editor cannot route along, such as
// footways. They are kept in the member list, but the route cannot pass along
// them, so the user is told, and sent to look at them.
const showUnsupportedWays = (id: number, ways: Parameters<typeof unsupportedWaysHtml>[0]): void =>
    showMessage(
        "warning",
        "This route uses ways the editor cannot follow",
        `Relation #${id} has ways in its route that are not roads or tracks this editor can route along, such as footways. ` +
            `Editing routes that use them is not supported yet.<br><br>` +
            `They are kept where they are in the member list, but the route worked out here cannot pass along them, ` +
            `so it may stop at one, or start or end beside it. Review these ways on OpenStreetMap before you go on:` +
            unsupportedWaysHtml(ways),
    )

// Opening a relation with unsaved changes puts them back on map data that is
// downloaded again. When that fails, it would fail the same way every time the
// relation is opened, so the user is told that the changes are why, and can
// try again (the failure may pass, as a server that is down does) or open the
// relation without them.
const showRestoreFailed = (id: number, draft: Draft, error: unknown): void =>
    showMessage(
        "danger",
        "Your unsaved changes could not be restored",
        `Relation #${id} has unsaved changes from ${escapeHtml(formatSavedAt(draft.savedAt))}. ` +
            `Opening it downloads its map data again and puts your changes back on it, and that failed:` +
            `<br><br>${escapeHtml(describeError(error))}<br><br>` +
            `You can try again, or discard your changes to open the relation as it is on OpenStreetMap.`,
        {
            actions: [
                { label: "Try again", className: "btn-primary", onClick: () => loadRelation(id, { restoreDraft: true }) },
                {
                    label: "Discard my changes and open",
                    className: "btn-outline-danger",
                    onClick: () => {
                        removeDraft(id)
                        renderDraftsList()
                        loadRelation(id, { restoreDraft: false })
                    },
                },
            ],
        },
    )

const discardDraft = async (relationId: number): Promise<void> => {
    const go = await confirmDialog({
        title: "Discard your changes?",
        body: `Your unsaved changes to relation ${relationId} will be lost.`,
        confirmLabel: "Discard changes",
    })
    if (!go) return
    removeDraft(relationId)
    renderDraftsList()
}

// An unsaved change: "#id · name" and when it was saved, which opens it, and a button that
// discards it. While it opens, the spinner takes that button's place.
const DraftRow = ({ draft }: { draft: DraftListing }) => {
    const opening = openingId === draft.relationId
    return (
        <ListRow
            class={opening ? "route-row draft-row is-opening" : "route-row draft-row"}
            title="Continue editing"
            end={
                !opening && (
                    <button
                        type="button"
                        class="btn-round draft-discard"
                        title="Discard these changes"
                        aria-label={`Discard your unsaved changes to relation ${draft.relationId}`}
                        onClick={() => discardDraft(draft.relationId)}
                    >
                        <Icon name="close" />
                    </button>
                )
            }
            {...rowAction(() => loadRelation(draft.relationId, { restoreDraft: true }))}
        >
            <span class="list-row-title">
                <span class="draft-id">#{draft.relationId}</span>
                {draft.nameOrRef && ` · ${draft.nameOrRef}`}
            </span>
            <span class="list-row-sub">{opening ? "Opening…" : `saved ${formatSavedAt(draft.savedAt)}`}</span>
        </ListRow>
    )
}

// Lists the drafts on the load view, so changes can be found again after a
// crash or a power cut without remembering the relation ID.
const renderDraftsList = (): void => {
    const drafts = listDrafts()
    draftsElement.classList.toggle("d-none", drafts.length === 0)
    render(
        <>
            {drafts.map((draft) => (
                <DraftRow key={draft.relationId} draft={draft} />
            ))}
        </>,
        draftsList,
    )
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
