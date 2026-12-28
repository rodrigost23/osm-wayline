# Testing

```sh
npm test                                  # everything below, under Node
npm run check                             # layering and import cycles of the page's scripts, and no new !, casts or any
npm run typecheck                         # TypeScript, with the strict settings of tsconfig.json
node tests/browser_smoke.ts               # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.ts --overpass    # the same, downloading with Overpass
```

`npm test`, `npm run check` and `npm run typecheck` run on GitHub for every push and pull request, on Node 24.

## The test files

`npm test` runs the files named `tests/test_*.ts` and `tests/test_*.mjs`. Each says at the top what it covers. They
are of these kinds:

| Kind | Where to start |
|---|---|
| The engine's building blocks: spatial search, assignment, name matching, grid arithmetic, XML | `test_spatial.ts`, `test_text.ts` |
| The engine's methods with a fake network: both download sources, Overpass failover, error messages, the upload sequence | `test_engine_api.ts`, `test_postpass.ts` |
| Finding routes in a box, from both download sources | `test_routes_in_view.ts` |
| A route on a tiny made-up map: loading, routing, members, roles, warnings and the osmChange. Larger subjects have files of their own, such as how ways are cut, the relation's own members, light rail and the driving side | `test_route.ts` |
| The other relations of a way the route splits, on the [test maps](#test-maps) | `test_restrictions.ts` |
| Turn restrictions and the route: which hold for a bus, reading them from the download, and what the search and the warnings make of them | `test_turn_restrictions.ts` |
| Editing the relation's tags, from the change to the change file | `test_tags.ts` |
| Real routes with [recorded traffic](#recorded-routes), compared with stored results. Skipped without the recordings and the stored results | `test_recorded_routes.ts` |
| The [routing benchmark](#the-routing-benchmark)'s own parts, on made-up maps | `test_benchmark.ts` |
| Page code that needs no page (`src/core/`): the editing session, undo, drafts, the two queues, the list of routes found, when the tutorial opens, text made from OpenStreetMap data, the background map made for editing routes | `test_session.ts`, `test_tutorial.ts`, `test_route_style.ts` |
| That every module of the engine and `src/core/` loads under Node, without a page | `test_modules_load.ts` |

## The check

`npm run check` runs [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) with the
rules in `.dependency-cruiser.json`, which hold the layers of the page's code (`src/`) apart:
`engine/` imports nothing outside itself, `core/` only itself and the engine, and no modules
import each other in a circle. That both load without a page is a test of its own,
`test_modules_load.ts`.

It then runs `tools/check-types.ts`, which reads every TypeScript file in the repository (`.ts`,
`.tsx`, `.mts`, `.cts` and `.d.ts`, outside `node_modules/` and `dist/`) and fails on three things:

- a non-null assertion (`x!`), a definite assignment (`let x!: T`, or a class field `x!: T`), a
  type cast (`as`, other than `as const`, and `<T>x`), an `any` type, or a `@ts-ignore`,
  `@ts-expect-error` or `@ts-nocheck` comment, that is not marked `TODO(ts-migration)` on its line
  or in the comment lines right above it. A comment only counts as a suppression where TypeScript
  reads one, at its start, so a comment that names `@ts-ignore` in a sentence is fine;
- a `TODO(ts-migration)` mark with nothing to mark on the line it is for;
- marked findings in a file, of each kind, other than the counts in
  `tools/ts-migration-count.json`. Each finding is counted, so a second cast on a marked line counts
  too, and `x as unknown as T` counts once. More means a new one was added with the mark, which is
  not allowed either. Fewer means some were removed: run `node tools/check-types.ts --lower`, which
  writes the lower counts and refuses when any count would go up.

[DEVELOPING.md](../DEVELOPING.md#typescript) says what to write instead.

## The typecheck

`npm run typecheck` runs TypeScript on `tsconfig.json`, which covers the page's code, the tests,
the tools and `vite.config.ts` with strict settings. Any error fails. Each type cast and non-null
assertion left from the move to TypeScript is marked `TODO(ts-migration)`, to be checked and
removed. New code adds none: [DEVELOPING.md](../DEVELOPING.md#typescript) says what to write instead.

## The browser smoke test

`tests/browser_smoke.ts` runs the whole page in headless Chrome or Edge, starting with the
tutorial a first-time visitor sees. It talks to real
servers, so it is run by hand: the OpenStreetMap API, and for the map data the Postpass server
in `src/config.ts`, which has been the steadier choice. With
`--overpass` it uses Overpass instead: the servers the development server is given (see
[Run locally](../DEVELOPING.md#run-locally)), and otherwise the public one in `src/config.ts`. It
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
to review a case. `node tools/build-after-maps.ts` writes them again; run it after changing a map or
what the engine does with one, and review the difference. `test_restrictions.ts` fails while they
are out of date.

## Recorded routes

The recorded-routes test needs recordings, which are not in the repository (they are OpenStreetMap data,
and large):

```sh
node tests/recorded/run.ts record                           # query live servers, store tests/fixtures/
node tests/recorded/run.ts replay tests/out/reference.json  # the results to compare with from now on
```

`record` queries real servers for the routes listed in
[tests/recorded/scenarios.ts](../tests/recorded/scenarios.ts). Each route is loaded, calculated,
exported, shortened so that a way has to be split, exported again, and extended with a newly
downloaded area. `replay` runs the same steps on the recordings. Store its results as the
reference when the engine is in a state you trust; `npm test` then reports any step whose result
changes.

When the engine starts to read something new from the OpenStreetMap API, `node tests/recorded/run.ts topup`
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
([route.ts](../src/engine/route.ts)). It is run by hand, and needs recordings of its own:

```sh
node tests/benchmark/run.ts record                       # query live servers, store tests/fixtures/benchmark/
node tests/benchmark/run.ts run tests/out/before.json    # measure, print the summary, write the results
# ... change the search ...
node tests/benchmark/run.ts run tests/out/after.json
node tests/benchmark/run.ts compare tests/out/before.json tests/out/after.json
```

`record` downloads the relations in [tests/benchmark/relations.ts](../tests/benchmark/relations.ts)
that are not recorded yet: the routes of two issues, the [routes to try by hand](TEST-ROUTES.md),
and twelve ordinary routes in each of six cities. Each recording is the relation and the map
around it as they were that day. `run` takes a minute or two on the search as it is now, on
several threads.

A relation that is mapped well lists its ways in the order they are driven, so that list is what
the search should find. For each relation the benchmark measures
([measure.ts](../tests/benchmark/measure.ts) has the details):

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
