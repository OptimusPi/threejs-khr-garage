import * as THREE from 'three';

export interface DecimatedPartStat { id: number; name: string; rawName: string; triCount: number; }
export interface DecimatedMeshBatch {
  rawTriCount: number;
  triCount: number;
  positions: Float32Array;
  normals: Float32Array;
  smoothNormals: Float32Array;
  uvs: Float32Array;
  triPartIds: Int32Array;
  triMatIds: Int32Array;
  materials: THREE.Material[];
  partStats: DecimatedPartStat[];
}

interface SourceMeshItem {
  id: number;
  name: string;
  rawName: string;
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  nrm?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  uv?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  idx: THREE.BufferAttribute | null;
  triTotal: number;
  me: Float64Array;
  nm: Float64Array;
  flip: boolean;
  defaultMatId: number;
  groups: { startTri: number; endTri: number; matId: number }[];
}

function nextPow2(v: number): number {
  let p = 1024;
  while (p < v && p < 0x40000000) p <<= 1;
  return p;
}

function writeFlatTri(
  positions: Float32Array, normals: Float32Array, outTri: number,
  ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az, e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-10) return false;
  nx /= len; ny /= len; nz /= len;
  const p9 = outTri * 9;
  positions[p9] = ax; positions[p9 + 1] = ay; positions[p9 + 2] = az;
  positions[p9 + 3] = bx; positions[p9 + 4] = by; positions[p9 + 5] = bz;
  positions[p9 + 6] = cx; positions[p9 + 7] = cy; positions[p9 + 8] = cz;
  normals[p9] = nx; normals[p9 + 1] = ny; normals[p9 + 2] = nz;
  normals[p9 + 3] = nx; normals[p9 + 4] = ny; normals[p9 + 5] = nz;
  normals[p9 + 6] = nx; normals[p9 + 7] = ny; normals[p9 + 8] = nz;
  return true;
}

function transformNormal(
  nm: Float64Array,
  nx: number, ny: number, nz: number,
  fx: number, fy: number, fz: number,
  out: Float32Array,
  offset: number
): void {
  const tx = nm[0] * nx + nm[3] * ny + nm[6] * nz;
  const ty = nm[1] * nx + nm[4] * ny + nm[7] * nz;
  const tz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
  const len = Math.hypot(tx, ty, tz);
  if (Number.isFinite(len) && len > 1e-6) {
    out[offset] = tx / len;
    out[offset + 1] = ty / len;
    out[offset + 2] = tz / len;
  } else {
    out[offset] = fx;
    out[offset + 1] = fy;
    out[offset + 2] = fz;
  }
}

function resolveTriMatId(m: SourceMeshItem, triIndex: number): number {
  for (let i = 0; i < m.groups.length; i++) {
    const g = m.groups[i];
    if (triIndex >= g.startTri && triIndex < g.endTri) return g.matId;
  }
  return m.defaultMatId;
}

export function countObjectRawTris(root: THREE.Object3D): number {
  let total = 0;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const pos = obj.geometry.attributes.position;
    if (!pos || pos.count < 3) return;
    total += obj.geometry.index ? Math.floor(obj.geometry.index.count / 3) : Math.floor(pos.count / 3);
  });
  return total;
}

export function extractAndDecimateMeshes(
  clone: THREE.Object3D, bakeMatrix: THREE.Matrix4, maxTris: number, includeUvs = true
): DecimatedMeshBatch {
  const meshes: SourceMeshItem[] = [];
  const fullBox = new THREE.Box3(), tmpBox = new THREE.Box3(), worldMat = new THREE.Matrix4();
  const normalMat = new THREE.Matrix3();
  const materials: THREE.Material[] = [];
  const matIndexByRef = new Map<THREE.Material, number>();
  let rawTriCount = 0, nextId = 1;

  const registerMaterial = (mat: THREE.Material | undefined): number => {
    if (!mat) {
      const fallback = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.55, metalness: 0.15 });
      const idx = materials.length;
      materials.push(fallback);
      return idx;
    }
    const existing = matIndexByRef.get(mat);
    if (existing !== undefined) return existing;
    const cloned = mat.clone();
    const idx = materials.length;
    materials.push(cloned);
    matIndexByRef.set(mat, idx);
    return idx;
  };

  clone.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const g = obj.geometry, pos = g.attributes.position;
    if (!pos || pos.count < 3) return;
    const idx = g.index, triTotal = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triTotal <= 0) return;
    worldMat.copy(bakeMatrix).multiply(obj.matrixWorld);
    normalMat.getNormalMatrix(worldMat);
    if (!g.boundingBox) g.computeBoundingBox();
    if (g.boundingBox && !g.boundingBox.isEmpty()) fullBox.union(tmpBox.copy(g.boundingBox).applyMatrix4(worldMat));

    const matArr = Array.isArray(obj.material) ? obj.material : [obj.material];
    const matIds = matArr.map((mt) => registerMaterial(mt));
    const defaultMatId = matIds[0] ?? registerMaterial(undefined);
    const groups: { startTri: number; endTri: number; matId: number }[] = [];
    if (matIds.length > 1 && g.groups.length > 0) {
      for (const grp of g.groups) {
        const startTri = Math.floor(grp.start / 3);
        const endTri = Math.floor((grp.start + grp.count) / 3);
        const matId = matIds[grp.materialIndex ?? 0] ?? defaultMatId;
        if (endTri > startTri) groups.push({ startTri, endTri, matId });
      }
    }

    const pathSegments: string[] = [];
    for (let cur: THREE.Object3D | null = obj; cur && cur !== clone; cur = cur.parent) {
      if (cur.name && cur.name !== 'Chassis' && cur.name !== 'Scene' && cur.name !== 'RootNode') {
        pathSegments.unshift(cur.name);
      }
    }
    const id = nextId++;
    meshes.push({
      id,
      name: obj.name || `part_${id}`,
      rawName: pathSegments.join('/') || obj.name || obj.parent?.name || '',
      pos,
      nrm: g.attributes.normal,
      uv: g.attributes.uv,
      idx,
      triTotal,
      me: new Float64Array(worldMat.elements),
      nm: new Float64Array(normalMat.elements),
      flip: worldMat.determinant() < 0,
      defaultMatId,
      groups,
    });
    rawTriCount += triTotal;
  });

  if (rawTriCount === 0) {
    return {
      rawTriCount: 0, triCount: 0,
      positions: new Float32Array(0), normals: new Float32Array(0), smoothNormals: new Float32Array(0),
      uvs: new Float32Array(0), triPartIds: new Int32Array(0), triMatIds: new Int32Array(0),
      materials: [], partStats: [],
    };
  }

  if (maxTris <= 0 || rawTriCount <= maxTris) {
    const positions = new Float32Array(rawTriCount * 9);
    const normals = new Float32Array(rawTriCount * 9);
    const smoothNormals = new Float32Array(rawTriCount * 9);
    const uvs = includeUvs ? new Float32Array(rawTriCount * 6) : new Float32Array(0);
    const triPartIds = new Int32Array(rawTriCount);
    const triMatIds = new Int32Array(rawTriCount);
    const partStats: DecimatedPartStat[] = [];
    let outTri = 0;

    for (const m of meshes) {
      const { pos, nrm, uv, idx, triTotal, me, nm, flip } = m;
      let mCount = 0;
      for (let t = 0; t < triTotal; t++) {
        const b = t * 3, i0 = idx ? idx.getX(b) : b;
        const i1 = idx ? idx.getX(b + (flip ? 2 : 1)) : b + (flip ? 2 : 1);
        const i2 = idx ? idx.getX(b + (flip ? 1 : 2)) : b + (flip ? 1 : 2);
        const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0);
        const x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1);
        const x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2);
        if (!writeFlatTri(positions, normals, outTri,
          me[0] * x0 + me[4] * y0 + me[8] * z0 + me[12], me[1] * x0 + me[5] * y0 + me[9] * z0 + me[13], me[2] * x0 + me[6] * y0 + me[10] * z0 + me[14],
          me[0] * x1 + me[4] * y1 + me[8] * z1 + me[12], me[1] * x1 + me[5] * y1 + me[9] * z1 + me[13], me[2] * x1 + me[6] * y1 + me[10] * z1 + me[14],
          me[0] * x2 + me[4] * y2 + me[8] * z2 + me[12], me[1] * x2 + me[5] * y2 + me[9] * z2 + me[13], me[2] * x2 + me[6] * y2 + me[10] * z2 + me[14])) continue;

        const p9 = outTri * 9;
        const fx = normals[p9], fy = normals[p9 + 1], fz = normals[p9 + 2];
        if (nrm) {
          transformNormal(nm, nrm.getX(i0), nrm.getY(i0), nrm.getZ(i0), fx, fy, fz, smoothNormals, p9);
          transformNormal(nm, nrm.getX(i1), nrm.getY(i1), nrm.getZ(i1), fx, fy, fz, smoothNormals, p9 + 3);
          transformNormal(nm, nrm.getX(i2), nrm.getY(i2), nrm.getZ(i2), fx, fy, fz, smoothNormals, p9 + 6);
        } else {
          smoothNormals.set(normals.subarray(p9, p9 + 9), p9);
        }

        if (includeUvs) {
          const u6 = outTri * 6;
          if (uv) {
            uvs[u6] = uv.getX(i0); uvs[u6 + 1] = uv.getY(i0);
            uvs[u6 + 2] = uv.getX(i1); uvs[u6 + 3] = uv.getY(i1);
            uvs[u6 + 4] = uv.getX(i2); uvs[u6 + 5] = uv.getY(i2);
          } else {
            uvs[u6 + 2] = 1; uvs[u6 + 5] = 1;
          }
        }
        triMatIds[outTri] = resolveTriMatId(m, t);
        triPartIds[outTri++] = m.id;
        mCount++;
      }
      if (mCount > 0) partStats.push({ id: m.id, name: m.name, rawName: m.rawName, triCount: mCount });
    }
    return {
      rawTriCount,
      triCount: outTri,
      positions: outTri === rawTriCount ? positions : positions.subarray(0, outTri * 9),
      normals: outTri === rawTriCount ? normals : normals.subarray(0, outTri * 9),
      smoothNormals: outTri === rawTriCount ? smoothNormals : smoothNormals.subarray(0, outTri * 9),
      uvs: !includeUvs || outTri === rawTriCount ? uvs : uvs.subarray(0, outTri * 6),
      triPartIds: outTri === rawTriCount ? triPartIds : triPartIds.subarray(0, outTri),
      triMatIds: outTri === rawTriCount ? triMatIds : triMatIds.subarray(0, outTri),
      materials,
      partStats,
    };
  }

  const sx = Math.max(1e-4, fullBox.max.x - fullBox.min.x), sy = Math.max(1e-4, fullBox.max.y - fullBox.min.y), sz = Math.max(1e-4, fullBox.max.z - fullBox.min.z);
  const maxSpan = Math.max(sx, sy, sz), ox = fullBox.min.x, oy = fullBox.min.y, oz = fullBox.min.z;
  let cellSize = Math.max(maxSpan / 1000, Math.sqrt((4.7 * (sx * sy + sy * sz + sz * sx)) / Math.max(64, maxTris)));

  const maxCells = Math.min(1_500_000, Math.max(4096, maxTris * 3)), tableSize = nextPow2(maxCells * 2), mask = tableSize - 1;
  const slotKeys = new Int32Array(tableSize), slotCell = new Int32Array(tableSize);
  const cellPos = new Float64Array(maxCells * 3), cellCnt = new Int32Array(maxCells);
  const cellNrm = new Float32Array(maxCells * 3);
  const cellUv = includeUvs ? new Float32Array(maxCells * 2) : null;
  const faceCap = nextPow2(maxTris * 2), fMask = faceCap - 1;
  const faceA = new Int32Array(faceCap), faceB = new Int32Array(faceCap), faceC = new Int32Array(faceCap);
  const positions = new Float32Array(maxTris * 9), normals = new Float32Array(maxTris * 9), smoothNormals = new Float32Array(maxTris * 9);
  const uvs = includeUvs ? new Float32Array(maxTris * 6) : new Float32Array(0);
  const triPartIds = new Int32Array(maxTris), triMatIds = new Int32Array(maxTris);

  for (let attempt = 0; attempt < 6; attempt++) {
    const invCell = 1 / cellSize;
    slotKeys.fill(-1);
    let cellCount = 0, overflow = false;
    const cellKey = (wx: number, wy: number, wz: number) =>
      (Math.max(0, Math.min(1023, Math.floor((wx - ox) * invCell))) << 20) |
      (Math.max(0, Math.min(1023, Math.floor((wy - oy) * invCell))) << 10) |
      Math.max(0, Math.min(1023, Math.floor((wz - oz) * invCell)));

    for (const m of meshes) {
      const { pos, nrm, uv, idx, triTotal, me, nm } = m, vTotal = idx ? idx.count : triTotal * 3;
      for (let k = 0; k < vTotal; k++) {
        const vi = idx ? idx.getX(k) : k, x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
        const wx = me[0] * x + me[4] * y + me[8] * z + me[12], wy = me[1] * x + me[5] * y + me[9] * z + me[13], wz = me[2] * x + me[6] * y + me[10] * z + me[14];
        const key = cellKey(wx, wy, wz);
        let s = Math.imul(key ^ (key >>> 15), 0x2c1b3c6d) & mask;
        while (slotKeys[s] !== -1 && slotKeys[s] !== key) s = (s + 1) & mask;
        let cid = slotCell[s];
        if (slotKeys[s] === -1) {
          if (cellCount >= maxCells) { overflow = true; break; }
          cid = cellCount++; slotKeys[s] = key; slotCell[s] = cid;
          cellPos[cid * 3] = 0; cellPos[cid * 3 + 1] = 0; cellPos[cid * 3 + 2] = 0; cellCnt[cid] = 0;
          cellNrm[cid * 3] = 0; cellNrm[cid * 3 + 1] = 0; cellNrm[cid * 3 + 2] = 0;
          if (cellUv) { cellUv[cid * 2] = 0; cellUv[cid * 2 + 1] = 0; }
        }
        cellPos[cid * 3] += wx; cellPos[cid * 3 + 1] += wy; cellPos[cid * 3 + 2] += wz; cellCnt[cid]++;
        if (nrm) {
          const nx = nrm.getX(vi), ny = nrm.getY(vi), nz = nrm.getZ(vi);
          cellNrm[cid * 3] += nm[0] * nx + nm[3] * ny + nm[6] * nz;
          cellNrm[cid * 3 + 1] += nm[1] * nx + nm[4] * ny + nm[7] * nz;
          cellNrm[cid * 3 + 2] += nm[2] * nx + nm[5] * ny + nm[8] * nz;
        }
        if (cellUv && uv) { cellUv[cid * 2] += uv.getX(vi); cellUv[cid * 2 + 1] += uv.getY(vi); }
      }
      if (overflow) break;
    }
    if (overflow) { cellSize *= 1.45; continue; }

    for (let c = 0; c < cellCount; c++) {
      const inv = 1 / Math.max(1, cellCnt[c]);
      cellPos[c * 3] *= inv; cellPos[c * 3 + 1] *= inv; cellPos[c * 3 + 2] *= inv;
      const nLen = Math.hypot(cellNrm[c * 3], cellNrm[c * 3 + 1], cellNrm[c * 3 + 2]);
      if (nLen > 1e-6) {
        cellNrm[c * 3] /= nLen; cellNrm[c * 3 + 1] /= nLen; cellNrm[c * 3 + 2] /= nLen;
      }
      if (cellUv) { cellUv[c * 2] *= inv; cellUv[c * 2 + 1] *= inv; }
    }

    const lookup = (wx: number, wy: number, wz: number): number => {
      const key = cellKey(wx, wy, wz);
      let s = Math.imul(key ^ (key >>> 15), 0x2c1b3c6d) & mask;
      while (slotKeys[s] !== -1 && slotKeys[s] !== key) s = (s + 1) & mask;
      return slotKeys[s] === key ? slotCell[s] : -1;
    };

    faceA.fill(-1);
    const partStats: DecimatedPartStat[] = [];
    let outTri = 0, hitCap = false;
    for (const m of meshes) {
      const { pos, idx, triTotal, me, flip } = m;
      let mCount = 0;
      for (let t = 0; t < triTotal; t++) {
        const b = t * 3, i0 = idx ? idx.getX(b) : b, i1 = idx ? idx.getX(b + (flip ? 2 : 1)) : b + (flip ? 2 : 1), i2 = idx ? idx.getX(b + (flip ? 1 : 2)) : b + (flip ? 1 : 2);
        const x0 = pos.getX(i0), y0 = pos.getY(i0), z0 = pos.getZ(i0), x1 = pos.getX(i1), y1 = pos.getY(i1), z1 = pos.getZ(i1), x2 = pos.getX(i2), y2 = pos.getY(i2), z2 = pos.getZ(i2);
        const c0 = lookup(me[0] * x0 + me[4] * y0 + me[8] * z0 + me[12], me[1] * x0 + me[5] * y0 + me[9] * z0 + me[13], me[2] * x0 + me[6] * y0 + me[10] * z0 + me[14]);
        const c1 = lookup(me[0] * x1 + me[4] * y1 + me[8] * z1 + me[12], me[1] * x1 + me[5] * y1 + me[9] * z1 + me[13], me[2] * x1 + me[6] * y1 + me[10] * z1 + me[14]);
        const c2 = lookup(me[0] * x2 + me[4] * y2 + me[8] * z2 + me[12], me[1] * x2 + me[5] * y2 + me[9] * z2 + me[13], me[2] * x2 + me[6] * y2 + me[10] * z2 + me[14]);
        if (c0 < 0 || c1 < 0 || c2 < 0 || c0 === c1 || c1 === c2 || c2 === c0) continue;
        let u0 = c0, u1 = c1, u2 = c2;
        if (u0 > u1) { const tmp = u0; u0 = u1; u1 = tmp; }
        if (u1 > u2) { const tmp = u1; u1 = u2; u2 = tmp; }
        if (u0 > u1) { const tmp = u0; u0 = u1; u1 = tmp; }
        let fs = (Math.imul(u0, 73856093) ^ Math.imul(u1, 19349663) ^ Math.imul(u2, 83492791)) & fMask;
        while (faceA[fs] !== -1 && (faceA[fs] !== u0 || faceB[fs] !== u1 || faceC[fs] !== u2)) fs = (fs + 1) & fMask;
        if (faceA[fs] !== -1) continue;
        if (outTri >= maxTris) { if (attempt < 5) { hitCap = true; break; } continue; }
        if (!writeFlatTri(positions, normals, outTri, cellPos[c0 * 3], cellPos[c0 * 3 + 1], cellPos[c0 * 3 + 2], cellPos[c1 * 3], cellPos[c1 * 3 + 1], cellPos[c1 * 3 + 2], cellPos[c2 * 3], cellPos[c2 * 3 + 1], cellPos[c2 * 3 + 2])) continue;
        faceA[fs] = u0; faceB[fs] = u1; faceC[fs] = u2;
        const p9 = outTri * 9;
        const fx = normals[p9], fy = normals[p9 + 1], fz = normals[p9 + 2];
        const copyCellN = (cid: number, off: number) => {
          const cx = cellNrm[cid * 3], cy = cellNrm[cid * 3 + 1], cz = cellNrm[cid * 3 + 2];
          const dot = cx * fx + cy * fy + cz * fz;
          if (dot > 0.68 && cx * cx + cy * cy + cz * cz > 0.25) {
            smoothNormals[off] = cx; smoothNormals[off + 1] = cy; smoothNormals[off + 2] = cz;
          } else {
            smoothNormals[off] = fx; smoothNormals[off + 1] = fy; smoothNormals[off + 2] = fz;
          }
        };
        copyCellN(c0, p9); copyCellN(c1, p9 + 3); copyCellN(c2, p9 + 6);
        if (cellUv) {
          const u6 = outTri * 6;
          uvs[u6] = cellUv[c0 * 2]; uvs[u6 + 1] = cellUv[c0 * 2 + 1];
          uvs[u6 + 2] = cellUv[c1 * 2]; uvs[u6 + 3] = cellUv[c1 * 2 + 1];
          uvs[u6 + 4] = cellUv[c2 * 2]; uvs[u6 + 5] = cellUv[c2 * 2 + 1];
        }
        triMatIds[outTri] = resolveTriMatId(m, t);
        triPartIds[outTri++] = m.id; mCount++;
      }
      if (hitCap) break;
      if (mCount > 0) partStats.push({ id: m.id, name: m.name, rawName: m.rawName, triCount: mCount });
    }
    if (hitCap) { cellSize *= 1.32; continue; }
    return {
      rawTriCount,
      triCount: outTri,
      positions: positions.subarray(0, outTri * 9),
      normals: normals.subarray(0, outTri * 9),
      smoothNormals: smoothNormals.subarray(0, outTri * 9),
      uvs: includeUvs ? uvs.subarray(0, outTri * 6) : uvs,
      triPartIds: triPartIds.subarray(0, outTri),
      triMatIds: triMatIds.subarray(0, outTri),
      materials,
      partStats,
    };
  }
  return {
    rawTriCount, triCount: 0,
    positions: new Float32Array(0), normals: new Float32Array(0), smoothNormals: new Float32Array(0),
    uvs: new Float32Array(0), triPartIds: new Int32Array(0), triMatIds: new Int32Array(0),
    materials: [], partStats: [],
  };
}
