# HumPTy-osm
<img width="1280" alt="HumPTy-osm: put Public Transport routes back together. Bus, trolleybus, tram." src="public/img/hero.png" />

**Put OpenStreetMap bus, trolleybus, tram, subway and train routes together again.** You pick the roads
and the stops. We work out the path, the order and the roles.

**[Try it: watmildon.github.io/humPTy-osm](https://watmildon.github.io/humPTy-osm/)**


## How to use it

<img width="1147" alt="A bus route open in the editor: its stops and an error in a panel, its roads and stops on the map" src="docs/editor.webp" />

Enter the ID of a route relation and press **Load**. Don't know the ID? Zoom in on the map, press **Find in view** and pick one from the list.

Click a road to add it to the route or take it off, and click a stop to do the same. After every change we recheck the route for possible errors. Right-click a road on the route to make it the start or the
end. A dashed line joins each platform to its stop position; to change it, right-click the platform or the stop position and pick **Pair with platform / stop**.

When it looks right, press **Review & upload** to review your changes, then **Upload to OSM**. You
can also **Download .osc** and open the change in JOSM instead.

## What's different from OSM Relatify

HumPTy-osm is forked from [OSM Relatify](https://github.com/Zaczero/osm-relatify) by Kamil
Monicz. It started as a port to the browser and has since gone its own way, so please send 
bugs here, not to the original. Here is a non-exhaustive list of features and architecture changes:

* Runs entirely in your browser.
* Find routes on the map instead of looking up relation IDs
* Specify your own Overpass or Postpass instance to get data from
* Sessions saved in local storage so refreshes and poweroutages don't lose work
* Undo/Redo stack
* No logging in until you need it (upload)
* No time limit on the analysis engine, complex routes can complete checking

## Credits

This editor stands on other people's work:

* [OSM Relatify](https://github.com/Zaczero/osm-relatify) by Kamil Monicz, the original editor
  and its route analysis.
* [HumPTy-osm](https://github.com/watmildon/humPTy-osm) by Matt Whilden
  ([watmildon](https://github.com/watmildon)), which brought it into the browser.
* [Ryan Bush's fork of OSM Relatify](https://github.com/ryan-bush/osm-relatify), for where a new
  stop position goes on a road, and its tags.
* Everyone else who has contributed to either.

Aerial imagery is listed by the [Editor Layer Index](https://github.com/osmlab/editor-layer-index),
and each layer's own credit is shown on the map. Map by [MapLibre GL JS](https://maplibre.org/). Pins and icons from
[Material Symbols](https://fonts.google.com/icons), the egg in the logo from
[Pinhead](https://pinhead.ink/). Map data ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

Working on the code or running your own copy? See [DEVELOPING.md](DEVELOPING.md).

## License

AGPL-3.0, the same as the original; see [LICENSE](LICENSE). Third-party licences are listed in
[DEVELOPING.md](DEVELOPING.md#third-party-code).
