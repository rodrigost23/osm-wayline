// What a changeset says by default. The page shows it in the review, to be written over, and the
// engine uses it when the user wrote no comment (see upload_osm in engine.ts).
import type { Tags } from "./tags.ts"

export const makeComment = (relationId: number | string, tags: Tags): string => {
    const name = tags["name"] ?? ""
    let ref = tags["ref"] ?? ""

    // only include ref if it's not already in the name
    if (ref && name.includes(ref)) ref = ""

    if (name && ref) return `Updated route: ${ref} ${name}, #${relationId}`
    if (name || ref) return `Updated route: ${name || ref}, #${relationId}`
    return `Updated route #${relationId}`
}
