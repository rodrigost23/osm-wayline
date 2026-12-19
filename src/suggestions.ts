// A list of earlier texts under a text field, to pick one from: it opens when the field is
// focused or clicked, empty or not, and narrows as the user types. The browser's own list
// (<datalist>) does not do this for a text area, nor look like the rest of the page.
//
// The field sits in an element with class "suggest-anchor"; the list is put in it, above the
// field (the fields of the review are at the bottom of the panel).
import { suggestionsFor } from "./engine/changeset.ts"

let counter = 0

// getTexts: the texts to choose from, most recent first, asked for each time the list opens
// typed: what the user has typed, to narrow the list by; the field's text unless told otherwise (a
// field filled in for the user has not been typed in)
export const attachSuggestions = (field: HTMLInputElement | HTMLTextAreaElement, getTexts: () => string[], typed: () => string = () => field.value): void => {
    const anchor = field.closest<HTMLElement>(".suggest-anchor")
    if (!anchor) throw new Error("A field with suggestions must be in an element with class suggest-anchor")

    const list = document.createElement("ul")
    list.className = "suggestions"
    list.id = `suggestions-${++counter}`
    list.setAttribute("role", "listbox")
    list.hidden = true
    anchor.append(list)

    field.setAttribute("role", "combobox")
    field.setAttribute("aria-autocomplete", "list")
    field.setAttribute("aria-controls", list.id)
    field.setAttribute("aria-expanded", "false")

    let active = -1
    const options = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>("li")]

    const highlight = (index: number): void => {
        active = index
        for (const [i, option] of options().entries()) {
            option.classList.toggle("suggestion-active", i === index)
            option.setAttribute("aria-selected", String(i === index))
            if (i === index) {
                option.scrollIntoView({ block: "nearest" })
                field.setAttribute("aria-activedescendant", option.id)
            }
        }
        if (index === -1) field.removeAttribute("aria-activedescendant")
    }

    const close = (): void => {
        list.hidden = true
        field.setAttribute("aria-expanded", "false")
        highlight(-1)
    }

    const choose = (text: string): void => {
        field.value = text
        // what listens to the field (a comment that is written, not made) hears it
        field.dispatchEvent(new Event("input", { bubbles: true }))
        close()
        field.focus()
    }

    const open = (): void => {
        const texts = suggestionsFor(getTexts(), typed())
        list.replaceChildren(
            ...texts.map((text, i) => {
                const option = document.createElement("li")
                option.id = `${list.id}-${i}`
                option.setAttribute("role", "option")
                option.setAttribute("aria-selected", "false")
                option.textContent = text
                option.title = text
                // before the field loses its focus, which would close the list first
                option.addEventListener("mousedown", (event) => event.preventDefault())
                option.addEventListener("click", () => choose(text))
                return option
            }),
        )
        const shown = texts.length > 0
        list.hidden = !shown
        field.setAttribute("aria-expanded", String(shown))
        highlight(-1)
    }

    field.addEventListener("focus", open)
    field.addEventListener("click", () => {
        if (list.hidden) open()
    })
    field.addEventListener("input", open)
    field.addEventListener("blur", close)
    // as an HTMLElement: on a field that is either of two kinds the event's type is not inferred
    const target: HTMLElement = field
    target.addEventListener("keydown", (event) => {
        if (list.hidden) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") open()
            return
        }
        const count = options().length
        if (event.key === "ArrowDown") {
            event.preventDefault()
            highlight((active + 1) % count)
        } else if (event.key === "ArrowUp") {
            event.preventDefault()
            highlight(active <= 0 ? count - 1 : active - 1)
        } else if (event.key === "Enter" && active !== -1) {
            // Enter only picks what was moved to: in a text area it is a new line otherwise
            event.preventDefault()
            choose(options()[active]?.textContent ?? "")
        } else if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            close()
        }
    })
}
