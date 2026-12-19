# Test routes

Route relations for trying the editor by hand: one of each vehicle, then five in each of five cities. All of them loaded in the engine on 2026-12-04. They are live OpenStreetMap data, so the counts drift and a route can be reworked or deleted.

To open one, paste the ID into the load box, or add `?relation=<id>&load=1` to the page address, for example `http://127.0.0.1:8000/?relation=2254126&load=1`.

"Pieces" is the number of member way pieces after loading (ways are cut where they meet other ways), a rough measure of size. "Stops" is the number of member stops as the editor groups them.

## One of each vehicle

The stop pins on the map show the vehicle of the route. These three are small and all in Seattle, so they are quick to load and compare.

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 6752443 | bus 33 | Discovery Park → Downtown Seattle | 118 | 32 |
| 6802120 | trolleybus 10 | to Downtown Seattle | 49 | 13 |
| 4748655 | tram (South Lake Union Streetcar) | Pacific Place → Fairview & Campus Drive | 3 | 9 |

More trolleybuses: 6802021 (route 3, Madrona → Downtown Seattle; 81 pieces, 21 stops). More trams: the two Berlin M4 routes below.

## New York

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 2255524 | bus M42 | Circle Line Pier → East Side | 43 | 16 |
| 2254126 | bus M50 | East Midtown → West Midtown | 47 | 21 |
| 2624128 | bus M34 SBS | Javits Center → Waterside Plaza | 76 | 14 |
| 2632931 | bus M104 | Harlem → Port Authority Bus Terminal | 116 | 21 |
| 2632957 | bus M103 | East Harlem → City Hall | 182 | 13 |

## London

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 3970116 | bus 11 | Waterloo → Fulham Broadway | 223 | 24 |
| 3970115 | bus 11 | Fulham Town Hall → Waterloo | 227 | 16 |
| 4055533 | bus 100 | Shadwell → St Bartholomew's Hospital | 256 | 8 |
| 333491 | bus 40 | Clerkenwell Road → Dulwich Library | 273 | 20 |
| 909563 | bus 23 | Great Western Road → Aldwych | 278 | 22 |

## Berlin

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 2012421 | tram M4 | Falkenberg → S Hackescher Markt | 79 | 13 |
| 2012423 | tram M4 | S Hackescher Markt → Falkenberg | 80 | 10 |
| 1900690 | bus 100 | S+U Alexanderplatz → S+U Zoologischer Garten | 147 | 17 |
| 1900691 | bus 100 | S+U Zoologischer Garten → S+U Alexanderplatz | 173 | 17 |
| 1993863 | bus M41 | Sonnenallee/Baumschulenstraße → S+U Hauptbahnhof | 239 | 26 |

## Sydney

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 3341569 | bus 431 | Glebe Point → City Martin Place | 106 | 18 |
| 3381668 | bus 343 | Kingsford → City Circular Quay | 173 | 35 |
| 3381550 | bus 333 | North Bondi → City Circular Quay (limited stops) | 179 | 28 |
| 3381474 | bus 311 | Central Belmore Park → City Millers Point | 191 | 30 |
| 3381690 | bus 352 | Marrickville Metro → Bondi Junction | 196 | 35 |

## Tokyo

| ID | Route | Line | Pieces | Stops |
|---|---|---|---|---|
| 3447964 | bus 都05-1 | 東京駅丸の内南口 → 晴海埠頭 | 73 | 15 |
| 3448061 | bus 都05-2 | 東京駅丸の内南口 → 東京ビッグサイト | 106 | 21 |
| 915126 | bus 東22 | 錦糸町駅前 → 東京駅丸の内北口 | 134 | 27 |
| 3821738 | bus 東98 | 等々力操車所 → 東京駅南口 | 193 | 42 |
| 3046520 | bus 秋26 | 葛西駅前 → 秋葉原駅前 | 199 | 30 |

## Left-hand traffic

A stop is served from the side of the road that traffic keeps to where the stop is (see [drivingSide.js](../static/js/engine/drivingSide.js)). London, Sydney and Tokyo above already drive on the left. These add other places, and loops, where the driving side decides which way round the route goes. All of them loaded in the engine on 2026-12-12.

| ID | Route | Line | Pieces | Stops | Notes |
|---|---|---|---|---|---|
| 19327832 | bus X40 | Reading Station → Oxford Westgate | 435 | 63 | The loop driven the wrong way round in [#29](https://github.com/watmildon/humPTy-osm/issues/29); now the same as on OpenStreetMap |
| 1805361 | bus 101 | Vredehoek → Civic Centre, clockwise (Cape Town) | 103 | 15 | A loop; the same as on OpenStreetMap |
| 2349830 | bus 261 | Ang Mo Kio Interchange ↺ Ang Mo Kio Avenue 10 (Singapore) | 100 | 13 | A loop; an unused way, and not a valid roundtrip |
| 6479785 | bus GOKL-01 | Suria KLCC ↺ Bukit Bintang (Kuala Lumpur) | 160 | 15 | A loop; not a valid roundtrip |
| 457147 | bus 6 | Howth → Lower Abbey Street (Dublin) | 287 | 25 | |
| 3616735 | tram (Luas Red Line) | Connolly → Tallaght (Dublin) | 53 | 25 | |
| 1755821 | bus 1 | Star Ferry → Chuk Yuen Estate (Hong Kong) | 166 | 26 | |
| 2148296 | bus 402 | Sathorn → Ratchapruek (Bangkok) | 105 | 14 | |
| 17252500 | bus 212 | Bandra Reclamation → Sewri (Mumbai) | 127 | 25 | |
| 14711962 | bus 106 | Banana → Koja (Nairobi) | 331 | 49 | Some ways not used |

## Across a driving-side border

Each stop is placed by the driving side where it is, so a route can change sides partway. The only such routes found on OpenStreetMap (2026-12-12) cross from Hong Kong, which drives on the left, into mainland China, which drives on the right. The warnings noted come from the relations as they are: the engine gave the same ones before it knew about driving sides.

| ID | Route | Line | Pieces | Stops | Notes |
|---|---|---|---|---|---|
| 21703741 | bus B10 | Kwai Fong (Kwai Tsui Estate) → Huanggang Port | 303 | 4 | The last stop, in Shenzhen, is on the right |
| 11366020 | minibus 44B | Tuen Mun Station → Huanggang Port | 242 | 16 | The last stop is on the right. Some ways not used, and the end and a stop not reached |
| 6045487 | bus B3X | Tuen Mun Town Centre → Shenzhen Bay Port | 113 | 4 | **Known wrong:** the Hong Kong Port Area at Shenzhen Bay drives on the left, but it is inside Shenzhen on the outlines, so the last stop is placed for right-hand traffic |
| 8858108 | bus 港珠線 | Hong Kong–Zhuhai–Macao Bridge shuttle, Hong Kong → Zhuhai | 71 | 1 | Left at the Hong Kong port, right on the bridge and in Zhuhai. The relation is incomplete: 25 ways unused, the end not reached, and only the Hong Kong one of its two platforms found as a stop |

## Already used by the tests

The recorded routes in [tests/recorded/scenarios.mjs](../tests/recorded/scenarios.mjs): 6752443, 6833791 and 5145486 (bus, Seattle), 1621889 (bus, Kraków), 4748655 (tram, Seattle), 4566679 (tram, Portland, roundtrip).
