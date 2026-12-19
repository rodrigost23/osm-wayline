// Unsaved changes (see core/drafts.ts). Once the user changes something, every
// change is saved as a draft until it is uploaded or discarded. Each relation
// has its own draft; two tabs with the same relation open share one.
import { relationIdOfDraftKey, saveDraft } from "./core/drafts.ts"
import { session } from "./session.ts"

let saveFailed = false
const failureListeners: (() => void)[] = []

// listener(): called when saving stops working (not for every failed save after that).
export const onDraftSaveFailure = (listener: () => void): number => failureListeners.push(listener)

export const saveCurrentDraft = (): void => {
    const content = session.toDraft()
    if (!content) return

    // when there is no room for the undo history, the changes go without it
    const saved = saveDraft({ ...content.draft, history: content.history }) || saveDraft(content.draft)

    if (!saved && !saveFailed) for (const listener of failureListeners) listener()
    saveFailed = !saved
}

// Every change the user makes is saved straight away.
session.on("edit", saveCurrentDraft)

session.on("clear", () => {
    saveFailed = false
})

// --- the same relation in another tab ---

export type DraftElsewhereListener = (change: { removed: boolean }) => void

const elsewhereListeners: DraftElsewhereListener[] = []

// listener({ removed }): called when another tab or window saves the draft of
// the relation open here (removed: false), which replaces the changes saved
// from here, or removes it (removed: true), by uploading or discarding them.
export const onDraftChangedElsewhere = (listener: DraftElsewhereListener): number => elsewhereListeners.push(listener)

// The browser tells every other page of the site when storage is changed.
window.addEventListener("storage", (e) => {
    const relationId = relationIdOfDraftKey(e.key)
    if (relationId === null || relationId !== session.relationId) return
    for (const listener of elsewhereListeners) listener({ removed: e.newValue === null })
})
