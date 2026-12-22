// Which tab of the edit view a route's warning belongs to (see engine/codes.ts). No DOM.
import {
    WARNING_END_NOT_REACHED,
    WARNING_MEMBER_NOT_FOUND,
    WARNING_MEMBER_WRONG_ROLE,
    WARNING_ROUTE_GAP,
    WARNING_STOPS_NOT_REACHED,
    WARNING_WAYS_AFTER_END,
    WARNING_WAYS_BEFORE_START,
    WARNING_WAYS_NOT_USED,
} from "../engine/codes.ts"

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
