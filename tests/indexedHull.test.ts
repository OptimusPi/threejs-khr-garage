import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndexedHull, buildAllPanelSolids } from '../src/engine/indexedHull';
import { DEFAULT_TRUCK_SPEC } from '../src/engine/truckSpec';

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
