// Writes the *-after.osm file of each test map (tests/testdata-*.osm): the map
// as it is after the engine has run every case, to review in JOSM next to the
// map itself. See docs/TESTING.md. Run it after changing a test map or what the
// engine does with one; tests/test_restrictions.ts fails while they differ.
//
//   node tools/build-after-maps.mjs
import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { TEST_MAPS, afterUrl, buildAfterMap } from "../tests/support/testMaps.ts"

for (const url of TEST_MAPS) {
    const target = afterUrl(url)
    writeFileSync(target, await buildAfterMap(url))
    console.log(`wrote ${fileURLToPath(target)}`)
}
