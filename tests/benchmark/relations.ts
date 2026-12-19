// The routes of the routing benchmark (see run.ts): [group, relation ids].
// They are live OpenStreetMap relations, recorded as they were on the day of
// the recording, so one can have been reworked or deleted since.
export const GROUPS: [group: string, relationIds: number[]][] = [
    // routes the engine did not complete: https://github.com/watmildon/humPTy-osm/issues/30
    ["issue 30", [12696013, 12696014, 12696828, 19570156, 18820739, 19326934, 16808482, 11834596, 16384009, 16384010]],
    // stops in another order than on the relation: https://github.com/watmildon/humPTy-osm/issues/29
    ["issue 29", [8338998, 16363800, 16363801, 2283346, 172969, 172972, 19327832, 16256011, 18282971, 15999105]],
    // docs/TEST-ROUTES.md
    [
        "test routes",
        [
            6752443, 6802120, 4748655, 6802021, 2255524, 2254126, 2624128, 2632931, 2632957, 3970116, 3970115, 4055533, 333491, 909563, 2012421, 2012423,
            1900690, 1900691, 1993863, 3341569, 3381668, 3381550, 3381474, 3381690, 3447964, 3448061, 915126, 3821738, 3046520, 1805361, 2349830, 6479785,
            457147, 3616735, 1755821, 2148296, 17252500, 14711962, 21703741, 11366020, 6045487, 8858108, 6833791, 5145486, 1621889, 4566679,
        ],
    ],
    // Ordinary routes, not chosen for anything: of the PTv2 bus, trolleybus and
    // tram routes in a box in each city, sorted by id, twelve at even steps
    // (2026-12-13).
    ["Seattle", [4748655, 6750039, 6802123, 6879205, 8611006, 8624465, 9339899, 10721897, 12598133, 18000984, 19703081, 19769755]],
    ["Kraków", [27767, 1721327, 2190840, 3154965, 7791658, 10068220, 10953890, 14575028, 14729906, 16171870, 18498982, 20431172]],
    ["Lyon", [114415, 2578548, 4666856, 5956415, 7580064, 9137553, 10016533, 10507674, 11048681, 11145366, 11339269, 12239760]],
    ["Melbourne", [2203237, 2669031, 2711731, 5863287, 5904531, 6170457, 6386779, 6434289, 6739156, 10779949, 11105880, 15841116]],
    ["Portland", [225683, 2146381, 2903394, 2903426, 2916454, 4049077, 4065668, 4135642, 4280992, 4426012, 4648295, 5563276]],
    ["Toronto", [4803, 86337, 147200, 2413714, 6606003, 7875357, 7904545, 9724235, 10525376, 13298011, 14963756, 19766071]],
]

// Every relation once, with the first group that lists it: [[relation id, group]]
export const RELATIONS = (() => {
    const groupOf = new Map()
    for (const [group, ids] of GROUPS) for (const id of ids) if (!groupOf.has(id)) groupOf.set(id, group)
    return [...groupOf]
})()
