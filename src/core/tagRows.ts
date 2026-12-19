// The rows of the tag table in the edit view. No DOM.
import { isNeededTag } from "../engine/tags.ts"

export type Tags = Record<string, string>

// A row of the table: value is the tag as it is now, original as it is on OpenStreetMap.
export type TagRow = { key: string; value: string | null; original: string | null }

// Shown without editing the tags, in this order.
const INTERESTING_KEYS = ["fixme", "note", "ref", "from", "via", "to", "network", "operator", "roundtrip"]

// The tags that every route is asked for while the tags are being edited, in
// this order, as Relatify's relation panel lists them: the fields that iD and
// Rapid show for a bus, trolleybus or tram route (the presets type/route/* of
// @openstreetmap/id-tagging-schema), and the colour and roundtrip.
export const STANDARD_KEYS = ["name", "ref", "from", "via", "to", "network", "operator", "colour", "roundtrip"]

// Every tag, in the order the relation has them, then those the user added:
// [{ key, value, original }]. value: as it is now; original: as it is on
// OpenStreetMap; either is null without the tag. A tag that was taken off
// keeps its row, with the value null.
export const tagRows = (relationTags: Tags, tags: Tags): TagRow[] => {
    const keys = new Set([...Object.keys(relationTags), ...Object.keys(tags)])
    // TODO(ts-migration): cast to string, not checked
    const valueIn = (from: Tags, key: string) => (Object.hasOwn(from, key) ? (from[key] as string) : null)
    return [...keys].map((key) => ({ key, value: valueIn(tags, key), original: valueIn(relationTags, key) }))
}

// The rows to show while the tags are being edited: the standard ones, also
// those the relation does not have (value and original are both null: a field
// to fill in), then all the others, and last the tags that cannot be taken off,
// which there is hardly ever a reason to touch. tags: as they are now.
export const editRows = (rows: TagRow[], tags: Tags): TagRow[] => {
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const standard: TagRow[] = STANDARD_KEYS.map((key) => byKey.get(key) ?? { key, value: null, original: null })
    const others = rows.filter((row) => !STANDARD_KEYS.includes(row.key))
    const needed = others.filter((row) => isNeededTag(tags, row.key))
    return [...standard, ...others.filter((row) => !needed.includes(row)), ...needed]
}

// The few rows to show when the tags are not being edited: the interesting
// ones, and everything the user changed, so that no change goes unseen.
export const summaryRows = (rows: TagRow[]): TagRow[] => {
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const interesting = INTERESTING_KEYS.map((key) => byKey.get(key)).filter((row): row is TagRow => Boolean(row))
    return [...interesting, ...rows.filter((row) => row.value !== row.original && !INTERESTING_KEYS.includes(row.key))]
}
