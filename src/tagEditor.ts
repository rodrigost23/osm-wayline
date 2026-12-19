// The relation's tags in the edit view: a few of them to read, and all of them
// with "Edit tags", to change a value, add a tag or take one off. Each is a
// change in the session like any other, with undo.
import { tagEntry } from "./core/history.ts"
import { STANDARD_KEYS, editRows, summaryRows, tagRows } from "./core/tagRows.ts"
import type { TagRow } from "./core/tagRows.ts"
import { isNeededTag, newKeyProblem, tagChangeProblem, tagValue } from "./engine/tags.ts"
import type { TagChanges, Tags } from "./engine/tags.ts"
import { session } from "./session.ts"

// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const rowsElement = document.getElementById("edit-tags") as HTMLElement
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const tableElement = rowsElement.closest("table")!
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const addRow = document.getElementById("edit-tags-add") as HTMLTableRowElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const addKey = addRow.querySelector("input[name=tag-key]") as HTMLInputElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const addValue = addRow.querySelector("input[name=tag-value]") as HTMLInputElement
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const addBtn = addRow.querySelector("button")!
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const problemElement = document.getElementById("edit-tags-problem") as HTMLElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const toggleBtn = document.getElementById("edit-tags-toggle") as HTMLElement

let editing = false

// A row of the table and what brings it up to date with its tag.
type RowView = { row: HTMLTableRowElement; update: (row: TagRow) => void }

const showProblem = (problem: string | null): void => {
    problemElement.innerText = problem ?? ""
    problemElement.classList.toggle("d-none", !problem)
}

// Gives the tag a value, or takes it off (null). Returns whether it could.
const setTag = (key: string, value: string | null): boolean => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const problem = tagChangeProblem(session.tags!, key, value)
    showProblem(problem)
    if (problem) return false

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const verb = value === null ? "Remove" : tagValue(session.tags!, key) === null ? "Add" : "Change"
    // TODO(ts-migration): tagEntry wants relation tags that are not null, which the session type does not promise
    session.commit(tagEntry(`${verb} tag ${key}`, key, value, session as { relationTags: Tags; tagChanges: TagChanges }))
    return true
}

// --- the rows ---

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] => {
    const result = document.createElement(tag)
    result.className = className
    result.innerText = text
    return result
}

const createRow = (key: string): RowView => {
    const row = document.createElement("tr")
    const valueCell = element("td", "value")
    const text = element("span", "")
    const input = element("input", "form-control form-control-sm")
    const original = element("div", "original")
    const buttonCell = element("td", "tag-button")
    const button = element("button", "btn btn-sm btn-link")
    const icon = element("span", "icon")

    input.type = "text"
    input.spellcheck = false
    input.autocomplete = "off"
    input.placeholder = "not set"
    input.setAttribute("aria-label", `Value of ${key}`)
    button.type = "button"
    icon.setAttribute("aria-hidden", "true")
    button.appendChild(icon)
    buttonCell.appendChild(button)
    valueCell.append(text, input, original)
    row.append(element("td", "key", key), valueCell, buttonCell)

    // a value that cannot be is put back: what is on the screen is what is uploaded
    input.onchange = () => {
        if (!session.tags) return
        const value = input.value.trim()
        // a field that was empty and still is: no tag, and nothing wrong
        if (value === "" && tagValue(session.tags, key) === null) {
            input.value = ""
            showProblem(null)
        } else if (!setTag(key, value)) input.value = tagValue(session.tags, key) ?? ""
        else input.value = value
    }

    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    button.onclick = () => setTag(key, tagValue(session.tags!, key) === null ? tagValue(session.relationTags!, key) : null)

    let shown: string | null = null // the value in the input, so that what is being typed is left alone
    const update = ({ value, original: before }: TagRow): void => {
        const empty = value === null && before === null // a field to fill in
        const removed = value === null && !empty
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        const needed = editing && isNeededTag(session.tags!, key)
        row.className = empty ? "tag-empty" : removed ? "tag-removed" : value !== before ? "tag-changed" : ""
        // while editing, the standard tags stand out, and those to leave alone are greyed
        const standard = STANDARD_KEYS.includes(key)
        row.classList.toggle("tag-standard", editing && standard)
        row.classList.toggle("tag-other", editing && !standard && !needed)
        row.classList.toggle("tag-needed", needed)
        row.title = needed ? "The editor needs this tag: it cannot be taken off" : ""

        text.innerText = value ?? before ?? ""
        text.classList.toggle("d-none", editing && !removed)
        input.classList.toggle("d-none", !editing || removed)
        if (shown !== value) input.value = value ?? ""
        shown = value

        original.innerText = empty || removed ? "" : before === null ? "new" : value !== before ? `was ${before}` : ""

        // no button for a tag that cannot be taken off: the value gets its place
        buttonCell.classList.toggle("d-none", !editing || needed)
        valueCell.colSpan = needed ? 2 : 1
        icon.textContent = removed ? "undo" : "close"
        button.classList.toggle("invisible", empty)
        button.title = removed ? `Put the tag ${key} back` : `Remove the tag ${key}`
        button.setAttribute("aria-label", button.title)
    }

    return { row, update }
}

let shownRows: Map<string, RowView> = new Map() // key -> { row, update }

// Rows that stay are kept, not made again: one of them may have the focus.
const render = () => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const all = session.tags ? tagRows(session.relationTags!, session.tags) : []
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    const rows = editing ? editRows(all, session.tags!) : summaryRows(all)
    const before = shownRows
    shownRows = new Map<string, RowView>(rows.map(({ key }) => [key, before.get(key) ?? createRow(key)]))

    // The row for a new tag is where the tag will be: after the others, and
    // above those that cannot be taken off. It is always in the table, so that
    // it keeps the focus.
    const wanted: Element[] = []
    for (const row of rows) {
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        if (editing && isNeededTag(session.tags!, row.key) && !wanted.includes(addRow)) wanted.push(addRow)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        shownRows.get(row.key)!.update(row)
        // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
        wanted.push(shownRows.get(row.key)!.row)
    }

    if (!wanted.includes(addRow)) wanted.push(addRow)

    for (const child of [...rowsElement.children]) if (!wanted.includes(child)) child.remove()
    for (const [index, row] of wanted.entries()) if (rowsElement.children[index] !== row) rowsElement.insertBefore(row, rowsElement.children[index] ?? null)

    tableElement.classList.toggle("d-none", !editing && rows.length === 0)
    addRow.classList.toggle("d-none", !editing)
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    toggleBtn.querySelector<HTMLElement>(".label")!.innerText = editing ? "Done" : "Edit tags"
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    toggleBtn.querySelector(".icon")!.textContent = editing ? "check" : "edit"
}

// --- a new tag ---

// Returns false when what was filled in is not a tag that can be added.
const addTag = (): boolean => {
    const key = addKey.value.trim()
    const value = addValue.value.trim()
    if (!session.tags || (!key && !value)) return true

    const problem = newKeyProblem(session.tags, key)
    if (problem) {
        showProblem(problem)
        return false
    }
    if (!setTag(key, value)) return false

    addKey.value = ""
    addValue.value = ""
    return true
}

addBtn.onclick = () => {
    if (addTag()) addKey.focus()
}

addRow.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.target === addBtn) return
    e.preventDefault()
    if (e.target === addKey && !addValue.value.trim()) addValue.focus()
    else if (addTag()) addKey.focus()
})

// What was filled in is not forgotten when the user goes on to something else.
addRow.addEventListener("focusout", (e) => {
    // TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
    if (!addRow.contains(e.relatedTarget as Node | null) && document.hasFocus()) addTag()
})

// --- the button ---

toggleBtn.onclick = () => {
    if (editing && !addTag()) return
    editing = !editing
    showProblem(null)
    render()
}

const close = () => {
    editing = false
    addKey.value = ""
    addValue.value = ""
    showProblem(null)
}

session.on("load", ({ merge }) => {
    if (!merge) close()
    render()
})

session.on("edit", ({ changes }) => {
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    if (changes.tags?.length! > 0) render()
})

session.on("clear", () => {
    close()
    render()
})
