// The changes to a relation's members, in the order the relation has them, as a diff
// does (see src/engine/relationBuilder.ts, diffMembers): what is taken off and put in
// between two members that keep their place comes out in that place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffMembers, memberKind } from "../src/engine/relationBuilder.ts";

const node = (ref: string, role = "stop") => ({ type: "node", ref, role })

test("members that stay the same make no changes", () => {
  assert.deepEqual(diffMembers([node("1"), node("2")], [node("1"), node("2")]), [])
})

test("a member put in between two that stay is listed between them", () => {
  const changes = diffMembers([node("1"), node("3")], [node("1"), node("2"), node("3")])
  assert.deepEqual(changes, [{ op: "add", type: "node", ref: "2", role: "stop" }])
})

test("a member taken off and one put in at the same place: taken off first, then put in", () => {
  const changes = diffMembers([node("1"), node("2"), node("3")], [node("1"), node("4"), node("3")])
  assert.deepEqual(changes.map((change) => `${change.op} ${change.ref}`), ["del 2", "add 4"])
})

test("a member that keeps its place with another role is a role change at that place", () => {
  const changes = diffMembers([node("1"), node("2", "stop")], [node("1"), node("2", "stop_exit_only")])
  assert.deepEqual(changes, [{ op: "role", type: "node", ref: "2", role: "stop_exit_only", before: "stop", after: "stop_exit_only" }])
})

test("changes come in the order of the relation, not all removals first", () => {
  const was = [node("1"), node("2"), node("3"), node("4")]
  const now = [node("1"), node("5"), node("3"), node("6"), node("4")]
  const changes = diffMembers(was, now)
  // 1, 3 and 4 keep their place; 2 becomes 5 between 1 and 3, and 6 comes after 3
  assert.deepEqual(changes.map((change) => `${change.op} ${change.ref}`), ["del 2", "add 5", "add 6"])
})

test("what a member is comes from its tags", () => {
  assert.equal(memberKind({ public_transport: "stop_position", bus: "yes" }), "stop position")
  assert.equal(memberKind({ public_transport: "platform", highway: "bus_stop" }), "platform")
  assert.equal(memberKind({ public_transport: "station" }), "station")
  assert.equal(memberKind({ highway: "bus_stop" }), "bus stop")
  assert.equal(memberKind({ railway: "tram_stop" }), "tram stop")
  assert.equal(memberKind({ name: "Nowhere" }), "")
})
