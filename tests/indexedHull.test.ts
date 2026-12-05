import { test } from 'node:test';
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { buildIndexedHull, buildAllPanelSolids } from '../src/engine/indexedHull';
import { DEFAULT_TRUCK_SPEC } from '../src/engine/truckSpec';
import { computeUnitFaceNormal } from '../src/engine/cadLoft';
import { buildProceduralVehicle } from '../src/engine/vehicleBuilder';
import { DEFAULT_LOADOUT } from '../src/engine/vehicleSpecs';

type Tri = [number, number, number];
function edgeStats(tris: Tri[]) {
  const directed = new Map<string, number>();
  for (const [a, b, c] of tris) for (const [u, v] of [[a, b], [b, c], [c, a]]) {
    const k = `${u},${v}`; directed.set(k, (directed.get(k) ?? 0) + 1);
  }
  let boundary = 0, flipped = 0, nonManifold = 0;
  for (const [k, n] of directed) {
    const [u, v] = k.split(',');
    const back = directed.get(`${v},${u}`) ?? 0;
    if (n > 1) flipped++;
    if (back === 0) boundary++;
    if (back > 1) nonManifold++;
  }
  return { boundary, flipped, nonManifold };
}
function degenerate(pos: [number, number, number][], tris: Tri[]) {
  let n = 0;
  for (const [a, b, c] of tris) {
    const p = pos[a], q = pos[b], r = pos[c];
    const u = [q[0]-p[0], q[1]-p[1], q[2]-p[2]], v = [r[0]-p[0], r[1]-p[1], r[2]-p[2]];
    const x = u[1]*v[2]-u[2]*v[1], y = u[2]*v[0]-u[0]*v[2], z = u[0]*v[1]-u[1]*v[0];
    if (Math.hypot(x, y, z) < 1e-10) n++;
  }
  return n;
}

test('outer skin: shared vertices, consistent winding, no slivers', () => {
  const h = buildIndexedHull(DEFAULT_TRUCK_SPEC);
  const s = edgeStats(h.triangles);
  console.log('skin', h.positions.length, 'verts', h.triangles.length, 'tris', s, 'degenerate', degenerate(h.positions, h.triangles));
  assert.equal(s.flipped, 0);
  assert.equal(s.nonManifold, 0);
  assert.equal(degenerate(h.positions, h.triangles), 0);
  for (const p of h.positions) for (const c of p) assert.ok(Number.isFinite(c));
});

test('every panel solid is closed and consistently wound', () => {
  const h = buildIndexedHull(DEFAULT_TRUCK_SPEC);
  for (const s of buildAllPanelSolids(h)) {
    const e = edgeStats(s.triangles);
    console.log(s.id, s.triangles.length, e);
    assert.deepEqual(e, { boundary: 0, flipped: 0, nonManifold: 0 }, s.id);
  }
});

test('every lod and shape extreme stays manifold with closed panels', async () => {
  const { HULL_SHAPE_RANGES } = await import('../src/engine/indexedHull');
  const keys = Object.keys(HULL_SHAPE_RANGES) as (keyof typeof HULL_SHAPE_RANGES)[];
  const lo = Object.fromEntries(keys.map((k) => [k, HULL_SHAPE_RANGES[k][0]]));
  const hi = Object.fromEntries(keys.map((k) => [k, HULL_SHAPE_RANGES[k][1]]));
  for (const lod of [1, 2, 3, 4]) for (const shape of [{}, lo, hi]) {
    const h = buildIndexedHull(DEFAULT_TRUCK_SPEC, { lod, shape });
    const s = edgeStats(h.triangles);
    assert.equal(s.flipped + s.nonManifold, 0, `lod ${lod}`);
    assert.equal(degenerate(h.positions, h.triangles), 0, `lod ${lod} degenerate`);
    for (const p of buildAllPanelSolids(h)) assert.equal(edgeStats(p.triangles).boundary, 0, `${p.id} lod ${lod}`);
  }
});

test('front door glass continues through the sloped A-pillar opening', () => {
  const h = buildIndexedHull(DEFAULT_TRUCK_SPEC);
  const halfW = h.spec.widthM * 0.5;
  const slope = (halfW - h.frame.xRoofOut) / (h.frame.roofY - h.frame.beltY);
  const expectedNormal = [1, slope, 0].map((v) => v / Math.hypot(1, slope));
  const slopedSide = h.triangles.filter((tri) => {
    const points = tri.map((v) => h.positions[v]);
    const n = computeUnitFaceNormal(points);
    const c = points.reduce(
      (acc, p) => [acc[0] + p[0] / 3, acc[1] + p[1] / 3, acc[2] + p[2] / 3],
      [0, 0, 0],
    );
    return c[0] > 0 && c[1] > h.frame.beltY && c[2] > h.frame.zRoofFront && c[2] < h.planes.zCowl
      && n !== null && n[0] * expectedNormal[0] + n[1] * expectedNormal[1] > 0.999;
  });
  assert.ok(slopedSide.length > 0, 'fixture must contain sloped A-pillar side triangles');
  for (const tri of slopedSide) {
    const index = h.triangles.indexOf(tri);
    assert.equal(h.faceTags[index], 'glass_door_fl', 'sloped side must be opening, not a solid cab triangle');
  }
});

test('indexed door glass and complete frame follow the door pivot', () => {
  const rig = buildProceduralVehicle(DEFAULT_LOADOUT);
  try {
    const door = rig.partsByName.get('door_fl');
    const frame = door?.getObjectByName('door_window_frame_fl');
    const glass = door?.getObjectByName('door_glass_fl');
    assert.ok(door && frame instanceof THREE.Mesh && glass instanceof THREE.Mesh, 'door must own both its frame and glass');
    assert.ok(frame.geometry.getAttribute('position').count > 0, 'frame geometry must not be empty');
    assert.ok(glass.geometry.getAttribute('position').count > 0, 'glass geometry must not be empty');

    door.updateMatrixWorld(true);
    const closed = frame.matrixWorld.clone();
    door.rotation.y = -1.08;
    door.updateMatrixWorld(true);
    assert.notDeepEqual(frame.matrixWorld.toArray(), closed.toArray(), 'door must actually rotate');
    assert.deepEqual(frame.matrixWorld.toArray(), door.matrixWorld.toArray(), 'frame must inherit the door transform');
    assert.deepEqual(glass.matrixWorld.toArray(), door.matrixWorld.toArray(), 'glass must inherit the door transform');
  } finally {
    rig.dispose();
  }
});
