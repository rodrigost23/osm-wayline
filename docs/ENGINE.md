# The engine

Everything that is not user interface is in [src/engine](../src/engine): about 6,000
lines of JavaScript modules, about 85 kB compressed, and 30 kB more for the outlines of the
places that drive on the left. It has no dependencies: nearest-neighbour search, assignment,
connected components and fuzzy name matching are small implementations of its own.

The route search runs in a worker of its own ([routeWorker.js](../src/routeWorker.js)). The
page's **Cancel** button stops it by ending that worker. On a selection of ways that is too
tangled to choose between, the search gives up by itself: the route is then the best one it had,
with the warning `search_stopped`, and cannot be finished.

The engine uses nothing that only a browser has. Besides `fetch()` it relies on a few things that
browsers and current server runtimes share (`URL`, `AbortSignal.timeout`,
`crypto.getRandomValues`, `structuredClone`, `performance.now`), so it also runs under Node 24 or
later (and Deno or Bun), for scripts, checks or a service of your own:

```js
import { buildCalcInput } from "./src/engine/calcInput.ts"
import { createEngine } from "./src/engine/engine.ts"

const engine = createEngine()
await engine.call("configure", { overpassUrls: ["https://overpass-api.de/api/interpreter"] })

const relation = await engine.call("query", { relationId: 4748655 })
// to edit the route, change `member` on ways and stops here
const route = await engine.call(
    "calc_route",
    buildCalcInput({
        relationId: 4748655,
        ways: relation.ways,
        busStops: relation.busStops,
        startWay: relation.startWay.id,
        stopWay: relation.stopWay.id,
        tags: relation.tags,
        restrictions: relation.restrictions,
        turnNodes: relation.turnNodes,
    }),
)
// the other relations of the ways the route splits, which need the network
route.warnings.push(...(await engine.call("check_split_relations", { relationId: 4748655, route })).warnings)
console.log(route.warnings)
const osmChange = await engine.call("download_osm_change", { relationId: 4748655, route })
```

The methods are `configure`, `routes_in_view`, `query`, `calc_route`, `check_split_relations`,
`download_osm_change` and `upload_osm`;
[engine.ts](../src/engine/engine.ts) describes each. They take and return plain JSON data.
Every warning on a calculated route has a `code` that says which warning it is, and so have the
errors a caller may want to tell apart; [codes.ts](../src/engine/codes.ts) lists them. The
texts are English and for people: tell cases apart by the code. `createEngine({ transport })`
replaces the network, which is how the tests run it on recorded and made-up data. The parts can
be used on their own too: [route.ts](../src/engine/route.ts) is the path search,
[stops.ts](../src/engine/stops.ts) pairs stops with platforms,
[relationBuilder.ts](../src/engine/relationBuilder.ts) builds the member list and the
osmChange.

## Where the rules are written down

What the engine does in each case, and why, is described in comments next to the code that does
it:

| Subject | File |
|---|---|
| What is downloaded for a route, the track a tram route runs on, how `oneway` tags are read, merging download cells | [overpass.ts](../src/engine/overpass.ts), [postpass.ts](../src/engine/postpass.ts) |
| The relation's own stops and platforms, whatever the download found | [memberStops.ts](../src/engine/memberStops.ts) |
| Pairing stop positions with platforms, and which of them are on the route | [stops.ts](../src/engine/stops.ts) |
| The path search: which paths it looks at, what makes one better than another, turning round, and the order of stops along the path | [route.ts](../src/engine/route.ts), [stopsOnPath.ts](../src/engine/stopsOnPath.ts) |
| Turn-round points: where the route turns round and drives back the way it came. The map's turning circles, a way the relation lists twice in a row, and the points the user marks | [turnPoints.ts](../src/engine/turnPoints.ts), [route.ts](../src/engine/route.ts) |
| Turn restrictions: which hold for a bus, and how they are read from the download. The route breaks one only to reach its end or a member stop, and then with a warning | [turnRestrictions.ts](../src/engine/turnRestrictions.ts), [route.ts](../src/engine/route.ts) |
| The member list: its order, stop roles, a stop listed at both ends of a roundtrip, members that were not loaded. The osmChange | [relationBuilder.ts](../src/engine/relationBuilder.ts) |
| The relation's tags and the user's changes to them: what a tag can be changed to, what a new key may look like, and that only changed tags are touched on upload | [tags.ts](../src/engine/tags.ts) |
| How the ways a route uses are cut for upload | [cutWays.ts](../src/engine/cutWays.ts) |
| The other relations of a way that is cut | [parentRelations.ts](../src/engine/parentRelations.ts) |
| Which side of the road traffic keeps to | [drivingSide.ts](../src/engine/drivingSide.ts), with the outlines in [leftHandTraffic.ts](../src/engine/leftHandTraffic.ts) made by [tools/build-left-hand-traffic.mjs](../tools/build-left-hand-traffic.mjs) |
| The checks on a calculated route, and the codes of warnings and errors | [warnings.ts](../src/engine/warnings.ts), [codes.ts](../src/engine/codes.ts) |

## Finding routes in view

The load view's **Find routes in this view** lists the routes in the part of the map that is
shown, so a route can be opened without knowing its relation id. The page side is
[routeFinder.js](../src/routeFinder.js); grouping, sorting and filtering the list is in
[core/routeList.ts](../src/core/routeList.ts), with no DOM. The engine method is
`routes_in_view`, with what is shared between the data sources in
[routesInBox.ts](../src/engine/routesInBox.ts).

- The box is at most `ROUTES_IN_BOX_MAX_SIDE` (0.2°) on either side, about a full screen at zoom
  14. The button asks the user to zoom in beyond that, and the engine refuses a larger box with
  the code `area_too_large`.
- Only PTv2 route relations are looked at, and of those only the ones the editor can open (the
  same `getRouteType` check as loading): bus, trolleybus and tram. `disused:route` and
  `was:route` relations pass that check, so they are listed too.
- Routes are grouped under their route master, in the master's order. A route in two masters is
  a mapping mistake; it is listed under the master with the lower id.
- Lines sort by number the way people expect (2, 10, 10A, C), with unnumbered routes last.
  Typing filters by number, name, ends, network, operator or relation id.
- **Overpass** answers with one query: the PTv2 routes with a member in the box, then
  `rel(br.r)[type=route_master]` for their masters.
- **Postpass** has no geometry for relations, so routes are found through their member ways (roads
  and tram tracks) in the box, at most 1,000 of them. When that limit is hit, the list says there
  are more and asks the user to zoom in. Masters are a second query, which has no index to use
  and takes a few seconds however few routes there are. The tags are as old as the Postpass
  index, which is fine for a list: the relation is read from OpenStreetMap again when it is
  opened.

## Postpass

The page downloads from Postpass unless the visitor picks Overpass under "Download from" in
Settings, which also has a field for a Postpass endpoint other than the default. The engine on its
own uses Overpass unless `configure` is given `usePostpass: true`. With Postpass, loading a
relation works like this
([postpass.ts](../src/engine/postpass.ts)):

1. The relation and its member ways come from the OpenStreetMap API, which gives the area to
   download. So do the relation's own stops and platforms, as with Overpass
   ([memberStops.ts](../src/engine/memberStops.ts)).
2. Three SQL queries ask Postpass for ids only: the ways a bus or tram can use, the objects that
   may be stops or platforms, and the stop areas they belong to. For a bus route a fourth asks
   for the turn restrictions of those ways.
3. Those ways, nodes and relations are downloaded from the OpenStreetMap API in batches of 500,
   four requests at a time. Deleted objects are dropped, and the same rules as for Overpass are
   applied to the current tags.

When a way is split, the other relations it belongs to are read from the OpenStreetMap API
directly, not from Postpass.

Things to know:

- A long route in a city makes around a hundred requests to the OpenStreetMap API and downloads
  about as much data as the Overpass query would.
- Roads and stops created after the Postpass timestamp are missing until Postpass catches up,
  usually a few minutes. The editor shows that timestamp.
- A stop area is found through members tagged as public transport or railway objects. One with no
  such member inside the downloaded area is not found.
- The public server at postpass.geofabrik.de is run by Geofabrik on a best-effort basis. Read its
  terms before pointing a busy site at it.
