// Ways are cut into pieces at intersections. A piece's id is "123_2_5": piece 2
// of 5 of OSM way 123. An id without the suffix is a whole OSM object.
import { assert } from "./errors.js"

export const elementId = (value, extraNum = null, maxNum = null) => {
    assert((extraNum === null) === (maxNum === null))
    if (extraNum === null) return String(value)
    assert(extraNum >= 1 && extraNum <= maxNum)
    return `${value}_${extraNum}_${maxNum}`
}

// The OSM id of a piece or a whole way, as a string: "123_2_5" -> "123".
export const baseWayId = (id) => String(id).split("_")[0]

// -> { id, extraNum, maxNum } with numbers, the last two null for a whole object
export const splitElementId = (id) => {
    const split = String(id).split("_")
    if (split.length === 1) return { id: Number(split[0]), extraNum: null, maxNum: null }
    return { id: Number(split[0]), extraNum: Number(split[1]), maxNum: Number(split[2]) }
}
