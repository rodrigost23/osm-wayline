// The relation's tags in the edit view: all of them, editable as in Relatify, to
// change a value, add a tag ("+ Add tag") or take one off. Each is a
// change in the session like any other, with undo.
import { tagEntry } from "./core/history.ts"
import { STANDARD_KEYS, editRows, summaryRows, tagRows } from "./core/tagRows.ts"
import type { TagRow } from "./core/tagRows.ts"
import { isNeededTag, newKeyProblem, tagChangeProblem, tagValue } from "./engine/tags.ts"
import type { TagChanges, Tags } from "./engine/tags.ts"
import { session } from "./session.ts"
import { byId } from "./elements.ts"
import { iconSvg } from "./icons.ts"

const rowsElement = byId("edit-tags", HTMLElement)
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const tableElement = rowsElement.closest("table")!
const addRow = byId("edit-tags-add", HTMLTableRowElement)
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const addKey = addRow.querySelector("input[name=tag-key]") as HTMLInputElement
// TODO(ts-migration): the element is assumed to exist and to be of this kind, not checked
const addValue = addRow.querySelector("input[name=tag-value]") as HTMLInputElement
// TODO(ts-migration): a value is asserted not to be null or undefined, not checked
const addBtn = addRow.querySelector("button")!
const problemElement = byId("edit-tags-problem", HTMLElement)
const addTagBtn = byId("edit-tags-toggle", HTMLElement)
const showAllBtn = byId("edit-tags-show-all", HTMLElement)
// the tags shown: the common ones, the changed ones and the ones that cannot be taken off, or all
let showAll = false
let adding = false // the row for a new tag is open

let editing = false

// A row of the table and what brings it up to date with its tag. needed: the
// tags are being edited, and this one cannot be taken off.
type RowView = { row: HTMLTableRowElement; update: (row: TagRow, needed: boolean) => void }

const showProblem = (problem: string | null): void => {
    problemElement.innerText = problem ?? ""
    problemElement.classList.toggle("d-none", !problem)
}

// Gives the tag a value, or takes it off (null). Returns whether it could.
const setTag = (key: string, value: string | null): boolean => {
    const loaded = session.loaded()
    if (!loaded) throw new Error(`The tag ${key} is set, but no relation is loaded`)
    const problem = tagChangeProblem(loaded.tags, key, value)
    showProblem(problem)
    if (problem) return false

    const verb = value === null ? "Remove" : tagValue(loaded.tags, key) === null ? "Add" : "Change"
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
    // roundtrip is a choice of yes or no, as in Relatify; the other tags are text
    const input: HTMLInputElement | HTMLSelectElement = key === "roundtrip" ? element("select", "form-select form-select-sm") : element("input", "form-control form-control-sm")
    const original = element("div", "original")
    const buttonCell = element("td", "tag-button")
    const button = element("button", "btn btn-sm btn-link")
    const icon = element("span", "icon")

    if (input instanceof HTMLInputElement) {
        input.type = "text"
        input.spellcheck = false
        input.autocomplete = "off"
        input.placeholder = "—"
    } else for (const choice of ["", "yes", "no"]) input.add(new Option(choice === "" ? "—" : choice, choice))
    input.setAttribute("aria-label", `Value of ${key}`)
    row.dataset["key"] = key
    button.type = "button"
    icon.setAttribute("aria-hidden", "true")
    button.appendChild(icon)
    buttonCell.appendChild(button)
    // the colour of a route, as a swatch in front of its value (as Relatify shows it)
    const swatch = element("span", "swatch")
    swatch.setAttribute("aria-hidden", "true")
    const line = element("div", "value-line")
    line.append(swatch, text, input)
    valueCell.append(line, original)
    row.append(element("td", "key", key), valueCell, buttonCell)

    // a value that cannot be is put back: what is on the screen is what is uploaded
    input.onchange = () => {
        if (!session.tags) return
        const value = input.value.trim()
        // a field that was empty and still is: no tag, and nothing wrong
        if (value === "" && tagValue(session.tags, key) === null) {
            input.value = ""
            showProblem(null)
        } else if (!setTag(key, value === "" ? null : value)) input.value = tagValue(session.tags, key) ?? ""
        else input.value = value
    }

    button.onclick = () => {
        const loaded = session.loaded()
        if (!loaded) throw new Error(`The tag ${key} is changed, but no relation is loaded`)
        return setTag(key, tagValue(loaded.tags, key) === null ? tagValue(loaded.relationTags, key) : null)
    }

    let shown: string | null = null // the value in the input, so that what is being typed is left alone
    const update = ({ value, original: before }: TagRow, needed: boolean): void => {
        const empty = value === null && before === null // a field to fill in
        const removed = value === null && !empty
        row.className = empty ? "tag-empty" : removed ? "tag-removed" : value !== before ? "tag-changed" : ""
        // while editing, the standard tags stand out, and those to leave alone are greyed
        const standard = STANDARD_KEYS.includes(key)
        row.classList.toggle("tag-standard", editing && standard)
        row.classList.toggle("tag-other", editing && !standard && !needed)
        row.classList.toggle("tag-needed", needed)
        row.title = needed ? "The editor needs this tag: it cannot be taken off" : ""

        text.innerText = value ?? before ?? ""
        text.classList.toggle("d-none", editing && !removed)
        const colour = value !== null && key === "colour" && CSS.supports("color", value) ? value : null
        swatch.classList.toggle("d-none", colour === null)
        swatch.style.backgroundColor = colour ?? ""
        input.classList.toggle("d-none", !editing || removed)
        // a value that is not one of the choices is still shown, and kept until changed
        if (input instanceof HTMLSelectElement && value !== null && ![...input.options].some((option) => option.value === value)) input.add(new Option(value, value))
        if (shown !== value) input.value = value ?? ""
        shown = value

        original.innerText = empty || removed ? "" : before === null ? "new" : value !== before ? `was ${before}` : ""

        // no button for a tag that cannot be taken off, nor for a standard one (empty its field
        // to take it off, as in Relatify): the value gets its place
        const fixed = needed || standard
        buttonCell.classList.toggle("d-none", !editing || fixed)
        valueCell.colSpan = fixed ? 2 : 1
        icon.innerHTML = iconSvg(removed ? "undo" : "close")
        button.classList.toggle("invisible", empty)
        button.title = removed ? `Put the tag ${key} back` : `Remove the tag ${key}`
        button.setAttribute("aria-label", button.title)
    }

    return { row, update }
}

let shownRows: Map<string, RowView> = new Map() // key -> { row, update }

// Rows that stay are kept, not made again: one of them may have the focus.
const render = () => {
    const loaded = session.loaded()
    // the tags are always editable while a relation is loaded, as in Relatify
    editing = loaded !== null
    const all = loaded ? tagRows(loaded.relationTags, loaded.tags) : []
    const full = loaded ? editRows(all, loaded.tags) : summaryRows(all)
    const rows = loaded ? full.filter((row) => showAll || shownByDefault(row)) : full
    // as Relatify: the count is of the tags still hidden; nothing hidden, nothing to show
    const hidden = full.length - rows.length
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    showAllBtn.querySelector<HTMLElement>(".label")!.innerText = showAll ? "Show fewer tags" : `Show all tags (${hidden})`
    showAllBtn.classList.toggle("d-none", !loaded || (!showAll && hidden === 0))
    showAllBtn.setAttribute("aria-pressed", String(showAll))
    const before = shownRows
    shownRows = new Map<string, RowView>(rows.map(({ key }) => [key, before.get(key) ?? createRow(key)]))

    // The row for a new tag is where the tag will be: after the others, and
    // above those that cannot be taken off. It is always in the table, so that
    // it keeps the focus.
    const wanted: Element[] = []
    for (const row of rows) {
        const needed = loaded !== null && editing && isNeededTag(loaded.tags, row.key)
        if (needed && !wanted.includes(addRow)) wanted.push(addRow)
        const view = shownRows.get(row.key)
        if (!view) throw new Error(`The tag ${row.key} has no row`)
        view.update(row, needed)
        wanted.push(view.row)
    }

    if (!wanted.includes(addRow)) wanted.push(addRow)

    for (const child of [...rowsElement.children]) if (!wanted.includes(child)) child.remove()
    for (const [index, row] of wanted.entries()) if (rowsElement.children[index] !== row) rowsElement.insertBefore(row, rowsElement.children[index] ?? null)

    tableElement.classList.toggle("d-none", !editing && rows.length === 0)
    // the row for a new tag is there from "+ Add tag" until it is left empty
    addRow.classList.toggle("d-none", !editing || !adding)
    addTagBtn.classList.toggle("d-none", !editing)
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
    if (addRow.contains(e.relatedTarget as Node | null) || !document.hasFocus()) return
    // left empty, the row for a new tag closes
    if (addTag() && !addKey.value.trim() && !addValue.value.trim()) {
        adding = false
        render()
    }
})

// --- the button ---

// "+ Add tag" opens the row for a new tag, and puts the focus in its key
addTagBtn.onclick = () => {
    if (!addTag()) return
    // a new tag has no key yet, so it is only in reach with every tag shown (as in Relatify)
    adding = true
    showAll = true
    render()
    addKey.focus()
}

showAllBtn.onclick = () => {
    showAll = !showAll
    render()
}

// The tags shown without "Show all", as in Relatify: the standard fields, and those changed
// (so that no change goes unseen). The tags the editor needs wait behind "Show all".
const shownByDefault = (row: TagRow): boolean => STANDARD_KEYS.includes(row.key) || row.value !== row.original

const close = () => {
    adding = false
    addKey.value = ""
    addValue.value = ""
    showProblem(null)
}

session.on("load", ({ merge }) => {
    if (!merge) close()
    render()
})

session.on("edit", ({ changes }) => {
    if ((changes.tags?.length ?? 0) > 0) render()
})

session.on("clear", () => {
    close()
    render()
})
