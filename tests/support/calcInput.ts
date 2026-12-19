// The route calculation request for a query result, built by the function the
// page uses. deselect: way ids to take off the route first; stopWay: another
// last way.
import { buildCalcInput } from "../../src/engine/calcInput.ts"
import type { InputCollection, InputWay } from "../../src/engine/calcInput.ts"
import type { Tags } from "../../src/engine/tags.ts"
import type { TurnRestriction } from "../../src/engine/turnRestrictions.ts"

// a result of the engine's query, with what is read here
type QueryAnswer<Way extends InputWay, C extends InputCollection> = {
    ways: Record<string, Way>
    busStops: C[]
    startWay: InputWay
    stopWay: InputWay
    tags: Tags
    restrictions?: TurnRestriction[]
    turnNodes?: number[]
}

export const calcInput = <Way extends InputWay, C extends InputCollection>(
    relationId: number,
    queryResult: QueryAnswer<Way, C>,
    { deselect = new Set<string>(), stopWay = null }: { deselect?: Set<string>; stopWay?: string | null } = {},
) =>
    buildCalcInput({
        relationId: relationId,
        ways: Object.fromEntries(Object.values(queryResult.ways).map((way) => [way.id, deselect.has(way.id) ? { ...way, member: false } : way])),
        busStops: queryResult.busStops,
        startWay: queryResult.startWay.id,
        stopWay: stopWay ?? queryResult.stopWay.id,
        tags: queryResult.tags,
        restrictions: queryResult.restrictions,
        turnNodes: queryResult.turnNodes,
    })
