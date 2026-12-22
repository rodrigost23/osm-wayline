// What a route's warnings (see engine/codes.ts) mean for the edit view: the tab they belong
// to, the rows they mark, and which are one problem together. No DOM.
import {
    SEVERITY_HIGH,
    WARNING_DOUBLED_BACK,
    WARNING_END_NOT_REACHED,
    WARNING_MEMBER_NOT_FOUND,
    WARNING_MEMBER_WRONG_ROLE,
    WARNING_ROUTE_GAP,
    WARNING_STOPS_FAR_AWAY,
    WARNING_STOPS_NOT_REACHED,
    WARNING_TURN_RESTRICTION_AVOIDED,
    WARNING_TURN_RESTRICTION_BROKEN,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
} from "../engine/codes.ts"
import type { LatLng } from "../engine/geo.ts"
import type { Warning } from "../engine/warnings.ts"

export type ProblemTab = "stops" | "ways"

// the errors that have a place in a list; the others are about the route as a whole
const TAB_OF: Record<string, ProblemTab> = {
    [WARNING_MEMBER_NOT_FOUND]: "stops",
    [WARNING_MEMBER_WRONG_ROLE]: "stops",
    [WARNING_STOPS_NOT_REACHED]: "stops",
    [WARNING_ROUTE_GAP]: "ways",
    [WARNING_WAYS_NOT_USED]: "ways",
    [WARNING_WAYS_AFTER_END]: "ways",
    [WARNING_WAYS_BEFORE_START]: "ways",
    [WARNING_END_NOT_REACHED]: "ways",
}

export const problemTabOf = (code: string): ProblemTab | null => TAB_OF[code] ?? null

// Why a row of a list is marked. code: of the warning it is from. setThere: the route can
// be made to start or end at the given piece of this way.
export type Mark = { tone: "error" | "warning"; code: string; note: string; setThere?: "start" | "end"; piece?: string }

const markOf = (warning: Warning, note: string): Mark => ({ tone: warning.severity === SEVERITY_HIGH ? "error" : "warning", code: warning.code, note })

const add = (marks: Map<string, Mark[]>, key: string, mark: Mark): void => {
    marks.set(key, [...(marks.get(key) ?? []), mark])
}

// The marks of the ways, by piece id. The ways a route leaves out have their own flag (see
// core/wayList.ts). endWayId: the way the route is to end at.
export const wayMarks = (warnings: Warning[], endWayId: string | null): Map<string, Mark[]> => {
    const marks = new Map<string, Mark[]>()
    for (const warning of warnings) {
        const ids = warning.extra.map(String)
        if (warning.code === WARNING_WAYS_AFTER_END || warning.code === WARNING_WAYS_BEFORE_START) {
            const atEnd = warning.code === WARNING_WAYS_AFTER_END
            // the first of them is where the route may really end, or start
            for (const [index, id] of ids.entries()) {
                const mark = markOf(warning, atEnd ? "Goes on past the End" : "Comes before the Start")
                add(marks, id, index === 0 ? { ...mark, setThere: atEnd ? "end" : "start", piece: id } : mark)
            }
        } else if (warning.code === WARNING_END_NOT_REACHED && endWayId !== null) {
            add(marks, endWayId, markOf(warning, "The route cannot reach this End"))
        } else if (warning.code === WARNING_DOUBLED_BACK) {
            for (const id of ids) add(marks, id, markOf(warning, "Driven out and back with no stop"))
        } else if (warning.code === WARNING_TURN_RESTRICTION_BROKEN) {
            for (const id of warning.ways ?? []) add(marks, id, markOf(warning, `Forbidden turn into it (restriction ${ids[0]})`))
        } else if (warning.code === WARNING_TURN_RESTRICTION_AVOIDED) {
            for (const id of warning.ways ?? []) add(marks, id, markOf(warning, `Turn restriction ${ids[0]} keeps the route off it`))
        }
    }
    return marks
}

// The marks of the stops, by the typed id the warnings name them by ("node/104").
export const stopMarks = (warnings: Warning[]): Map<string, Mark[]> => {
    const marks = new Map<string, Mark[]>()
    for (const warning of warnings) {
        const note =
            warning.code === WARNING_STOPS_NOT_REACHED ? "Not served by the route" : warning.code === WARNING_STOPS_FAR_AWAY ? "More than 120 m from the route" : null
        if (note !== null) for (const key of warning.extra) add(marks, String(key), markOf(warning, note))
    }
    return marks
}

// The forbidden turns, or the ways that turn restrictions block, as one problem: its title
// and all the ways; null when there is no such warning. Ways blocked by a restriction are
// left out when each already has an error of its own.
export const turnsTogether = (warnings: Warning[], code: string): { title: string; ways: string[] } | null => {
    const turns = warnings.filter((warning) => warning.code === code)
    const [first] = turns
    if (!first) return null
    const ways = [...new Set(turns.flatMap((turn) => turn.ways ?? []))]
    if (code === WARNING_TURN_RESTRICTION_BROKEN) {
        return { title: turns.length === 1 ? first.title : `The route makes ${turns.length} forbidden turns`, ways }
    }
    const inError = new Set(warnings.filter((warning) => warning.severity === SEVERITY_HIGH).flatMap((warning) => warning.extra.map(String)))
    if (ways.every((way) => inError.has(way))) return null
    return { title: turns.length === 1 ? first.title : `Turn restrictions block ${ways.length} ${ways.length === 1 ? "way" : "ways"}`, ways }
}

// The gaps of a route as one problem, when there is more than one: its title, the pieces on
// either side of the first gap, and the ends of them all. A gap whose ends are not known has
// the point it is at.
export const gapsTogether = (warnings: Warning[]): { title: string; first: Warning["extra"]; ends: LatLng[] } | null => {
    const gaps = warnings.filter((warning) => warning.code === WARNING_ROUTE_GAP)
    const [first] = gaps
    if (!first || gaps.length < 2) return null
    return {
        title: `The route is broken in ${gaps.length} places`,
        first: first.extra,
        ends: gaps.flatMap((gap) => (gap.ends?.length ? gap.ends : gap.at ? [gap.at] : [])),
    }
}
