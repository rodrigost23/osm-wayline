// What a changeset says by default. The page shows it in the review, to be written over, and the
// engine uses it when the user wrote no comment (see upload_osm in engine.ts).
import type { Tags } from "./tags.ts"

export const SUGGESTION_LIMIT = 20

// The texts a user wrote before, from their changesets as OpenStreetMap lists them (newest first):
// each text once, blank ones left out, no more than the limit.
export const distinctTexts = (texts: readonly (string | undefined | null)[], limit = SUGGESTION_LIMIT): string[] => {
    const seen = new Set<string>()
    for (const text of texts) {
        const value = text?.trim()
        if (value) seen.add(value)
        if (seen.size >= limit) break
    }
    return [...seen]
}

// What is offered for what is typed: everything before anything is typed; then what holds the
// typed text, wherever, whatever the case; never exactly what is already there.
export const suggestionsFor = (list: readonly string[], typed: string): string[] => {
    const wanted = typed.trim().toLowerCase()
    return list.filter((text) => text.toLowerCase() !== wanted && (wanted === "" || text.toLowerCase().includes(wanted)))
}

export const makeComment =(relationId: number | string, tags: Tags): string => {
    const name = tags["name"] ?? ""
    let ref = tags["ref"] ?? ""

    // only include ref if it's not already in the name
    if (ref && name.includes(ref)) ref = ""

    if (name && ref) return `Updated route: ${ref} ${name}, #${relationId}`
    if (name || ref) return `Updated route: ${name || ref}, #${relationId}`
    return `Updated route #${relationId}`
}
