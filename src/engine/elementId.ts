// Ways are cut into pieces at intersections. A piece's id is "123_2_5": piece 2
// of 5 of OSM way 123. An id without the suffix is a whole OSM object.
import { assert } from "./errors.ts"

export const elementId = (value: string | number, extraNum: number | null = null, maxNum: number | null = null): string => {
    assert((extraNum === null) === (maxNum === null))
    if (extraNum === null) return String(value)
    // both are given, as checked above
    // TODO(ts-migration): cast to number, not checked
    assert(extraNum >= 1 && extraNum <= (maxNum as number))
    return `${value}_${extraNum}_${maxNum}`
}

// The OSM id of a piece or a whole way, as a string: "123_2_5" -> "123". The
// split always gives a first part.
// TODO(ts-migration): cast to string, not checked
export const baseWayId = (id: string | number): string => String(id).split("_")[0] as string

// -> { id, extraNum, maxNum } with numbers, the last two null for a whole object
export type SplitId = { id: number; extraNum: number | null; maxNum: number | null }

export const splitElementId = (id: string | number): SplitId => {
    const split = String(id).split("_")
    if (split.length === 1) return { id: Number(split[0]), extraNum: null, maxNum: null }
    return { id: Number(split[0]), extraNum: Number(split[1]), maxNum: Number(split[2]) }
}
