// The relation's tags, and the user's changes to them.
//
// Changes are { key: value }, with null for a tag that is taken off. They are
// kept apart from the tags, not as a finished set of tags: what is uploaded is
// the relation as it is on OpenStreetMap with only these tags changed.
import { TAG_MAX_LENGTH } from "./config.js"

// "bus" or "tram" for a PTv2 route relation that can be edited, otherwise null.
export const getRouteType = (tags) => {
    if (tags["public_transport:version"] !== "2") return null
    const type = tags.type
    if (!["route", "disused:route", "was:route"].includes(type)) return null
    const specifier = tags[type]
    if (specifier === "trolleybus") return "bus"
    return specifier === "bus" || specifier === "tram" ? specifier : null
}

// The tags that say which route it is: taking one off gets a warning.
export const DESCRIPTIVE_KEYS = ["name", "ref", "from", "to"]

// What a relation is called: its name, or its number.
export const nameOrRefOf = (tags) => (tags.name ?? tags.ref ?? "").trim()

// The value of a tag, or null without it. Keys are anyone's: "constructor" is
// not a tag of every relation.
export const tagValue = (tags, key) => (Object.hasOwn(tags, key) ? tags[key] : null)

// The tags with the changes made: changed ones keep their place, new ones come last.
export const applyTagChanges = (tags, changes) => {
    const result = new Map(Object.entries(tags))
    for (const [key, value] of Object.entries(changes)) {
        if (value === null) result.delete(key)
        else result.set(key, value)
    }
    return Object.fromEntries(result)
}

// The changes that change something in these tags.
export const effectiveTagChanges = (tags, changes) => Object.fromEntries(Object.entries(changes).filter(([key, value]) => tagValue(tags, key) !== value))

// OpenStreetMap counts characters, not UTF-16 units
const isTooLong = (text) => [...text].length > TAG_MAX_LENGTH

// Why a key is not one for a new tag, in words for the user, or null when it
// is. Only for new ones: a tag that the relation has can be changed, taken off
// and put back whatever its key looks like.
export const newKeyProblem = (tags, key) => {
    if (tagValue(tags, key) !== null) return `The relation already has the tag ${key}. Change its value in the table.`
    if (key.includes("=")) return "A key has no = in it. Put what comes after it in the field for the value."
    if (/\s/.test(key)) return "A key has no spaces in it. Most keys have _ there."
    return null
}

// Is it a tag that this editor cannot do without? Such a tag cannot be taken off.
export const isNeededTag = (tags, key) => tagValue(tags, key) !== null && getRouteType(applyTagChanges(tags, { [key]: null })) !== getRouteType(tags)

// Why a tag cannot get this value (null: be taken off), in words for the user,
// or null when it can. A change must leave a relation that this editor can
// open, of the kind the map was loaded for.
export const tagChangeProblem = (tags, key, value) => {
    if (key === "") return "A tag needs a key."
    if (value === "") return "A tag needs a value. To take the tag off, use the button next to it."
    if (isTooLong(key)) return `The key is longer than ${TAG_MAX_LENGTH} characters.`
    if (value !== null && isTooLong(value)) return `The value is longer than ${TAG_MAX_LENGTH} characters.`
    if (getRouteType(applyTagChanges(tags, { [key]: value })) !== getRouteType(tags))
        return `This editor needs the tag ${key} as it is to work on the route. Change it in another editor.`
    return null
}
