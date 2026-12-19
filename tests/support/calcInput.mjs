// The route calculation request for a query result, built by the function the
// page uses. deselect: way ids to take off the route first; stopWay: another
// last way.
import { buildCalcInput } from "../../static/js/engine/calcInput.js"

export const calcInput = (relationId, queryResult, { deselect = new Set(), stopWay = null } = {}) =>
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
