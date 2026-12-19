# Testing

```sh
npm test                                  # everything below, under Node
npm run check                             # layering and import cycles of the page's scripts
npm run typecheck                         # TypeScript: syntax, imports and exports of every script, and all of the TypeScript
node tests/browser_smoke.mjs              # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.mjs --overpass   # the same, downloading with Overpass
```

`npm test`, `npm run check` and `npm run typecheck` run on GitHub for every push and pull request, on Node 24.

## The test files

`npm test` runs the files named `tests/test_*.mjs`. Each says at the top what it covers. They
are of these kinds:

| Kind | Where to start |
|---|---|
| The engine's building blocks: spatial search, assignment, name matching, grid arithmetic, XML | `test_spatial.mjs`, `test_text.mjs` |
| The engine's methods with a fake network: both download sources, Overpass failover, error messages, the upload sequence | `test_engine_api.mjs`, `test_postpass.mjs` |
| Finding routes in a box, from both download sources | `test_routes_in_view.mjs` |
| A route on a tiny made-up map: loading, routing, members, roles, warnings and the osmChange. Larger subjects have files of their own, such as how ways are cut, the relation's own members, light rail and the driving side | `test_route.mjs` |
| The other relations of a way the route splits, on the [test maps](#test-maps) | `test_restrictions.mjs` |
| Turn restrictions and the route: which hold for a bus, reading them from the download, and what the search and the warnings make of them | `test_turn_restrictions.mjs` |
| Editing the relation's tags, from the change to the change file | `test_tags.mjs` |
| Real routes with [recorded traffic](#recorded-routes), compared with stored results. Skipped without the recordings and the stored results | `test_recorded_routes.mjs` |
| The [routing benchmark](#the-routing-benchmark)'s own parts, on made-up maps | `test_benchmark.mjs` |
| Page code that needs no page (`src/core/`): the editing session, undo, drafts, the two queues, the list of routes found, when the tutorial opens, text made from OpenStreetMap data, the background map made for editing routes | `test_session.mjs`, `test_tutorial.mjs`, `test_route_style.mjs` |

## The check

`npm run check` covers what the tests cannot reach. The tests only load the modules that run
under Node, so the check holds the layers of the page's JavaScript (`src/`) apart: `engine/`
imports nothing outside itself, `core/` only itself and the engine, both must load without a
page, and no modules may import each other in a circle. Files already in TypeScript are not in
it yet.

## The typecheck

`npm run typecheck` runs TypeScript twice. `tsconfig.strict.json` lists the files already in
TypeScript, and any error in them fails. `tsconfig.json` takes in every script, with the
JavaScript checked loosely: there only an error in syntax, an import of a file that does not
exist, or of something the file does not export fails, as the check did before. The rest of
the JavaScript's errors are counted and left for the move to TypeScript.

## The browser smoke test

`tests/browser_smoke.mjs` runs the whole page in headless Chrome or Edge, starting with the
tutorial a first-time visitor sees. It talks to real
servers, so it is run by hand: the OpenStreetMap API, and for the map data the Postpass server
in `src/config.js`, which has been the steadier choice. With
`--overpass` it uses Overpass instead: the servers the development server is given (see
[Run locally](../DEVELOPING.md#run-locally)), and otherwise the public one in `src/config.js`. It
starts `vite` itself, so it needs `npm install` first.

## Test maps

`tests/testdata-*.osm` are small made-up maps in JOSM's format, to open and edit in JOSM. Each case
is a bus route tagged `_test_id`, with `_test_notes` (what the case is), `_test_edit` (what to change
in the editor) and `_test_expected` (what should come of it); the other relations of a case carry the
same `_test_id` and a `_test_label`, and `_test_split=yes` marks the node where a way gets split.
Where no node is marked, the edit is to deselect the pieces the route does not use.
Search for `_test_id=5` in JOSM to find a case. The ids are negative, as for new objects in JOSM, and
the files say `upload='never'` so that JOSM will not upload them. The tests give the objects positive
ids when they load a map.

| File | Cases |
|---|---|
| `testdata-restrictions.osm` | Relations the engine updates when it splits a way |
| `testdata-restrictions-invalid.osm` | Broken relations, and ones it does not update: it warns and leaves them alone |
| `testdata-roundabouts.osm` | A roundabout (a closed way) that the route goes only part-way round: the other relations it belongs to |
| `testdata-roundabouts-lhd.osm` | The same in England, where traffic keeps to the left: mirrored, with the roundabouts drawn clockwise |

Next to each map, `*-after.osm` is the same map after the engine has run every case on it: the
route shortened as its `_test_edit` says, the change applied, unchanged cases included. Objects the
change touched are tagged `_test_change=modified` or `created`, and a route that got warnings about
other relations `_test_warnings` (`A relation_invalid`: the relation labelled A). Open both in JOSM
to review a case. `node tools/build-after-maps.mjs` writes them again; run it after changing a map or
what the engine does with one, and review the difference. `test_restrictions.mjs` fails while they
are out of date.

## Recorded routes

The recorded-routes test needs recordings, which are not in the repository (they are OpenStreetMap data,
and large):

```sh
node tests/recorded/run.mjs record                           # query live servers, store tests/fixtures/
node tests/recorded/run.mjs replay tests/out/reference.json  # the results to compare with from now on
```

`record` queries real servers for the routes listed in
[tests/recorded/scenarios.mjs](../tests/recorded/scenarios.mjs). Each route is loaded, calculated,
exported, shortened so that a way has to be split, exported again, and extended with a newly
downloaded area. `replay` runs the same steps on the recordings. Store its results as the
reference when the engine is in a state you trust; `npm test` then reports any step whose result
changes.

When the engine starts to read something new from the OpenStreetMap API, `node tests/recorded/run.mjs topup`
adds just those reads to the recordings (elements by id and `relation/{id}/full.json`, from
api.openstreetmap.org, read-only) and changes nothing that is there; anything else missing stops
it without saving, unless `--known results.json` shows that step failing the same way already, and
nothing is added for a step that fails.
What it adds is OpenStreetMap as it is on the day it runs, not on the day of the recording.

## Where the stored results come from

The stored results are this engine's own output at a moment it was trusted, so the test catches
change, not error. Store them again whenever the engine's output changes on purpose, after
reviewing what changed.

## The routing benchmark

The tests say whether the route search still does what it did. The benchmark says how well it
does on real routes, and is the way to judge a change to the search
([route.js](../src/engine/route.js)). It is run by hand, and needs recordings of its own:

```sh
node tests/benchmark/run.mjs record                       # query live servers, store tests/fixtures/benchmark/
node tests/benchmark/run.mjs run tests/out/before.json    # measure, print the summary, write the results
# ... change the search ...
node tests/benchmark/run.mjs run tests/out/after.json
node tests/benchmark/run.mjs compare tests/out/before.json tests/out/after.json
```

`record` downloads the relations in [tests/benchmark/relations.mjs](../tests/benchmark/relations.mjs)
that are not recorded yet: the routes of two issues, the [routes to try by hand](TEST-ROUTES.md),
and twelve ordinary routes in each of six cities. Each recording is the relation and the map
around it as they were that day. `run` takes a minute or two on the search as it is now, on
several threads.

A relation that is mapped well lists its ways in the order they are driven, so that list is what
the search should find. For each relation the benchmark measures
([measure.mjs](../tests/benchmark/measure.mjs) has the details):

- **Whether the way members are a path that can be driven**, as the editor reads the map. Where
  they are not (a gap, a way that is not a road, a one-way way against its direction, a whole way
  where only a part is driven), the relation takes no part in what follows. That says as much
  about the relation as about the editor.
- **Whether the search finds the mapped path**, given the relation's ways and the first and last
  way of that path, and whether the stop members then come out as the relation has them.
- **Which turn restrictions the route breaks.** The search is given the restrictions that hold
  for buses on the relation's ways. A route that is mapped through one is still found, with a
  warning; the summary lists those relations.
- **How many steps the search takes.** A step is one path the search looks at. Steps are the same
  on every computer, unlike seconds. A search is given up at a limit (`--limit`, and
  `--extra-limit` for the searches below). Without `--limit` it is the limit at which the page's
  search gives up, with a warning; the searches below are many, and get a lower one.
- **What an extra way does**, as in the middle of an edit, when more ways are selected than the
  route has. Each way that is not on the route and joins two of its junctions is added to the
  selection, one at a time and then all at once. The path can stay as it was, with the way
  reported as unused; take the way in place of a part of the route; or drive a loop to take it
  in, which a bus does not do.

`compare` lists the relations whose results differ between two runs. A change to the search
should be explainable relation by relation.

## Routes to try by hand

[TEST-ROUTES.md](TEST-ROUTES.md) lists live routes to open in the editor: one of each vehicle,
several cities, left-hand traffic, and the routes the recorded-routes test uses.
