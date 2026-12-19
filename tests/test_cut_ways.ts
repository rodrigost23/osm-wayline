// How the ways a route uses are cut when it is uploaded
// (https://github.com/watmildon/humPTy-osm/issues/14): only where the route
// enters a way, leaves it or turns round on it, not at every junction the
// editor cuts it at for clicking. See src/engine/cutWays.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cutForUpload, cutMemberIds } from "../src/engine/cutWays.ts";
import type { PathEntry } from "../src/engine/cutWays.ts";
import { createEngine } from "../src/engine/engine.ts";
import type {
  CalcRoute,
  Engine,
  MethodModel,
  MethodResult,
} from "../src/engine/engine.ts";
import { ringStart } from "../src/engine/relationBuilder.ts";
import type { Tags } from "../src/engine/tags.ts";
import { parseXml } from "../src/engine/xml.ts";
import { calcInput } from "./support/calcInput.ts";
import {
  PLATFORM,
  ROAD,
  ROUTE_TAGS,
  at,
  makeWorld,
  memberList,
  wayIds,
} from "./support/world.ts";
import type { WorldMap } from "./support/world.ts";

// ---------- the rule, on piece numbers ----------

// A path along way 20 in n editor pieces: piece k driven forwards, -k
// backwards; "10" and "30" are other ways.
const along =
  (n: number) =>
  (...path: (number | string)[]) =>
    path.map((k) =>
      typeof k === "number"
        ? { way: { id: `20_${Math.abs(k)}_${n}` }, reversed_latLngs: k < 0 }
        : { way: { id: k } },
    // TODO(ts-migration): cast to unknown as PathEntry[], not checked
    ) as unknown as PathEntry[];
const six = along(6);

const RULE: [string, PathEntry[], string[]][] = [
  ["used at one end", six(1, 2, 3), ["20_1_2"]],
  ["used at the other end", six(4, 5, 6), ["20_2_2"]],
  ["used in the middle", six(3, 4), ["20_2_3"]],
  ["used whole in one go", six(1, 2, 3, 4, 5, 6), ["20"]],
  ["used whole in one go, backwards", six(-6, -5, -4, -3, -2, -1), ["20"]],
  [
    "used whole, entered in the middle",
    six(4, 5, 6, "10", 1, 2, 3),
    ["20_2_2", "10", "20_1_2"],
  ],
  [
    "out to a turning point part-way along and back",
    six(1, 2, 3, -3, -2, -1),
    ["20_1_2", "20_1_2"],
  ],
  [
    "out to a turning point at the way's end and back",
    six(1, 2, 3, 4, 5, 6, -6, -5, -4, -3, -2, -1),
    ["20", "20"],
  ],
  [
    "two stretches with an unused gap",
    six(1, 2, "10", 5, 6),
    ["20_1_3", "10", "20_3_3"],
  ],
  [
    "overlapping stretches",
    six(2, 3, 4, 5, "10", -4, -3),
    ["20_2_5", "20_3_5", "20_4_5", "10", "20_3_5"],
  ],
  [
    "a route that starts part-way along",
    six(3, 4, 5, 6, "30"),
    ["20_2_2", "30"],
  ],
  ["a route that ends part-way along", six("30", 4, 5), ["30", "20_2_3"]],
  // a way that meets itself: the path goes from piece 1 straight to piece 4
  ["piece numbers that jump", six(1, 4, 5, 6), ["20_1_3", "20_3_3"]],
  ["ways not in pieces", six("10", "30"), ["10", "30"]],
  // a stem 1-2 and a loop 2-3-4-5-2, a side street at 4: round the loop
  // against the way's direction, the pieces follow on along the route but
  // not along the way
  [
    "the next piece by number, driven the other way (a way that meets itself)",
    along(3)("30", -2, -3, "30"),
    ["30", "20_2_3", "20_3_3", "30"],
  ],
  [
    "the same, round the loop the other way",
    along(3)("30", 3, 2, "30"),
    ["30", "20_3_3", "20_2_3", "30"],
  ],
  // a closed way cut at its closing node and at one junction, driven round
  // from that junction: two members, across the closing node
  [
    "a closed way of two pieces entered at its middle node",
    along(2)("30", 2, 1, "30"),
    ["30", "20_2_2", "20_1_2", "30"],
  ],
  [
    "the limit: a route across a roundabout's closing node has two members for that pass",
    along(4)("30", 4, 1, "31"),
    ["30", "20_3_3", "20_1_3", "31"],
  ],
];

for (const [title, path, expected] of RULE) {
  test(`the way members of a path: ${title}`, () => {
    assert.deepEqual(cutMemberIds(path), expected);
  });
}

// editor pieces of way 20 along nodes 1-7, one piece per pair of nodes; -k: piece k driven backwards
const piece = (k: number, n = 6) => ({ id: `20_${k}_${n}`, nodes: [k, k + 1] });
const routeOf = (path: number[], extra: number[]) => ({
  ways: path.map((k) => ({ way: piece(Math.abs(k)), reversed_latLngs: k < 0 })),
  extraWaysToUpdate: extra.map((k) => piece(k)),
});

test("the uploaded pieces join the editor pieces between the cuts", () => {
  const cut = cutForUpload(routeOf([2, 3, 4, 5, -4, -3], [6, 1]));
  assert.deepEqual([...cut.splitWays], [20]);
  assert.deepEqual(
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    [...cut.piecesByWay.get(20)!],
    [
      [1, "20_1_5"],
      [2, "20_2_5"],
      [3, "20_3_5"],
      [4, "20_4_5"],
      [5, "20_5_5"],
    ],
  );
  assert.deepEqual(
    [...cut.pieces.values()].map((p) => p.nodes),
    [
      [1, 2],
      [2, 3],
      [3, 4, 5],
      [5, 6],
      [6, 7],
    ],
  );
  assert.equal(cut.pieceOf.get("20_4_6"), "20_3_5");
  assert.equal(cut.pieceOf.get("20_6_6"), "20_5_5");
});

test("a way used whole is not cut, and a path of whole ways cuts nothing", () => {
  const cut = cutForUpload(routeOf([1, 2, 3, 4, 5, 6], []));
  assert.equal(cut.splitWays.size, 0);
  assert.equal(cut.pieces.size, 0);
});

test("a way that is cut needs all its editor pieces", () => {
  assert.throws(
    () => cutForUpload(routeOf([1, 2], [3, 4, 6])),
    /^AssertionError: Split ways are not complete: way 20 lacks 20_5_6$/,
  );
});

// ---------- going round a closed way ----------

// The rule before #14: start at the piece that starts where the member before
// meets the way; with none before, end at the piece that ends where the
// member after meets it; else the first piece.
// a way as ringStart reads it
type RingWay = NonNullable<Parameters<typeof ringStart>[1]>;
const ringStartBefore14 = (
  pieceNodes: number[][],
  beforeWay: RingWay | null,
  afterWay: RingWay | null,
) => {
  const touches = (way: RingWay, node: number | undefined) =>
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    way.nd[0]!["@ref"] === node || way.nd.at(-1)!["@ref"] === node;
  if (beforeWay) {
    const found = pieceNodes.findIndex((nodes) => touches(beforeWay, nodes[0]));
    return found >= 0 ? found : 0;
  }
  if (afterWay) {
    const found = pieceNodes.findIndex((nodes) =>
      touches(afterWay, nodes.at(-1)),
    );
    return found >= 0 ? (found + 1) % pieceNodes.length : 0;
  }
  return 0;
};
const xmlWay = (...nodes: number[]) =>
  // TODO(ts-migration): cast to unknown as RingWay, not checked
  ({ nd: nodes.map((n) => ({ "@ref": n })) }) as unknown as RingWay;

test("with every junction a cut, a closed way is gone round from where it was before", () => {
  // a ring 1-2-...-6-1 in six pieces, and an arm at each node
  const pieces = [1, 2, 3, 4, 5, 6].map((k) => [k, (k % 6) + 1]);
  const arms = [null, ...[1, 2, 3, 4, 5, 6].map((k) => xmlWay(100 + k, k))];
  for (const before of arms)
    for (const after of arms)
      assert.equal(
        ringStart(pieces, before, after),
        ringStartBefore14(pieces, before, after),
        JSON.stringify([before, after]),
      );
});

test("a closed way whose junction is inside a piece is gone round from that piece", () => {
  // the ring cut only at 1 and 4: the arm at 3 meets the first piece inside it
  const pieces = [
    [1, 2, 3, 4],
    [4, 5, 6, 1],
  ];
  assert.equal(ringStart(pieces, xmlWay(103, 3), null), 0);
  assert.equal(ringStart(pieces, xmlWay(105, 5), null), 1);
  assert.equal(ringStart(pieces, xmlWay(104, 4), null), 1); // starts there
  // no member before: it ends with the piece the member after meets
  assert.equal(ringStart(pieces, null, xmlWay(5, 105)), 0);
  assert.equal(ringStart(pieces, null, xmlWay(3, 103)), 1);
  assert.equal(ringStart(pieces, null, xmlWay(4, 104)), 1); // ends there
  assert.equal(ringStart(pieces, xmlWay(200, 201), null), 0); // nowhere on it
});

test("with every junction a cut, a member before that does not end on the closed way lets the member after decide", () => {
  // where the old rule took the first piece
  const pieces = [1, 2, 3, 4, 5, 6].map((k) => [k, (k % 6) + 1]);
  const away = xmlWay(200, 201);
  const after = xmlWay(3, 103);
  assert.equal(ringStartBefore14(pieces, away, after), 0);
  assert.equal(ringStart(pieces, away, after), 2); // ends with 2-3, where the member after meets it
});

test("going round a closed way, a piece at a junction comes before one with the junction inside it", () => {
  const pieces = [
    [1, 2, 3, 4],
    [4, 5, 6, 1],
  ];
  // a piece starts at the junction before: start there, whatever is after
  assert.equal(ringStart(pieces, xmlWay(104, 4), xmlWay(4, 104)), 1);
  // the junction before is inside a piece, and a piece ends at the junction after: end there
  assert.equal(ringStart(pieces, xmlWay(103, 3), xmlWay(4, 104)), 1);
  assert.equal(ringStart(pieces, xmlWay(105, 5), xmlWay(1, 101)), 0);
  // both junctions inside pieces: start with the one that holds the junction before
  assert.equal(ringStart(pieces, xmlWay(103, 3), xmlWay(5, 105)), 0);
  assert.equal(ringStart(pieces, xmlWay(105, 5), xmlWay(3, 103)), 1);
  // the junction before nowhere on the way: the one after decides
  assert.equal(ringStart(pieces, xmlWay(200, 201), xmlWay(3, 103)), 1);
  assert.equal(ringStart(pieces, xmlWay(200, 201), xmlWay(200, 202)), 0);
});

test("another route entering a roundabout between two cuts and leaving at one ends with the piece it leaves by", () => {
  // roundabout case 4: pieces w-s-e and e-n-w; the route enters from the
  // north arm (inside the second piece) and leaves by the west arm (w)
  const [w, s, e, n] = [1, 2, 3, 4];
  const pieces = [
    [w, s, e],
    [e, n, w],
  ];
  assert.equal(ringStart(pieces, xmlWay(100, n), xmlWay(w, 101)), 0); // w-e, then e-w: it ends at w
});

// ---------- through the engine, to the osmChange ----------

// A main street, way 20, east along nodes 1-7, about 90 m apart; a side street
// north from each of nodes 2-6 (ways 32-36, to nodes 42-46) cuts it into six
// pieces in the editor. Platforms on the south side.
const mainStreet = ({
  members,
  ways = {},
  nodes = {},
  nodeTags = {},
  relations = {},
}: {
  members: WorldMap["relations"][string]["members"];
  ways?: WorldMap["ways"];
  nodes?: WorldMap["nodes"];
  nodeTags?: Record<string, Tags>;
  relations?: WorldMap["relations"];
}) => {
  const definition: WorldMap = {
    nodes: {
      ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [n, at(n - 1)])),
      ...Object.fromEntries([2, 3, 4, 5, 6].map((n) => [40 + n, at(n - 1, 1)])),
      101: at(0.5, -0.1),
      102: at(1.5, -0.1),
      ...nodes,
    },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second"), ...nodeTags },
    ways: {
      20: { nodes: [1, 2, 3, 4, 5, 6, 7], tags: { ...ROAD, name: "Main" } },
      ...Object.fromEntries(
        [2, 3, 4, 5, 6].map((n) => [
          30 + n,
          { nodes: [n, 40 + n], tags: ROAD },
        ]),
      ),
      ...ways,
    },
    relations: { 1: { tags: ROUTE_TAGS, members }, ...relations },
  };
  return definition;
};

const load = async (definition: WorldMap) => {
  const world = makeWorld(definition);
  const engine = createEngine({ transport: world.transport });
  const query = await engine.call("query", { relationId: 1 });
  return { world, engine, query };
};

// the parts of an osmChange read here
type OscWay = { "@id": string; nd: { "@ref": string }[] };
type OscRelation = {
  "@id": string;
  member: { "@type": string; "@ref": string; "@role": string }[];
};
type Change = {
  create: { way?: OscWay[] };
  modify: { way?: OscWay[]; relation: OscRelation[] };
};
type Query = MethodResult<"query">;

const changeOf = async (
  engine: Engine,
  route: CalcRoute,
  query: Query,
): Promise<{ osc: string; change: Change }> => {
  const osc = await engine.call("download_osm_change", {
    relationId: 1,
    route,
    tags: query.tags,
  // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
  } as MethodModel<"download_osm_change">);
  return {
    osc,
    change: parseXml(osc, {
      forceList: ["way", "relation", "member", "nd", "tag"],
    }).osmChange,
  };
};
const refs = (way: OscWay) => way.nd.map((nd) => Number(nd["@ref"]));
const createdWays = (change: Change) =>
  (change.create.way ?? []).map((way) => [way["@id"], refs(way)]);
const modifiedWays = (change: Change) =>
  (change.modify.way ?? []).map((way) => [way["@id"], refs(way)]);
const relationMembers = (change: Change, id: number) =>
  change.modify.relation
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    .find((r) => r["@id"] === String(id))!
    .member.map((m) => `${m["@type"]}/${m["@ref"]}:${m["@role"]}`);
const others = (except: number[]) =>
  new Set(
    [1, 2, 3, 4, 5, 6]
      .filter((k) => !except.includes(k))
      .map((k) => `20_${k}_6`),
  );

test("a way of many pieces used at one end is cut once, and joined again beyond", async () => {
  const definition = mainStreet({
    members: [
      ["node", 101, "platform"],
      ["node", 102, "platform"],
      ["way", 20, ""],
    ],
  });
  const { engine, query } = await load(definition);
  assert.equal(
    Object.keys(query.ways).filter((id) => id.startsWith("20_")).length,
    6,
  );

  // the route now ends at the second side street
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: others([1, 2]), stopWay: "20_2_6" }),
    startWay: "20_1_6",
  });
  assert.deepEqual(wayIds(route), ["20_1_6", "20_2_6"]);
  assert.deepEqual(memberList(route).slice(-1), ["way/20_1_2:"]);

  const { osc, change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3]]]);
  assert.deepEqual(createdWays(change), [["-1", [3, 4, 5, 6, 7]]]);
  // together they are the way as it was
  assert.deepEqual(
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    [...refs(change.modify.way![0]!), ...refs(change.create.way![0]!).slice(1)],
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    definition.ways[20]!.nodes,
  );
  assert.deepEqual(relationMembers(change, 1).slice(-1), ["way/20:"]);

  // the route as the page hands it back: through the worker, a draft or a file
  for (const copy of [
    structuredClone(route),
    JSON.parse(JSON.stringify(route)),
  ])
    assert.equal((await changeOf(engine, copy, query)).osc, osc);
});

test("a member list that does not fit the cut is refused, never uploaded", async () => {
  const { engine, query } = await load(
    mainStreet({
      members: [
        ["node", 101, "platform"],
        ["node", 102, "platform"],
        ["way", 20, ""],
      ],
    }),
  );
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: others([1, 2]), stopWay: "20_2_6" }),
    startWay: "20_1_6",
  });
  const wayAt = route.members.findIndex((m) => m.id === "20_1_2");

  for (const wrong of ["20_1_6", "20_1_3", "20"]) {
    const members = route.members.map((m, i) =>
      i === wayAt ? { ...m, id: wrong } : m,
    );
    const { error } = await engine.dispatch("download_osm_change", {
      relationId: 1,
      route: { ...route, members },
      tags: query.tags,
    // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
    } as MethodModel<"download_osm_change">);
    assert.equal(error?.status, 400, wrong);
    assert.ok(
      // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
      error!.detail.startsWith("The member list does not fit the route"),
      // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
      error!.detail,
    );
  }
});

test("where nothing is joined, new ways are numbered as before", async () => {
  // the route uses the middle piece of way 20 only, between the side streets
  // at 3 and 4: every editor piece is uploaded as it is
  const definition = mainStreet({
    members: [
      ["node", 101, "platform"],
      ["way", 20, ""],
    ],
    nodes: { 101: at(2.5, -0.1) },
    nodeTags: { 102: {} },
  });
  delete definition.ways[32];
  delete definition.ways[35];
  delete definition.ways[36];
  const { engine, query } = await load(definition);
  assert.deepEqual(
    Object.keys(query.ways)
      .filter((id) => id.startsWith("20_"))
      .sort(),
    ["20_1_3", "20_2_3", "20_3_3"],
  );
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, {
      deselect: new Set(["20_1_3", "20_3_3"]),
      stopWay: "20_2_3",
    }),
    startWay: "20_2_3",
  });
  assert.deepEqual(memberList(route).slice(-1), ["way/20_2_3:"]);

  // before: the members' pieces first, then the other pieces in order, the first piece keeping the id
  const before = new Map();
  let next = -1;
  // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
  for (const item of [...route.members, ...route.extraWaysToUpdate!]) {
    const [, k] = String(item.id).split("_");
    if (k === undefined || before.has(item.id)) continue;
    before.set(item.id, k === "1" ? "20" : String(next--));
  }
  const { change } = await changeOf(engine, route, query);
  const pieceNodes = new Map(
    Object.values(query.ways).map((way) => [way.id, way.nodes]),
  );
  const expected = [...before].map(([id, osmId]) => [
    osmId,
    pieceNodes.get(id),
  ]);
  assert.deepEqual(
    [...modifiedWays(change), ...createdWays(change)].sort(),
    expected.sort(),
  );
  assert.deepEqual(relationMembers(change, 1).slice(-1), [
    `way/${before.get("20_2_3")}:`,
  ]);
});

test("a way used whole but entered in the middle is cut once, where the route enters and leaves it", async () => {
  // the route comes down side street 34 to node 4, drives east to the end of
  // way 20, round loop 60 back to its start, and east again to node 4
  const definition = mainStreet({
    members: [
      ["node", 101, "platform"],
      ["node", 102, "platform"],
      ["way", 34, ""],
      ["way", 20, ""],
      ["way", 60, ""],
    ],
    nodes: {
      70: at(6, 2),
      71: at(0, 2),
      101: at(4.5, -0.1),
      102: at(0.5, -0.1),
    },
    ways: { 60: { nodes: [7, 70, 71, 1], tags: ROAD } },
  });
  const { engine, query } = await load(definition);
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { stopWay: "20_3_6" }),
    startWay: "34",
  });
  assert.deepEqual(wayIds(route), [
    "34",
    "20_4_6",
    "20_5_6",
    "20_6_6",
    "60",
    "20_1_6",
    "20_2_6",
    "20_3_6",
  ]);
  assert.deepEqual(memberList(route).slice(-4), [
    "way/34:",
    "way/20_2_2:",
    "way/60:",
    "way/20_1_2:",
  ]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3, 4]]]);
  assert.deepEqual(createdWays(change), [["-1", [4, 5, 6, 7]]]);
  assert.deepEqual(relationMembers(change, 1).slice(-4), [
    "way/34:",
    "way/-1:",
    "way/60:",
    "way/20:",
  ]);
});

test("a way driven out part-way to a turning circle and back is cut at the turning circle only", async () => {
  // from way 10 east along way 20 to the turning circle at node 4, and back
  const definition = mainStreet({
    members: [
      ["node", 101, "platform"],
      ["node", 102, "platform"],
      ["way", 10, ""],
      ["way", 20, ""],
    ],
    nodes: { 0: at(-1), 102: at(1.5, 0.1) },
    nodeTags: { 4: { highway: "turning_circle" } },
    ways: { 10: { nodes: [0, 1], tags: ROAD } },
  });
  const { engine, query } = await load(definition);
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: others([1, 2, 3]), stopWay: "10" }),
    startWay: "10",
  });
  assert.deepEqual(wayIds(route), [
    "10",
    "20_1_6",
    "20_2_6",
    "20_3_6",
    "20_3_6",
    "20_2_6",
    "20_1_6",
    "10",
  ]);
  assert.deepEqual(memberList(route).slice(-4), [
    "way/10:",
    "way/20_1_2:",
    "way/20_1_2:",
    "way/10:",
  ]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3, 4]]]);
  assert.deepEqual(createdWays(change), [["-1", [4, 5, 6, 7]]]);
  assert.deepEqual(relationMembers(change, 1).slice(-4), [
    "way/10:",
    "way/20:",
    "way/20:",
    "way/10:",
  ]);
});

// The route comes down side street 33 to node 3, east along way 20 to node 5
// and up side street 35: way 20 is used in the middle, so three pieces result.
const middleOfMain = () =>
  mainStreet({
    members: [
      ["node", 101, "platform"],
      ["node", 102, "platform"],
      ["way", 33, ""],
      ["way", 20, ""],
      ["way", 50, ""],
      ["way", 35, ""],
    ],
    nodes: {
      8: at(7),
      101: at(2.5, -0.1),
      102: at(3.5, -0.1),
      51: at(2, -0.3),
      52: at(4, -0.3),
    },
    ways: {
      40: { nodes: [7, 8], tags: ROAD },
      // a footpath the relation lists, which the editor does not load
      50: { nodes: [51, 52], tags: { highway: "footway" } },
    },
    relations: {
      // no left turn from way 20 into way 40 at the east end
      2: {
        tags: { type: "restriction", restriction: "no_left_turn" },
        members: [
          ["way", 20, "from"],
          ["node", 7, "via"],
          ["way", 40, "to"],
        ],
      },
      3: {
        tags: { type: "street", name: "Main" },
        members: [
          ["way", 20, "street"],
          ["way", 40, "street"],
        ],
      },
    },
  });
const middleRoute = async () => {
  const { engine, query } = await load(middleOfMain());
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: others([3, 4]), stopWay: "35" }),
    startWay: "33",
  });
  return { engine, query, route };
};

test("a way used in the middle gives the other relations its three pieces: the restriction the one at the junction", async () => {
  const { engine, query, route } = await middleRoute();
  assert.deepEqual(wayIds(route), ["33", "20_3_6", "20_4_6", "35"]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3]]]);
  assert.deepEqual(createdWays(change), [
    ["-1", [3, 4, 5]],
    ["-2", [5, 6, 7]],
  ]);
  assert.deepEqual(relationMembers(change, 2), [
    "way/-2:from",
    "node/7:via",
    "way/40:to",
  ]);
  assert.deepEqual(relationMembers(change, 3), [
    "way/20:street",
    "way/-1:street",
    "way/-2:street",
    "way/40:street",
  ]);
});

test("a member the editor does not load stays in its place beside a way cut for upload", async () => {
  const { engine, query, route } = await middleRoute();
  assert.deepEqual(memberList(route).slice(-4), [
    "way/33:",
    "way/20_2_3:",
    "way/50:",
    "way/35:",
  ]);
  assert.ok(route.warnings.some((w) => w.code === "members_not_loaded"));

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(relationMembers(change, 1).slice(-4), [
    "way/33:",
    "way/-1:",
    "way/50:",
    "way/35:",
  ]);
});

// https://github.com/Zaczero/osm-relatify/issues/124
test("a route going straight through a crossing of two ways makes no cut there", async () => {
  // way 20 along 1-5 is crossed by way 80 at node 3 (two tram tracks at a
  // railway crossing, say: no turning there), and a side street meets it at
  // node 4, where the route ends
  const definition: WorldMap = {
    nodes: {
      1: at(0),
      2: at(1),
      3: at(2),
      4: at(3),
      5: at(4),
      81: at(2, 1),
      82: at(2, -1),
      44: at(3, 1),
      101: at(0.5, -0.1),
      102: at(2.5, -0.1),
    },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
    ways: {
      20: { nodes: [1, 2, 3, 4, 5], tags: ROAD },
      80: { nodes: [81, 3, 82], tags: ROAD },
      34: { nodes: [4, 44], tags: ROAD },
    },
    relations: {
      1: {
        tags: ROUTE_TAGS,
        members: [
          ["node", 101, "platform"],
          ["node", 102, "platform"],
          ["way", 20, ""],
        ],
      },
    },
  };
  const { engine, query } = await load(definition);
  assert.deepEqual(
    Object.keys(query.ways)
      .filter((id) => id.startsWith("20_"))
      .sort(),
    ["20_1_3", "20_2_3", "20_3_3"],
  );
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, {
      deselect: new Set(["20_3_3"]),
      stopWay: "20_2_3",
    }),
    startWay: "20_1_3",
  });
  assert.deepEqual(memberList(route).slice(-1), ["way/20_1_2:"]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3, 4]]]);
  assert.deepEqual(createdWays(change), [["-1", [4, 5]]]);
});

test("a member list that names the right pieces in the wrong places is refused", async () => {
  // east along way 20 to node 4, round by side streets 34 and 35 and the
  // back street 70, and on along way 20 from node 5
  const definition = mainStreet({
    members: [
      ["node", 101, "platform"],
      ["node", 102, "platform"],
      ["way", 20, ""],
      ["way", 34, ""],
      ["way", 70, ""],
      ["way", 35, ""],
    ],
    nodes: { 102: at(5.5, -0.1) },
    ways: { 70: { nodes: [44, 45], tags: ROAD } },
  });
  const { engine, query } = await load(definition);
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, {
      deselect: new Set(["20_4_6"]),
      stopWay: "20_6_6",
    }),
    startWay: "20_1_6",
  });
  assert.deepEqual(memberList(route).slice(-5), [
    "way/20_1_3:",
    "way/34:",
    "way/70:",
    "way/35:",
    "way/20_3_3:",
  ]);
  await changeOf(engine, route, query); // as it is: fine

  // pieces that exist, but not the ones the route drives there: it would upload way 20 twice
  const members = route.members.map((m) =>
    m.id === "20_3_3" ? { ...m, id: "20_1_3" } : m,
  );
  const { error } = await engine.dispatch("download_osm_change", {
    relationId: 1,
    route: { ...route, members },
    tags: query.tags,
  // TODO(ts-migration): the code sends tags, which the download_osm_change model does not declare
  } as MethodModel<"download_osm_change">);
  assert.equal(error?.status, 400);
  assert.ok(
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    error!.detail.startsWith("The member list does not fit the route"),
    // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
    error!.detail,
  );
});

// https://github.com/watmildon/humPTy-osm/issues/14, found in review
test("a way that meets itself is cut where the route enters and leaves its loop", async () => {
  // way 20: a stem 1-2 and a loop 2-3-4-5-2; side street 30 meets the loop at 4
  const definition: WorldMap = {
    nodes: {
      1: at(0),
      2: at(1),
      3: at(2, 1),
      4: at(3),
      5: at(2, -1),
      6: at(4),
      101: at(2, 1.1),
      102: at(2, -1.1),
    },
    nodeTags: { 101: PLATFORM("North"), 102: PLATFORM("South") },
    ways: {
      20: { nodes: [1, 2, 3, 4, 5, 2], tags: ROAD },
      30: { nodes: [6, 4], tags: ROAD },
    },
    relations: {
      1: {
        tags: ROUTE_TAGS,
        members: [
          ["node", 101, "platform"],
          ["node", 102, "platform"],
          ["way", 30, ""],
          ["way", 20, ""],
        ],
      },
    },
  };
  const { engine, query } = await load(definition);
  assert.deepEqual(
    Object.keys(query.ways)
      .filter((id) => id.startsWith("20_"))
      .sort(),
    ["20_1_3", "20_2_3", "20_3_3"],
  );
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: new Set(["20_1_3"]), stopWay: "30" }),
    startWay: "30",
  });
  // in on 30, round the loop one way or the other, out on 30
  const loop = wayIds(route).slice(1, -1);
  assert.deepEqual([...loop].sort(), ["20_2_3", "20_3_3"]);
  assert.deepEqual(memberList(route).slice(-4), [
    "way/30:",
    ...loop.map((id) => `way/${id}:`),
    "way/30:",
  ]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2]]]);
  // new ways in the order the route lists them
  const nodesOf: Record<string, number[]> = {
    "20_2_3": [2, 3, 4],
    "20_3_3": [4, 5, 2],
  };
  assert.deepEqual(
    createdWays(change),
    loop.map((id, i) => [String(-1 - i), nodesOf[id]]),
  );
  // street 30 meets each of them at an end
  // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
  for (const way of change.create.way!)
    assert.ok([refs(way)[0], refs(way).at(-1)].includes(4));
});

test("a closed way cut at one junction and driven round from it is listed in two pieces", async () => {
  // a ring 1-2-3-4-1 with an arm, way 30, at node 3; the route comes in on
  // the arm, goes round once and leaves on it, across the ring's closing node
  const definition: WorldMap = {
    nodes: {
      1: at(0),
      2: at(1, -1),
      3: at(2),
      4: at(1, 1),
      6: at(3),
      101: at(1, -1.1),
      102: at(1, 1.1),
    },
    nodeTags: { 101: PLATFORM("South"), 102: PLATFORM("North") },
    ways: {
      20: { nodes: [1, 2, 3, 4, 1], tags: ROAD },
      30: { nodes: [6, 3], tags: ROAD },
    },
    relations: {
      1: {
        tags: ROUTE_TAGS,
        members: [
          ["node", 101, "platform"],
          ["node", 102, "platform"],
          ["way", 30, ""],
          ["way", 20, ""],
        ],
      },
    },
  };
  const { engine, query } = await load(definition);
  assert.deepEqual(
    Object.keys(query.ways)
      .filter((id) => id.startsWith("20_"))
      .sort(),
    ["20_1_2", "20_2_2"],
  );
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { stopWay: "30" }),
    startWay: "30",
  });
  const ring = wayIds(route).slice(1, -1);
  assert.deepEqual([...ring].sort(), ["20_1_2", "20_2_2"]);
  // both pieces, not the whole way: the route does not start the ring at its closing node
  assert.deepEqual(memberList(route).slice(-4), [
    "way/30:",
    ...ring.map((id) => `way/${id}:`),
    "way/30:",
  ]);

  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2, 3]]]);
  assert.deepEqual(createdWays(change), [["-1", [3, 4, 1]]]);
});

test("a selected piece the route does not drive is joined into the pieces like any other", async () => {
  // way 20 along 1-4, side streets 32 at node 2 and 33 at node 3; the route
  // turns off at node 2, though the piece 2-3 is still selected. Also
  // selected and not driven: way 33, whole, and the pieces of way 50, a
  // street the path never touches, cut by way 51
  const definition: WorldMap = {
    nodes: {
      1: at(0),
      2: at(1),
      3: at(2),
      4: at(3),
      42: at(1, 1),
      43: at(2, 1),
      52: at(0, -2),
      53: at(1, -2),
      54: at(2, -2),
      55: at(1, -3),
      101: at(0.5, -0.1),
      102: at(1.1, 0.5),
    },
    nodeTags: { 101: PLATFORM("First"), 102: PLATFORM("Second") },
    ways: {
      20: { nodes: [1, 2, 3, 4], tags: ROAD },
      32: { nodes: [2, 42], tags: ROAD },
      33: { nodes: [3, 43], tags: ROAD },
      50: { nodes: [52, 53, 54], tags: ROAD },
      51: { nodes: [53, 55], tags: ROAD },
    },
    relations: {
      1: {
        tags: ROUTE_TAGS,
        members: [
          ["node", 101, "platform"],
          ["node", 102, "platform"],
          ["way", 20, ""],
          ["way", 32, ""],
          ["way", 33, ""],
          ["way", 50, ""],
        ],
      },
    },
  };
  const { engine, query } = await load(definition);
  const route = await engine.call("calc_route", {
    ...calcInput(1, query, { deselect: new Set(["20_3_3"]), stopWay: "32" }),
    startWay: "20_1_3",
  });
  assert.deepEqual(wayIds(route), ["20_1_3", "32"]);
  assert.ok(
    route.warnings.some((w) => w.code === "ways_not_used"),
    JSON.stringify(route.warnings.map((w) => w.code)),
  );
  // TODO(ts-migration): a value is asserted not to be null or undefined, not checked
  assert.ok(route.extraWaysToUpdate!.some((way) => way.id === "20_2_3"));
  // the pieces of way 20 only: not the selected whole way, nor pieces of a way off the path
  assert.ok(
    query.ways["50_1_2"]?.member && query.ways["33"]?.member,
    Object.keys(query.ways).join(),
  );
  assert.deepEqual(
    (
      // TODO(ts-migration): cast to {, not checked; a value is asserted not to be null or undefined, not checked
      route.extraWaysToUpdate! as {
        id: string | number;
        nodes: number[];
        member?: boolean;
      }[]
    )
      .filter((way) => way.member)
      .map((way) => way.id),
    ["20_2_3"],
  );

  const checked = await engine.call("check_split_relations", {
    relationId: 1,
    route,
  });
  assert.deepEqual(checked.warnings, []);
  const { change } = await changeOf(engine, route, query);
  assert.deepEqual(modifiedWays(change), [["20", [1, 2]]]);
  assert.deepEqual(createdWays(change), [["-1", [2, 3, 4]]]);
});
