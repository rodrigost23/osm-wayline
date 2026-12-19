# Developing HumPTy-osm

HumPTy-osm is a static site with no build step and no dependencies: plain HTML, CSS and ES
modules. The engine of the original OSM Relatify, a Python server, is rewritten in JavaScript
and runs in the visitor's browser, in a worker. Overpass, Postpass and the OpenStreetMap API are
called directly from the browser, so there is no server to operate.

More is in [docs/](docs/):

| File | Contents |
|---|---|
| [docs/TESTING.md](docs/TESTING.md) | The tests, the test maps, the recorded routes and the routing benchmark |
| [docs/ENGINE.md](docs/ENGINE.md) | Using the engine on its own, where its rules are written down, finding routes in view, Postpass |
| [docs/TEST-ROUTES.md](docs/TEST-ROUTES.md) | Routes to try the editor on by hand |

## Run locally

```sh
npm run serve   # http://127.0.0.1:8000/
```

There is nothing to install: the site and the tests have no dependencies, only Node 24 or later.

Any static file server works. `npm run serve` additionally puts private Overpass endpoints, if
configured, in front of the defaults (see the comment in [tools/serve.mjs](tools/serve.mjs)).

## Tests

```sh
npm test                                  # everything below, under Node
npm run check                             # syntax, imports and layering of every script
node tests/browser_smoke.mjs              # the whole page in headless Chrome or Edge, downloading with Postpass
node tests/browser_smoke.mjs --overpass   # the same, downloading with Overpass
```

`npm test` and `npm run check` run on GitHub for every push and pull request, on Node 24. The
browser smoke test talks to real servers, so it is run by hand.
[docs/TESTING.md](docs/TESTING.md) says what each of them covers, and how to make the recordings
that one of the tests needs.

## Deploying

Publish these to any static host: `index.html`, `config.js`, `LICENSE`, `static/`. The host must
serve `.mjs` files as JavaScript (MapLibre GL JS is in `static/maplibre/` as modules); the common
ones do.

Then edit [config.js](config.js):

1. **`osmClientId`**: register an application at
   <https://www.openstreetmap.org/oauth2/applications>.
   - Redirect URI: the exact URL the page is served from, for example
     `https://example.org/humpty/`. For local use add `http://127.0.0.1:8000/`.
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

Login uses OAuth 2 with PKCE, so there is no client secret. The login token lives in
`localStorage`, which is why OSM text is escaped before it goes on the page and a content
security policy restricts scripts to the site itself.

## How this differs from OSM Relatify

HumPTy-osm is derived from [OSM Relatify](https://github.com/Zaczero/osm-relatify). Its engine is
a rewrite of the original's and began as an exact match of it
(see [where the stored results come from](docs/TESTING.md#where-the-stored-results-come-from)).
Matching the original's output is no longer a goal, and the differences are not listed one by
one. They follow these lines:

- **No server.** Everything runs in the browser. The visitor chooses where map data comes from: a
  list of Overpass endpoints, tried in order, or [Postpass](docs/ENGINE.md#postpass). Login is
  only needed to upload.
- **Same input, same output.** Where the original's result depended on the order in which Python
  went through a set, the engine uses ascending order.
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
- **More kinds of route.** Left-hand traffic, `oneway=-1` and the direction tags of tram track,
  turning circles driven out and back, U-turns where the relation or the user says the route
  doubles back, roundtrips that start at one stop and end at another, and tram routes that run
  over light rail track.
- **More stops.** For a bus route, stops and platforms are loaded with or without a name, and whatever
  their `highway` tag is. Those tagged only for another kind of transport, such as ferries, are not.
- **More help while editing.** Routes can be [found on the map](docs/ENGINE.md#finding-routes-in-view),
  changes are kept as a draft in the browser, there is undo and redo, a warning says when
  the map data is old, a stop can be made entry only or exit only, the relation's tags can be
  edited, and the route search can be cancelled. It takes as long as it needs for a route with
  some ways too many. A selection that is too tangled to search gets a warning that says so, and cannot be finished.

What the engine does in each case is described in the code, next to the code that does it;
[docs/ENGINE.md](docs/ENGINE.md#where-the-rules-are-written-down) says which file has what.

## Layout

| Path | Contents |
|---|---|
| `index.html`, `config.js` | The page and its configuration |
| `static/js/` | The page's scripts: what is on screen. Each part of the editor reads the one editing session and listens for its events, and `app.js` loads them all: what is on the map (`waysLayer.js`, `busStopsLayer.js`, `waysEndpoint.js`, `antPathLayer.js`), the panel over the map with its three views (`loadView.js`, with `routeFinder.js` for finding routes in view, `editView.js`, with `tagEditor.js` for the relation's tags, `submitView.js`), undo (`edits.js`), saving drafts (`draftSaver.js`) and the two queues (`waysRoute.js`, `downloadTriggers.js`). `tutorial.js` is the dialog that says how the editor is used, opened once for a new visitor and from the help button. Only `map.js` and `mapView.js` touch the map library: the first sets up the map, the second draws on it and handles clicks. `routeWorker.js` and `routeSearcher.js` run the route search in its own worker |
| `static/js/core/` | Page logic that needs no page, so it also runs (and is tested) under Node. `session.js` is the editing session: the relation that is open, the map data loaded for it, the user's changes and the calculated route. With it: the two queues (calculating the route after every change, downloading map), undo history, drafts, carrying a selection over when ways are cut differently, which ways and stops to show, the list of routes found in view (`routeList.js`), whether the visitor has been shown the tutorial and when it opens by itself (`tutorial.js`), the background map made for editing routes (`routeStyle.js`), text for the page |
| `static/js/engine/` | The engine. `engine.js` is the entry point |
| `tests/` | Tests |
| `docs/` | More for developers: testing, the engine, routes to try. Also the README's picture of the editor |
| `tools/serve.mjs` | A static file server for development |
| `tools/check.mjs` | Checks of the source that the tests cannot make (see [docs/TESTING.md](docs/TESTING.md#the-check)) |
| `tools/build-after-maps.mjs` | Writes the `*-after.osm` files of the test maps (see [docs/TESTING.md](docs/TESTING.md#test-maps)) |
| `tools/build-left-hand-traffic.mjs` | Makes the outlines of the places that drive on the left; its comment says how |
| `tools/build-hero.mjs` | Draws the picture at the top of the README and in link previews, `static/img/hero.png`; its comment says how to change it, such as adding a route type. With `--sticker` it draws only the egg, for printing |
| `tools/build-screenshot.mjs` | Takes the README's picture of the editor, `docs/editor.webp`. Run it again when the page looks different |
| `tools/browser.mjs` | Finds Chrome or Edge for the two above |
| `.github/workflows/ci.yml` | Runs the tests and the checks on GitHub for every push |

## Third-party code

| Project | Used for | Licence |
|---|---|---|
| [OSM Relatify](https://github.com/Zaczero/osm-relatify) | The application this one is derived from | [AGPL-3.0](https://github.com/Zaczero/osm-relatify/blob/main/LICENSE) |
| [Bootstrap](https://getbootstrap.com/) | Page layout and controls | [MIT](https://github.com/twbs/bootstrap/blob/main/LICENSE) |
| [Bootstrap Icons](https://icons.getbootstrap.com/) | The gear and the GitHub mark in the header | [MIT](https://github.com/twbs/icons/blob/main/LICENSE) |
| [country-coder](https://github.com/rapideditor/country-coder) | The outlines of the places that drive on the left | [ISC](https://github.com/rapideditor/country-coder/blob/main/LICENSE.md) |
| [MapLibre GL JS](https://maplibre.org/) | The map | [BSD 3-Clause](https://github.com/maplibre/maplibre-gl-js/blob/main/LICENSE.txt) |
| [Pinhead](https://pinhead.ink/) | Map pins, icons and the egg in the logo | [CC0 1.0](https://github.com/waysidemapping/pinhead/blob/main/LICENSE) |
| [Rapid](https://github.com/meta/Rapid) | The one-colour OpenStreetMap logo and the map layers icon | [ISC](https://github.com/meta/Rapid/blob/main/LICENSE.md) |
| [RBush](https://github.com/mourner/rbush) | Finding the ways near a stop | [MIT](https://github.com/mourner/rbush/blob/master/LICENSE) |
