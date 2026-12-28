# Developing Wayline

Wayline is a static site: plain HTML, CSS and ES modules, built with [Vite](https://vite.dev)
into a folder of files for any static host. The engine that works out a route runs in the visitor's browser, in a worker. Overpass, Postpass and the OpenStreetMap API are
called directly from the browser, so there is no server to operate. The engine and the tests have no dependencies; the page's
libraries (MapLibre GL JS, Bootstrap, Preact, RBush, osm-auth) and Vite come from npm.

More is in [docs/](docs/):

| File | Contents |
|---|---|
| [docs/TESTING.md](docs/TESTING.md) | The tests, the test maps, the recorded routes and the routing benchmark |
| [docs/ENGINE.md](docs/ENGINE.md) | Using the engine on its own, where its rules are written down, finding routes in view, Postpass |
| [docs/TEST-ROUTES.md](docs/TEST-ROUTES.md) | Routes to try the editor on by hand |

## Run locally

```sh
npm install     # once, and after the dependencies change
npm run dev     # http://127.0.0.1:8000/
```

Node 24 or later. The development server also puts private Overpass endpoints, if configured,
in front of the defaults (see the comment in [vite.config.ts](vite.config.ts)).

## Tests

```sh
npm test                                  # everything below, under Node
npm run check                             # layering and import cycles of the page's scripts, and no new !, casts or any
npm run typecheck                         # TypeScript, with the strict settings of tsconfig.json
node tests/browser_smoke.ts               # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.ts --overpass    # the same, downloading with Overpass
```

`npm test`, `npm run check`, `npm run typecheck` and `npm run build` run on GitHub for every push and pull request, on Node 24. The
browser smoke test talks to real servers, so it is run by hand.
[docs/TESTING.md](docs/TESTING.md) says what each of them covers, and how to make the recordings
that one of the tests needs.

## Deploying

First edit [src/config.ts](src/config.ts), as below, then `npm run build` and publish the `dist/` folder to
any static host. The addresses in it are relative, so it works from any folder. The host must serve
`.mjs` files as JavaScript (MapLibre's worker is one); the common ones do. `npm run preview`
serves `dist/` locally. `src/config.ts` is part of the build, so a change to it needs a new build.

On GitHub, [deploy.yml](.github/workflows/deploy.yml) does this for GitHub Pages: every push to
`main` that passes the checks is published. In the repository's settings, Pages → Source has to be
**GitHub Actions**.

In `src/config.ts`:

1. **`osmClientId`**: register an application at
   <https://www.openstreetmap.org/oauth2/applications>.
   - Redirect URI: `oauth-callback.html` beside the page, for example
     `https://example.org/wayline/oauth-callback.html`. For local use add
     `http://127.0.0.1:8000/oauth-callback.html`.
   - Confidential application: no.
   - Permissions: `read_prefs` and `write_api`.
2. **`repositoryUrl`**: where the source of your deployment lives. The licence (AGPL-3.0)
   requires offering the source to users.
3. **`defaultOverpassUrls`**: the endpoints used until a visitor sets their own. Anything listed
   here is public.
4. **`defaultPostpassUrl`**: the Postpass interpreter used until a visitor sets their own.

In [index.html](index.html), change the address in **`og:image`** to your own. It is the picture shown
where someone shares a link to the site, and has to be a full address.

A custom Overpass or Postpass endpoint must send CORS headers, be served over https when the site
is, and be kept up to date with OpenStreetMap.

Login uses OAuth 2 with PKCE, so there is no client secret. It happens in a popup, with
[osm-auth](https://github.com/osmlab/osm-auth), so the page is not left. The login token lives in
`localStorage`, which is why OSM text is escaped before it goes on the page and a content
security policy restricts scripts to the site itself.

## Design principles

The editor and its engine follow these lines:

- **No server.** Everything runs in the browser. The visitor chooses where map data comes from: a
  list of Overpass endpoints, tried in order, or [Postpass](docs/ENGINE.md#postpass). Login is
  only needed to upload.
- **Same input, same output.** Where a result could depend on the order in which a set is gone
  through, the engine uses ascending order.
- **Keep what the relation has.** Members are read as the relation lists them, with their order
  and roles. Members the editor did not load are kept where they are. Roles that a mapper may
  have meant, such as entry only and exit only, are kept.
- **Tell the mapper.** What cannot be read fails with a message that says why, and what cannot be
  placed or updated gets a warning. The aim is that nothing is dropped or changed silently; where
  the editor still does that, it is a bug.
- **Do not create broken data.** A way is cut only where the route enters it, leaves it or turns
  round on it. The other relations of a cut way are updated when they are of a kind the engine
  knows, and the upload is refused when they are not. Damage that is already in OpenStreetMap is
  left for the mapper to tidy in another editor.
- **A route a bus would drive.** A way is driven twice in the same direction only to serve a
  stop, not to take in a way that was selected: such a way is reported as unused. Turn
  restrictions that hold for buses are read with the map. The route breaks one only to reach its
  end or a member stop, and says so in a warning. A warning also says when the route drives a way
  out and back without reaching a stop in between.
- **Many kinds of route.** Left-hand traffic, `oneway=-1` and the direction tags of tram track,
  turning circles driven out and back, U-turns where the relation or the user says the route
  doubles back, roundtrips that start at one stop and end at another, tram routes that run
  over light rail track, and subway routes on subway and light rail track, with their stop positions
  tagged `subway=yes` or `railway=stop`, and train routes on railway and narrow gauge track, with
  their stops loaded named or not, as a bus route's are.
- **Stops as they are mapped.** For a bus route, stops and platforms are loaded with or without a name, and whatever
  their `highway` tag is. Those tagged only for another kind of transport, such as ferries, are not.
  On a bus or trolleybus route a missing stop position or platform can be added: pairing comes
  first, and a new platform takes `highway=bus_stop` over from a stop position that has it.
- **Help while editing.** Routes can be [found on the map](docs/ENGINE.md#finding-routes-in-view),
  changes are kept as a draft in the browser, there is undo and redo, a warning says when
  the map data is old, a stop can be made entry only or exit only, the relation's tags can be
  edited, and the route search can be cancelled. It takes as long as it needs for a route with
  some ways too many. A selection that is too tangled to search gets a warning that says so, and cannot be finished.

What the engine does in each case is described in the code, next to the code that does it;
[docs/ENGINE.md](docs/ENGINE.md#where-the-rules-are-written-down) says which file has what.

## TypeScript

Everything is TypeScript, checked by the one [tsconfig.json](tsconfig.json) with `strict`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` and `noPropertyAccessFromIndexSignature`.
These settings are on so that the compiler finds a missing value before a visitor does. Code that
switches the check off for a line defeats them, so new code, by a person or an agent, never adds:

- a `!` non-null assertion, or a definite assignment such as `let x!: T` or a class field `x!: T`;
- an `as` cast (`as const` is fine), including `as unknown as`, `as never` and `<T>value`;
- an `any` type, written or taken over from a library (`JSON.parse` returns `any`: give it to a
  function that takes `unknown` and checks what it reads);
- `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`;
- a looser setting in `tsconfig.json`, or a second config for some files;
- a helper that only hides the problem, such as a function that asserts a value is there and
  returns it typed as present.

The lines that still have one are marked `// TODO(ts-migration): <why>` and wait to be removed.
That comment is not a way to add a new one: a change that adds a `!`, a cast or an `any` is not
ready, with or without the comment. `npm run check` fails on such a change, on GitHub too: it
finds every one that is not marked, and it fails when a file's marked ones are more or fewer than
`tools/ts-migration-count.json` allows for that file, which may only go down (see
[docs/TESTING.md](docs/TESTING.md#the-check)). When you change a marked line, remove what it marks if you
can, and the comment with it, then run `node tools/check-types.ts --lower`.

Fixing a type must not change what the code does. Where the old code would have crashed on data
that cannot occur, the new code may throw an `Error` that says what is missing; it never skips the
value quietly or returns something else instead.

What to write instead, by case:

| Instead of | Write | Example |
|---|---|---|
| `list[i]!` in a loop over the list | `for (const item of list)`, or `list.entries()` when the index is needed too | most loops in `src/engine/` |
| `"access" in tags` then `tags["access"]!` | read the value once and test it: `const access = tags["access"]; if (access !== undefined) ...` | `isRoutable` in `src/engine/overpass.ts` |
| `map.get(key)!` | get it once and test it; when the map is filled as it goes, add the entry when it is missing | `organizeWays` in `src/engine/overpass.ts` keeps each piece's connections on the piece itself |
| `list[0]!` and `list.at(-1)!` on a list that is never empty | a type that says so, made once where the data comes in | `Line` in `src/engine/geo.ts`: a way has at least two points, checked by `isLine` where a way is built; `lastPoint` and `beforeLastPoint` read the ends |
| `(c.platform ?? c.stop)!` | a union that says which fields go together | `StopCollection` in `src/core/stops.ts`: a platform, or a stop position alone |
| `session.tags!`, `session.stops!` | `session.loaded()`, which gives the loaded relation or `null` | `src/tagEditor.ts` |
| an index into another list, `stops[index]!` | carry the item itself, not its index; two lists read side by side become one list of pairs | undo and redo in `src/core/history.ts` carry the stops themselves |
| `let x` set in one branch, then `x!` | give each path its value: split off the first item, return from a small function, or use a `const` and a ternary | `_queryRelationHistory` in `src/engine/overpass.ts` |
| `document.getElementById("id")!` or `as HTMLInputElement` | `byId("id", HTMLInputElement)` from `src/elements.ts`, which checks the element's kind | `src/loadView.tsx` |
| `x?.length! > 0` | `(x?.length ?? 0) > 0` | `src/tagEditor.ts` |
| `text.match(re)![1]` | test the match, and throw a clear `Error` when the text is not what the code expects | `artOf` in `tools/build-hero.ts` |
| `value as Type` for data from outside (a download, storage, `JSON.parse`) | take it as `unknown` and check each field it reads | |

In the tests, the same rules hold, with the test's own assertions doing the checking:

- When a test goes on with a value that may be missing, check it first with
  `assert.ok(value, "what is missing")`. That narrows the type, and a failing test then says what
  is missing instead of failing with a `TypeError`.
- To check one field of a result, `assert.partialDeepStrictEqual(result, { name: "Area Stop" })`.
  Use it only for fields that hold one value: it compares a list inside loosely (`[1, 2, 3]`
  passes for an expected `[1, 2]`), so a field that holds a list keeps its own `assert.deepEqual`.
- Never write `?.` in an assertion where a missing value would let the check pass, such as
  `assert.equal(stop?.name, undefined)`.
- A change to a test's types must not change what the test checks.

## Layout

| Path | Contents |
|---|---|
| `index.html` | The page. Its one script is the entry point `src/main.ts`, which loads the rest |
| `src/config.ts` | The configuration |
| `src/` | The page's scripts: what is on screen. Each part of the editor reads the one editing session and listens for its events, and `main.ts` loads them all: what is on the map (`waysLayer.ts`, `busStopsLayer.ts`, `waysEndpoint.ts`), the panel over the map with its three views (`loadView.ts`, with `routeFinder.ts` for finding routes in view, `editView.tsx`, with `tagEditor.ts` for the relation's tags, `submitView.ts`), undo (`undoButtons.ts`), saving drafts (`draftSaver.ts`) and the two queues (`queues.ts`). `tutorial.ts` is the dialog that says how the editor is used, opened once for a new visitor and from the help button. Only `map.ts` and `mapView.ts` touch the map library: the first sets up the map, the second draws on it and handles clicks. The engine runs in a worker, `worker.ts`, and `engineClient.ts` is the page's side of it; `routeWorker.ts` and `routeSearcher.ts` run the route search in a worker of its own |
| `src/core/` | Page logic that needs no page, so it also runs (and is tested) under Node. `session.ts` is the editing session: the relation that is open, the map data loaded for it, the user's changes and the calculated route. With it: the two queues (calculating the route after every change, downloading map), undo history, drafts, carrying a selection over when ways are cut differently, which ways and stops to show, the list of routes found in view (`routeList.ts`), whether the visitor has been shown the tutorial and when it opens by itself (`tutorial.ts`), the background map made for editing routes (`routeStyle.ts`), text for the page |
| `src/engine/` | The engine. `engine.ts` is the entry point |
| `tests/` | Tests |
| `docs/` | More for developers: testing, the engine, routes to try. Also the README's picture of the editor |
| `vite.config.ts` | The build and the development server. `public/` is copied into `dist/` as it is, because the page names those files in strings (the images, which scripts reach with `import.meta.env.BASE_URL`, and `oauth-callback.html`, where the sign-in popup comes back); everything else is found from the imports |
| `src/css/main.css` | The one stylesheet the page links: Bootstrap, `theme.css`, MapLibre's, then `style.css` |
| `.dependency-cruiser.json` | The rules of `npm run check`: which parts of `src/` may import which, and no import cycles (see [docs/TESTING.md](docs/TESTING.md#the-check)) |
| `tools/build-after-maps.ts` | Writes the `*-after.osm` files of the test maps (see [docs/TESTING.md](docs/TESTING.md#test-maps)) |
| `tools/build-left-hand-traffic.ts` | Makes the outlines of the places that drive on the left; its comment says how |
| `tools/build-hero.ts` | Draws the picture at the top of the README and in link previews, `public/img/hero.png`; its comment says how to change it, such as adding a route type. With `--sticker` it draws only the logo, for printing |
| `tools/build-screenshot.ts` | Takes the README's picture of the editor, `docs/editor.webp`. Run it again when the page looks different |
| `tools/check-types.ts` | The second half of `npm run check`: no new `!`, cast, `any` or suppression, and for each file the number of findings marked `TODO(ts-migration)` in `tools/ts-migration-count.json` (see [docs/TESTING.md](docs/TESTING.md#the-check)) |
| `tools/browser.ts` | Finds Chrome or Edge for the two above and for `tests/browser_smoke.ts` |
| `.github/workflows/ci.yml` | Runs the tests, the checks and the build on GitHub for every push |
| `.github/workflows/deploy.yml` | Publishes `main` to GitHub Pages, once those pass |

## Third-party code

| Project | Used for | Licence |
|---|---|---|
| [OSM Relatify](https://github.com/Zaczero/osm-relatify) | The application this one is derived from | [AGPL-3.0](https://github.com/Zaczero/osm-relatify/blob/main/LICENSE) |
| [Ryan Bush's fork of OSM Relatify](https://github.com/ryan-bush/osm-relatify) | Where a new stop position goes on a road, and its tags (`src/core/newStops.ts`, `src/engine/newNodes.ts`) | [AGPL-3.0](https://github.com/ryan-bush/osm-relatify/blob/main/LICENSE) |
| [Bootstrap](https://getbootstrap.com/) | Page layout and controls | [MIT](https://github.com/twbs/bootstrap/blob/main/LICENSE) |
| [country-coder](https://github.com/rapideditor/country-coder) | The outlines of the places that drive on the left | [ISC](https://github.com/rapideditor/country-coder/blob/main/LICENSE.md) |
| [osm-auth](https://github.com/osmlab/osm-auth) | Signing in to OpenStreetMap, and `public/oauth-callback.html` | [ISC](https://github.com/osmlab/osm-auth/blob/main/LICENSE.md) |
| [MapLibre GL JS](https://maplibre.org/) | The map | [BSD 3-Clause](https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt) |
| [Material Symbols](https://fonts.google.com/icons) (`@material-symbols/svg-500`) | The icons of the page and the symbols in the map's pins | [Apache 2.0](https://github.com/google/material-design-icons/blob/master/LICENSE) |
| [Inter](https://rsms.me/inter/), [Schibsted Grotesk](https://github.com/schibsted/schibsted-grotesk), [Spline Sans Mono](https://github.com/SorkinType/SplineSansMono) (`@fontsource-variable/*`) | The type | [SIL OFL 1.1](https://openfontlicense.org/) |
| [Simple Icons](https://simpleicons.org/) (`simple-icons`) | The one-colour OpenStreetMap logo, a trademark of the OpenStreetMap Foundation | [CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md) |
| [Preact](https://preactjs.com/) | The page's shared components (`src/ui/`) | [MIT](https://github.com/preactjs/preact/blob/main/LICENSE) |
| [RBush](https://github.com/mourner/rbush) | Finding the ways near a stop | [MIT](https://github.com/mourner/rbush/blob/master/LICENSE) |
| [Editor Layer Index](https://github.com/osmlab/editor-layer-index) | The list of aerial imagery, downloaded when the site is built; each layer keeps its own credit, shown on the map | [CC BY-SA 3.0](https://github.com/osmlab/editor-layer-index/blob/gh-pages/LICENSE) |
| [which-polygon](https://github.com/mapbox/which-polygon) | Finding the imagery that covers the map | [ISC](https://github.com/mapbox/which-polygon/blob/master/LICENSE.txt) |
