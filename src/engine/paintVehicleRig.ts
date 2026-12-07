import * as THREE from 'three';
import {
  buildCrownWheelMeta,
  type EcctrlPropellerMeta,
  type EcctrlWheelMeta,
  type KhrJointSpec,
  type PaintPartEntry,
  type VehicleSemanticRole,
} from './vehicleSpecs';
import { STATION_GAUGE } from './vehicleBlueprint';
import type { BuiltVehicleRig } from './vehicleBuilder';
import { applyKolmogorovTuneToRig } from './kolmogorovTune';
import {
  buildCompoundCollidersFromObject,
  computeCompositeMass,
  disposeObjectTree,
  measureMeshMassProperties,
  type PartMassItem,
} from './massInertia';
import { MeshBVH } from 'three-mesh-bvh';
import {
  autoDetectWheelIslands,
  pushPaintUndo,
  recountPartTris,
  syncPaintColors,
  type PaintableMeshSession,
} from './paintSegmenter';
import {
  DOOR_JAMB_DEPTH_M,
  buildDoorCutJambGeometries,
  hasInteriorGeometryBehindAperture,
  solveLowerPillarDoorHinge,
  type CutBoundarySegment,
  type SideDoorRole,
} from './doorCutter';

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function ensureWheelPart(session: PaintableMeshSession, tag: 'fl' | 'fr' | 'rl' | 'rr'): number {
  const name = `wheel_${tag}`;
  for (const p of session.parts.values()) {
    if (p.name === name) {
      p.role = 'wheel';
      p.visible = true;
      return p.id;
    }
  }
  const id = session.nextPartId++;
  const colors = { fl: '#14b8a6', fr: '#06b6d4', rl: '#10b981', rr: '#22c55e' };
  session.parts.set(id, { id, name, role: 'wheel', colorHex: colors[tag], visible: true, locked: false, triCount: 0 });
  return id;
}

export function cutWheelCylinderAtPoint(
  session: PaintableMeshSession,
  hitPointLocal: THREE.Vector3,
  radiusM: number
): number {
  pushPaintUndo(session);
  const tag: 'fl' | 'fr' | 'rl' | 'rr' = `${hitPointLocal.z >= 0 ? 'f' : 'r'}${hitPointLocal.x >= 0 ? 'l' : 'r'}`;
  const targetId = ensureWheelPart(session, tag);
  const signX = hitPointLocal.x >= 0 ? 1 : -1;
  const xInner = Math.max(session.boundsSizeM[0] * 0.16, Math.abs(hitPointLocal.x) - Math.max(0.32, radiusM * 1.15));
  const cy = Math.max(radiusM * 0.85, hitPointLocal.y), cz = hitPointLocal.z, r2 = radiusM * radiusM;
  const c = session.triCentroids;
  let changed = 0;

  for (let t = 0; t < session.triCount; t++) {
    const oldPart = session.parts.get(session.triPartIds[t]);
    if (oldPart && (!oldPart.visible || oldPart.locked)) continue;
    const tx = c[t * 3], ty = c[t * 3 + 1], tz = c[t * 3 + 2];
    if (tx * signX < xInner) continue;
    const dy = ty - cy, dz = tz - cz;
    if (dy * dy + dz * dz <= r2) {
      session.triPartIds[t] = targetId;
      changed++;
    }
  }
  recountPartTris(session);
  syncPaintColors(session);
  return changed;
}

export function autoSegmentUncutVehicle(session: PaintableMeshSession): { wheelCount: number } {
  if (session.triCount === 0) return { wheelCount: 0 };
  const islandWheels = autoDetectWheelIslands(session, true);
  if (islandWheels > 0) return { wheelCount: islandWheels };

  pushPaintUndo(session);
  const [W, H, L] = session.boundsSizeM;
  const c = session.triCentroids;
  const quadZ: Record<'fl' | 'fr' | 'rl' | 'rr', number[]> = { fl: [], fr: [], rl: [], rr: [] };
  const quadMaxX: Record<'fl' | 'fr' | 'rl' | 'rr', number> = { fl: 0, fr: 0, rl: 0, rr: 0 };
  const lowYThresh = Math.max(0.08, H * 0.14), outXThresh = W * 0.2;

  for (let t = 0; t < session.triCount; t++) {
    const tx = c[t * 3], ty = c[t * 3 + 1], tz = c[t * 3 + 2];
    if (ty > lowYThresh || Math.abs(tx) < outXThresh) continue;
    const tag: 'fl' | 'fr' | 'rl' | 'rr' = `${tz >= 0 ? 'f' : 'r'}${tx >= 0 ? 'l' : 'r'}`;
    quadZ[tag].push(tz);
    if (Math.abs(tx) > quadMaxX[tag]) quadMaxX[tag] = Math.abs(tx);
  }

  const avg = (arr: number[], fb: number) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : fb);
  const frontZ = (avg(quadZ.fl, L * 0.31) + avg(quadZ.fr, L * 0.31)) * 0.5;
  const rearZ = (avg(quadZ.rl, -L * 0.31) + avg(quadZ.rr, -L * 0.31)) * 0.5;
  const estR = Math.max(0.22, Math.min(H * 0.3, L * 0.088));
  const tireW = Math.max(0.18, Math.min(W * 0.22, estR * 0.85));

  if (!Array.from(session.parts.values()).some((p) => p.role === 'chassis')) {
    const cid = session.parts.keys().next().value ?? session.nextPartId++;
    const existing = session.parts.get(cid);
    if (existing) { existing.role = 'chassis'; existing.name = 'chassis'; existing.colorHex = '#3f3f46'; }
    else session.parts.set(cid, { id: cid, name: 'chassis', role: 'chassis', colorHex: '#3f3f46', visible: true, locked: false, triCount: 0 });
  }

  const corners: { tag: 'fl' | 'fr' | 'rl' | 'rr'; signX: 1 | -1; az: number }[] = [
    { tag: 'fl', signX: 1, az: frontZ },
    { tag: 'fr', signX: -1, az: frontZ },
    { tag: 'rl', signX: 1, az: rearZ },
    { tag: 'rr', signX: -1, az: rearZ },
  ];

  let wheelCount = 0;
  for (const corner of corners) {
    const pid = ensureWheelPart(session, corner.tag);
    const xOuter = quadMaxX[corner.tag] > W * 0.25 ? quadMaxX[corner.tag] : W * 0.48;
    const xInner = Math.max(W * 0.18, xOuter - tireW * 1.15);
    const cutR2 = (estR * 1.04) ** 2;
    let hits = 0;
    for (let t = 0; t < session.triCount; t++) {
      const oldPart = session.parts.get(session.triPartIds[t]);
      if (oldPart && (!oldPart.visible || oldPart.locked)) continue;
      const tx = c[t * 3], ty = c[t * 3 + 1], tz = c[t * 3 + 2];
      if (tx * corner.signX < xInner || ty > estR * 1.96) continue;
      if ((ty - estR) ** 2 + (tz - corner.az) ** 2 <= cutR2) {
        session.triPartIds[t] = pid;
        hits++;
      }
    }
    if (hits > 0) wheelCount++;
  }

  recountPartTris(session);
  syncPaintColors(session);
  return { wheelCount };
}

interface RoleJointCfg {
  piv: [number, number, number];
  kind: 'revolute' | 'prismatic' | 'fixed';
  axis: [number, number, number];
  limits: [number, number];
  massKg: number;
  breakImpulse: number;
}

function resolvePartJointCfg(role: VehicleSemanticRole, box: THREE.Box3, c: THREE.Vector3): RoleJointCfg | null {
  switch (role) {
    case 'door_fl':
    case 'door_rl':
      return { piv: [box.max.x, c.y, box.max.z], kind: 'revolute', axis: [0, 1, 0], limits: [-1.15, 0], massKg: 22, breakImpulse: 2400 };
    case 'door_fr':
    case 'door_rr':
      return { piv: [box.min.x, c.y, box.max.z], kind: 'revolute', axis: [0, 1, 0], limits: [0, 1.15], massKg: 22, breakImpulse: 2400 };
    case 'door_slide_l':
    case 'door_slide_r':
      return { piv: [c.x, c.y, c.z], kind: 'prismatic', axis: [0, 0, -1], limits: [0, 0.85], massKg: 26, breakImpulse: 2600 };
    case 'hood':
      return { piv: [c.x, box.max.y, box.min.z], kind: 'revolute', axis: [1, 0, 0], limits: [-0.95, 0], massKg: 20, breakImpulse: 2400 };
    case 'tailgate':
      return { piv: [c.x, box.min.y, box.max.z], kind: 'revolute', axis: [1, 0, 0], limits: [-1.45, 0], massKg: 24, breakImpulse: 2400 };
    case 'trunk':
      return { piv: [c.x, box.max.y, box.max.z], kind: 'revolute', axis: [1, 0, 0], limits: [0, 0.95], massKg: 18, breakImpulse: 2200 };
    case 'moonroof':
      return { piv: [c.x, c.y, c.z], kind: 'prismatic', axis: [0, 0, -1], limits: [0, 0.45], massKg: 12, breakImpulse: 1800 };
    case 'bumper':
      return { piv: [c.x, c.y, c.z], kind: 'fixed', axis: [0, 1, 0], limits: [0, 0], massKg: 24, breakImpulse: 2100 };
    case 'fender':
      return { piv: [c.x, c.y, c.z], kind: 'fixed', axis: [0, 1, 0], limits: [0, 0], massKg: 14, breakImpulse: 1850 };
    case 'engine':
      return { piv: [c.x, c.y, c.z], kind: 'fixed', axis: [0, 1, 0], limits: [0, 0], massKg: 145, breakImpulse: 2600 };
    case 'radiator':
      return { piv: [c.x, c.y, c.z], kind: 'fixed', axis: [0, 1, 0], limits: [0, 0], massKg: 14, breakImpulse: 1450 };
    default:
      return null;
  }
}

function buildPartMaterial(session: PaintableMeshSession, geo: THREE.BufferGeometry, tris: number[], part: PaintPartEntry, nodeName: string): THREE.Material | THREE.Material[] {
  if (session.sourceMaterials.length === 0) {
    const isGlass = part.role === 'glass' || part.role === 'moonroof';
    return new THREE.MeshStandardMaterial({
      name: `${nodeName}_Mat`, color: new THREE.Color(part.colorHex), roughness: isGlass ? 0.08 : 0.55,
      metalness: part.role === 'mirror' ? 0.95 : 0.15, transparent: isGlass, opacity: isGlass ? 0.32 : 1,
      flatShading: true, side: isGlass ? THREE.DoubleSide : THREE.FrontSide,
    });
  }
  const uniqueMats: THREE.Material[] = [];
  const matRemap = new Map<number, number>();
  const getLocalIdx = (origId: number) => {
    let idx = matRemap.get(origId);
    if (idx === undefined) {
      idx = uniqueMats.length;
      uniqueMats.push((session.sourceMaterials[origId] ?? session.sourceMaterials[0]).clone());
      matRemap.set(origId, idx);
    }
    return idx;
  };
  let runStart = 0, runOrigId = session.triMatIds[tris[0]] ?? 0;
  for (let i = 1; i <= tris.length; i++) {
    const curOrigId = i < tris.length ? (session.triMatIds[tris[i]] ?? 0) : -1;
    if (curOrigId !== runOrigId) {
      geo.addGroup(runStart * 3, (i - runStart) * 3, getLocalIdx(runOrigId));
      runStart = i;
      runOrigId = curOrigId;
    }
  }
  if (uniqueMats.length === 1) {
    geo.clearGroups();
    return uniqueMats[0];
  }
  return uniqueMats;
}

const SIDE_DOOR_ROLES = new Set<VehicleSemanticRole>(['door_fl', 'door_fr', 'door_rl', 'door_rr']);

function isSideDoorRole(role: VehicleSemanticRole): role is SideDoorRole {
  return SIDE_DOOR_ROLES.has(role);
}

/**
 * Extracts exact cut boundary segments `\Gamma` shared between `doorTris` and `chassisTris`
 * (strictly internal cut seams at `0.5 mm` tolerance — never pre-existing open mesh boundaries).
 */
function extractSharedCutBoundarySegments(
  posArr: Float32Array,
  nrmArr: Float32Array,
  doorTris: readonly number[],
  otherTris: readonly number[],
): CutBoundarySegment[] {
  const quant = (v: number) => Math.round(v * 2000);
  const vKey = (x: number, y: number, z: number) => `${quant(x)},${quant(y)},${quant(z)}`;
  const otherEdgeSet = new Set<string>();

  for (const t of otherTris) {
    const b = t * 9;
    const k0 = vKey(posArr[b]!, posArr[b + 1]!, posArr[b + 2]!);
    const k1 = vKey(posArr[b + 3]!, posArr[b + 4]!, posArr[b + 5]!);
    const k2 = vKey(posArr[b + 6]!, posArr[b + 7]!, posArr[b + 8]!);
    for (const [ka, kb] of [[k0, k1], [k1, k2], [k2, k0]] as const) {
      otherEdgeSet.add(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`);
    }
  }

  const out: CutBoundarySegment[] = [];
  for (let di = 0; di < doorTris.length; di++) {
    const t = doorTris[di]!;
    const b = t * 9;
    const n3 = t * 3;
    const fn: [number, number, number] = [nrmArr[n3] ?? 1, nrmArr[n3 + 1] ?? 0, nrmArr[n3 + 2] ?? 0];
    const pts: [number, number, number][] = [
      [posArr[b]!, posArr[b + 1]!, posArr[b + 2]!],
      [posArr[b + 3]!, posArr[b + 4]!, posArr[b + 5]!],
      [posArr[b + 6]!, posArr[b + 7]!, posArr[b + 8]!],
    ];
    const keys = [vKey(...pts[0]!), vKey(...pts[1]!), vKey(...pts[2]!)];
    for (let e = 0; e < 3; e++) {
      const ka = keys[e]!;
      const kb = keys[(e + 1) % 3]!;
      if (ka === kb) continue;
      const eKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (!otherEdgeSet.has(eKey)) continue;
      const pa = pts[e]!;
      const pb = pts[(e + 1) % 3]!;
      out.push({
        ax: pa[0], ay: pa[1], az: pa[2],
        bx: pb[0], by: pb[1], bz: pb[2],
        polyEdgeIdx: e,
        normal: fn,
      });
    }
  }
  return out;
}

function mergeNonIndexedGeometries(a: THREE.BufferGeometry, b: THREE.BufferGeometry): THREE.BufferGeometry {
  const pa = a.attributes.position.array as Float32Array;
  const pb = b.attributes.position.array as Float32Array;
  const na = a.attributes.normal.array as Float32Array;
  const nb = b.attributes.normal.array as Float32Array;
  const pos = new Float32Array(pa.length + pb.length);
  pos.set(pa, 0);
  pos.set(pb, pa.length);
  const nrm = new Float32Array(na.length + nb.length);
  nrm.set(na, 0);
  nrm.set(nb, na.length);
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  const uva = a.attributes.uv?.array as Float32Array | undefined;
  if (uva) {
    const uv = new Float32Array(((pa.length + pb.length) / 3) * 2);
    uv.set(uva, 0);
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  out.computeBoundingBox();
  return out;
}

/** Single-pass compiler turning a `PaintableMeshSession` directly into a drivable `BuiltVehicleRig`. */
export function compilePaintSessionToVehicleRig(session: PaintableMeshSession): BuiltVehicleRig {
  const root = new THREE.Group();
  root.name = session.sourceName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'Imported_Vehicle';
  const chassisGroup = new THREE.Group();
  chassisGroup.name = 'Chassis';
  root.add(chassisGroup);

  const hasOrigMats = session.sourceMaterials.length > 0;
  const posArr = session.geometry.attributes.position.array as Float32Array;
  const nrmArr = hasOrigMats ? session.smoothNormals : (session.geometry.attributes.normal.array as Float32Array);
  const uvArr = session.geometry.attributes.uv ? (session.geometry.attributes.uv.array as Float32Array) : null;

  // Split any single 'wheel' part that spans across left/right or front/rear into distinct corner wheels
  const [totalW, , totalL] = session.boundsSizeM;
  const wheelBounds = new Map<number, THREE.Box3>();
  const pt = new THREE.Vector3();
  for (let t = 0; t < session.triCount; t++) {
    const pid = session.triPartIds[t], part = session.parts.get(pid);
    if (!part || !part.visible || part.role !== 'wheel') continue;
    let b = wheelBounds.get(pid);
    if (!b) { b = new THREE.Box3(); wheelBounds.set(pid, b); }
    b.expandByPoint(pt.set(session.triCentroids[t * 3], session.triCentroids[t * 3 + 1], session.triCentroids[t * 3 + 2]));
  }
  const splitWheelPids = new Set<number>();
  for (const [pid, box] of wheelBounds) {
    const sz = box.getSize(pt);
    if (sz.x > totalW * 0.55 || sz.z > totalL * 0.4) splitWheelPids.add(pid);
  }

  const triGroups = new Map<string, { part: PaintPartEntry; name: string; tris: number[] }>();
  for (let t = 0; t < session.triCount; t++) {
    const pid = session.triPartIds[t], part = session.parts.get(pid);
    if (!part || !part.visible) continue;
    let key = String(pid), name = part.name;
    if (splitWheelPids.has(pid)) {
      const tag = `${session.triCentroids[t * 3 + 2] >= 0 ? 'f' : 'r'}${session.triCentroids[t * 3] >= 0 ? 'l' : 'r'}`;
      key = `${pid}_${tag}`;
      name = `wheel_${tag}`;
    }
    let entry = triGroups.get(key);
    if (!entry) { entry = { part, name, tris: [] }; triGroups.set(key, entry); }
    entry.tris.push(t);
  }

  const usedNames = new Set<string>(['Chassis']);
  const placedIkNames = new Set<string>();
  const partsByName = new Map<string, THREE.Object3D>();
  const joints: KhrJointSpec[] = [];
  const jointNodeSet = new Set<string>();
  const wheels: EcctrlWheelMeta[] = [];
  const thrusters: EcctrlPropellerMeta[] = [];
  const ikDots: { name: string; position: [number, number, number]; color: number }[] = [];
  const massItems: PartMassItem[] = [];
  const chassisBox = new THREE.Box3(), fullBox = new THREE.Box3(), c = new THREE.Vector3(), sz = new THREE.Vector3();
  let maxWheelR = 0;

  // Pre-build a BVH of non-door static chassis triangles for gooseneck fender-swing clearance + interior detection,
  // plus collect all non-wheel body triangles (including sibling doors) so 4-door B-pillar seams retain 64 mm jambs & latches.
  const chassisStaticTris: number[] = [];
  const allNonWheelBodyTris: number[] = [];
  for (const [, entry] of triGroups) {
    if (entry.part.role !== 'wheel') {
      for (const t of entry.tris) allNonWheelBodyTris.push(t);
      if (!isSideDoorRole(entry.part.role)) {
        for (const t of entry.tris) chassisStaticTris.push(t);
      }
    }
  }
  let chassisStaticBvh: MeshBVH | null = null;
  let chassisStaticGeo: THREE.BufferGeometry | null = null;
  if (chassisStaticTris.length > 0) {
    const cPos = new Float32Array(chassisStaticTris.length * 9);
    for (let i = 0; i < chassisStaticTris.length; i++) {
      const s9 = chassisStaticTris[i]! * 9;
      cPos.set(posArr.subarray(s9, s9 + 9), i * 9);
    }
    chassisStaticGeo = new THREE.BufferGeometry();
    chassisStaticGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
    chassisStaticBvh = new MeshBVH(chassisStaticGeo, { indirect: true });
  }
  const hasExplicitInterior = Array.from(triGroups.values()).some(
    (g) => g.part.role === 'seat' || g.part.role === 'steering_wheel',
  );
  const chassisJambGeos: THREE.BufferGeometry[] = [];

  for (const [, entry] of triGroups) {
    const { part, tris } = entry;
    if (tris.length === 0) continue;
    let nodeName = entry.name.replace(/[^a-zA-Z0-9_-]/g, '_') || `part_${part.id}`;
    if (usedNames.has(nodeName)) nodeName = `${nodeName}_${part.id}`;
    while (usedNames.has(nodeName)) nodeName += '_1';
    usedNames.add(nodeName);

    if (hasOrigMats) tris.sort((a, b) => (session.triMatIds[a] ?? 0) - (session.triMatIds[b] ?? 0));

    const cnt = tris.length;
    const pos = new Float32Array(cnt * 9), nrm = new Float32Array(cnt * 9);
    const uv = uvArr ? new Float32Array(cnt * 6) : null;
    for (let i = 0; i < cnt; i++) {
      const t = tris[i], s9 = t * 9, d9 = i * 9;
      pos.set(posArr.subarray(s9, s9 + 9), d9);
      nrm.set(nrmArr.subarray(s9, s9 + 9), d9);
      if (uv && uvArr) uv.set(uvArr.subarray(t * 6, t * 6 + 6), i * 6);
    }

    let geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.computeBoundingBox();

    let meshMat = buildPartMaterial(session, geo, tris, part, nodeName);
    let solvedDoorHinge: ReturnType<typeof solveLowerPillarDoorHinge> | null = null;
    let doorLatchPos: [number, number, number] | null = null;
    if (isSideDoorRole(part.role)) {
      const sideSign: 1 | -1 = part.role === 'door_fr' || part.role === 'door_rr' ? -1 : 1;
      solvedDoorHinge = solveLowerPillarDoorHinge(geo, part.role, chassisStaticBvh, 1.05);
      const ownTriSet = new Set<number>(tris);
      const otherBodyTris = allNonWheelBodyTris.filter((t) => !ownTriSet.has(t));
      const cutSegs = extractSharedCutBoundarySegments(posArr, session.triNormals, tris, otherBodyTris);
      const hasInterior =
        hasExplicitInterior || hasInteriorGeometryBehindAperture(chassisStaticBvh, cutSegs, sideSign);
      const jambs = buildDoorCutJambGeometries(cutSegs, sideSign, DOOR_JAMB_DEPTH_M, !hasInterior);
      if (jambs) {
        const skinVertCount = geo.attributes.position.count;
        const jambVertCount = jambs.doorJambGeometry.attributes.position.count;
        const skinGroups = geo.groups.map((g) => ({ ...g }));
        const combined = mergeNonIndexedGeometries(geo, jambs.doorJambGeometry);
        geo.dispose();
        jambs.doorJambGeometry.dispose();
        if (jambVertCount > 0) {
          const doorJambMat = new THREE.MeshStandardMaterial({
            name: `${nodeName}_Jamb_Mat`,
            color: 0x14161d,
            roughness: 0.78,
            metalness: 0.12,
            flatShading: true,
            side: THREE.FrontSide,
          });
          if (Array.isArray(meshMat)) {
            for (const g of skinGroups) combined.addGroup(g.start, g.count, g.materialIndex);
            const jambMatIdx = meshMat.length;
            meshMat.push(doorJambMat);
            combined.addGroup(skinVertCount, jambVertCount, jambMatIdx);
          } else {
            combined.addGroup(0, skinVertCount, 0);
            combined.addGroup(skinVertCount, jambVertCount, 1);
            meshMat = [meshMat, doorJambMat];
          }
        } else if (Array.isArray(meshMat)) {
          for (const g of skinGroups) combined.addGroup(g.start, g.count, g.materialIndex);
        }
        geo = combined;
        chassisJambGeos.push(jambs.chassisJambGeometry);
        doorLatchPos = jambs.latchSocketPos;
      }
    }

    const box = geo.boundingBox!;
    box.getCenter(c);
    box.getSize(sz);
    const sx = Math.max(0.08, sz.x), sy = Math.max(0.08, sz.y), szz = Math.max(0.08, sz.z);
    const mesh = new THREE.Mesh(geo, meshMat);
    mesh.name = nodeName;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    if (part.role === 'wheel') {
      geo.translate(-c.x, -c.y, -c.z);
      mesh.position.copy(c);
      const wheelR = Math.max(0.16, (sz.y + sz.z) * 0.25);
      const wheelW = Math.max(0.12, sz.x);
      const suspSetting = Math.max(0.24, Math.min(0.42, wheelR));
      const sag = Math.min(suspSetting * STATION_GAUGE.sagRatio, suspSetting * STATION_GAUGE.maxSagRatio);
      const isFront = c.z >= 0;
      if (wheelR > maxWheelR) maxWheelR = wheelR;
      wheels.push(buildCrownWheelMeta({
        name: nodeName, position: [c.x, c.y, c.z], radius: wheelR, width: wheelW,
        sag, steer: isFront, drive: true, brake: true,
        driveTorqueWeight: isFront ? 0.72 : 1.28, tireGripFactor: 1.48,
      }));
      root.add(mesh);
      partsByName.set(nodeName, mesh);
      continue;
    }

    fullBox.union(box);
    const worldCenter: [number, number, number] = [c.x, c.y, c.z];
    const jCfg: RoleJointCfg | null = solvedDoorHinge
      ? {
          piv: solvedDoorHinge.pivot,
          kind: 'revolute',
          axis: solvedDoorHinge.axis,
          limits: solvedDoorHinge.limits,
          massKg: 22,
          breakImpulse: 2400,
        }
      : resolvePartJointCfg(part.role, box, c);

    if (jCfg) {
      geo.translate(-jCfg.piv[0], -jCfg.piv[1], -jCfg.piv[2]);
      mesh.position.set(...jCfg.piv);
      if (doorLatchPos) {
        const suffix = part.role === 'door_fl' ? 'DoorFL' : part.role === 'door_fr' ? 'DoorFR' : part.role === 'door_rl' ? 'DoorRL' : 'DoorRR';
        const latchName = `Socket_Latch_${suffix}`;
        if (!usedNames.has(latchName)) {
          usedNames.add(latchName);
          const latchSock = new THREE.Object3D();
          latchSock.name = latchName;
          latchSock.position.set(
            r3(doorLatchPos[0] - jCfg.piv[0]),
            r3(doorLatchPos[1] - jCfg.piv[1]),
            r3(doorLatchPos[2] - jCfg.piv[2]),
          );
          mesh.add(latchSock);
          ikDots.push({ name: latchName, position: [r3(doorLatchPos[0]), r3(doorLatchPos[1]), r3(doorLatchPos[2])], color: 0xfacc15 });
        }
        const sideSign: 1 | -1 = part.role === 'door_fr' || part.role === 'door_rr' ? -1 : 1;
        const handleTag = part.role === 'door_fl' ? 'FL' : part.role === 'door_fr' ? 'FR' : part.role === 'door_rl' ? 'RL' : 'RR';
        const handleName = `IK_DoorHandle_${handleTag}`;
        if (!placedIkNames.has(handleName)) {
          placedIkNames.add(handleName);
          usedNames.add(handleName);
          const handleOutX = doorLatchPos[0] + sideSign * (DOOR_JAMB_DEPTH_M * 0.5 + 0.025);
          const handleSock = new THREE.Object3D();
          handleSock.name = handleName;
          handleSock.position.set(
            r3(handleOutX - jCfg.piv[0]),
            r3(doorLatchPos[1] - jCfg.piv[1]),
            r3(doorLatchPos[2] - jCfg.piv[2]),
          );
          mesh.add(handleSock);
          ikDots.push({ name: handleName, position: [r3(handleOutX), r3(doorLatchPos[1]), r3(doorLatchPos[2])], color: 0x22d3ee });
        }
      }
      joints.push({
        nodeName, connectedNodeName: 'Chassis', role: part.role, kind: jCfg.kind, axis: jCfg.axis,
        limits: jCfg.limits, stiffness: jCfg.kind === 'fixed' ? 0 : 65, damping: jCfg.kind === 'fixed' ? 0 : 12,
        massKg: jCfg.massKg, breakawayImpulseNs: jCfg.breakImpulse, colliderSize: [r3(sx), r3(sy), r3(szz)],
      });
      jointNodeSet.add(nodeName);
      massItems.push({ massKg: jCfg.massKg, center: worldCenter, name: nodeName, articulated: true });
    } else {
      chassisBox.union(box);
      if (part.role === 'thruster') {
        geo.translate(-c.x, -c.y, -c.z);
        mesh.position.copy(c);
        thrusters.push({
          name: nodeName, position: [c.x, c.y, c.z], rotation: [0, 0, 0],
          maxThrust: 6500, torqueRatio: 0.6, invertThrust: false, invertTorque: c.x < 0,
        });
      }
      massItems.push({ massKg: Math.max(18, sx * sy * szz * 185), center: worldCenter, name: nodeName, articulated: false });
    }

    chassisGroup.add(mesh);
    partsByName.set(nodeName, mesh);

    if (part.role === 'seat') {
      const ikName = worldCenter[0] >= 0 ? 'IK_Hips_Driver' : 'IK_Hips_Passenger';
      if (!placedIkNames.has(ikName)) {
        placedIkNames.add(ikName);
        usedNames.add(ikName);
        const anchor = new THREE.Object3D();
        anchor.name = ikName;
        anchor.position.set(r3(worldCenter[0]), r3(worldCenter[1]), r3(worldCenter[2]));
        chassisGroup.add(anchor);
        ikDots.push({ name: ikName, position: [r3(worldCenter[0]), r3(worldCenter[1]), r3(worldCenter[2])], color: 0xe879f9 });
      }
    } else if (part.role === 'steering_wheel') {
      for (const s of [1, -1] as const) {
        const ikName = s > 0 ? 'IK_Hand_Steer_L' : 'IK_Hand_Steer_R';
        if (placedIkNames.has(ikName)) continue;
        placedIkNames.add(ikName);
        usedNames.add(ikName);
        const px = r3(worldCenter[0] + s * Math.min(0.18, sx * 0.42));
        const anchor = new THREE.Object3D();
        anchor.name = ikName;
        anchor.position.set(px, r3(worldCenter[1]), r3(worldCenter[2]));
        chassisGroup.add(anchor);
        ikDots.push({ name: ikName, position: [px, r3(worldCenter[1]), r3(worldCenter[2])], color: 0x38bdf8 });
      }
    }
  }

  if (chassisStaticGeo) chassisStaticGeo.dispose();

  if (chassisJambGeos.length > 0) {
    let mergedJamb = chassisJambGeos[0]!;
    for (let i = 1; i < chassisJambGeos.length; i++) {
      const next = mergeNonIndexedGeometries(mergedJamb, chassisJambGeos[i]!);
      mergedJamb.dispose();
      chassisJambGeos[i]!.dispose();
      mergedJamb = next;
    }
    const jambMat = new THREE.MeshStandardMaterial({
      name: 'Chassis_DoorJamb_Mat',
      color: 0x14161d,
      roughness: 0.78,
      metalness: 0.12,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    const jambMesh = new THREE.Mesh(mergedJamb, jambMat);
    jambMesh.name = 'chassis_door_jambs';
    jambMesh.castShadow = false;
    jambMesh.receiveShadow = true;
    chassisGroup.add(jambMesh);
    partsByName.set(jambMesh.name, jambMesh);
  }

  // Synthesize default driver seat & steering-wheel IK sockets when an exterior-only .glb has no explicit seat part
  const driverRefBox = chassisBox.isEmpty() ? fullBox : chassisBox;
  if (!driverRefBox.isEmpty() && !placedIkNames.has('IK_Hips_Driver')) {
    const rMinY = driverRefBox.min.y, rMaxY = driverRefBox.max.y;
    const rMinZ = driverRefBox.min.z, rMaxZ = driverRefBox.max.z;
    const rMaxX = driverRefBox.max.x;
    const hipX = r3(Math.max(0.24, rMaxX * 0.42));
    const hipY = r3(rMinY + (rMaxY - rMinY) * 0.38);
    const hipZ = r3(rMinZ + (rMaxZ - rMinZ) * 0.52);
    const addIk = (name: string, px: number, py: number, pz: number, color: number) => {
      if (placedIkNames.has(name) || usedNames.has(name)) return;
      placedIkNames.add(name);
      usedNames.add(name);
      const anchor = new THREE.Object3D();
      anchor.name = name;
      anchor.position.set(px, py, pz);
      chassisGroup.add(anchor);
      ikDots.push({ name, position: [px, py, pz], color });
    };
    addIk('IK_Hips_Driver', hipX, hipY, hipZ, 0xe879f9);
    addIk('IK_Hand_Steer_L', r3(hipX + 0.15), r3(hipY + 0.28), r3(hipZ + 0.36), 0x38bdf8);
    addIk('IK_Hand_Steer_R', r3(hipX - 0.15), r3(hipY + 0.28), r3(hipZ + 0.36), 0x38bdf8);
    addIk('IK_Foot_L', r3(hipX + 0.11), r3(Math.max(rMinY + 0.08, hipY - 0.28)), r3(hipZ + 0.56), 0x34d399);
    addIk('IK_Foot_R', r3(hipX - 0.11), r3(Math.max(rMinY + 0.08, hipY - 0.28)), r3(hipZ + 0.56), 0x34d399);
  }

  // Align wheel tire crown to Y = 0 (ShapeCastWheel origin) and CoM.y = 0
  const crownShiftY =
    wheels.length > 0
      ? wheels.reduce((acc, w) => acc + (w.position[1] + w.radius), 0) / wheels.length
      : 0;
  if (Math.abs(crownShiftY) > 1e-6) {
    for (const child of chassisGroup.children) child.position.y -= crownShiftY;
    for (const w of wheels) {
      w.position = [w.position[0], r3(w.position[1] - crownShiftY), w.position[2]];
      const wObj = partsByName.get(w.name);
      if (wObj) wObj.position.y -= crownShiftY;
    }
    for (const t of thrusters) {
      t.position = [t.position[0], r3(t.position[1] - crownShiftY), t.position[2]];
    }
    for (const ik of ikDots) {
      ik.position = [ik.position[0], r3(ik.position[1] - crownShiftY), ik.position[2]];
    }
    for (const item of massItems) {
      item.center = [item.center[0], item.center[1] - crownShiftY, item.center[2]];
    }
  }

  const refBox = chassisBox.isEmpty() ? fullBox : chassisBox;
  const minY = (maxWheelR > 0 ? Math.max(refBox.min.y, maxWheelR * 0.55) : Math.max(0.12, refBox.min.y)) - crownShiftY;
  const maxY = Math.max(minY + 0.25, refBox.max.y - crownShiftY);
  const bx = Math.max(0.4, (refBox.max.x - refBox.min.x) * (maxWheelR > 0 ? 0.86 : 0.95));
  const by = Math.max(0.25, maxY - minY);
  const bz = Math.max(0.6, (refBox.max.z - refBox.min.z) * 0.94);
  const cx = (refBox.min.x + refBox.max.x) * 0.5, cy = (minY + maxY) * 0.5, cz = (refBox.min.z + refBox.max.z) * 0.5;

  root.updateMatrixWorld(true);
  const integratedMassItems = massItems.map((item) => {
    const node = item.name ? partsByName.get(item.name) : undefined;
    if (!node) return item;
    const measured = measureMeshMassProperties(node, root, 0.02);
    if (!measured) throw new Error(`compilePaintSessionToVehicleRig: part "${item.name}" has no integrable mesh area or volume`);
    return {
      ...item,
      center: measured.center,
      // Closed solids use volume; open paper panels use area × 0.02 m.
      ...(item.articulated ? {} : { massKg: measured.massWeightM3 * 185 }),
    };
  });
  const mass = computeCompositeMass(integratedMassItems.length > 0 ? integratedMassItems : [{ massKg: 1350, center: [cx, cy, cz] }]);
  const chassisColliders = buildCompoundCollidersFromObject(chassisGroup, maxWheelR, (obj) => {
    if (obj === chassisGroup) return false;
    if (jointNodeSet.has(obj.name)) return true;
    // Skip zero-clearance ground liners / floor-touching submeshes inside wheel envelopes
    return false;
  })
    .map((col) => {
      if (maxWheelR <= 0) return col;
      const minClearBottomY = -maxWheelR * 1.45; // >= 0.55 * wheelR ground clearance above contact (-2 * wheelR)
      const curBot = col.center[1] - col.size[1] * 0.5;
      const curTop = col.center[1] + col.size[1] * 0.5;
      if (curBot >= minClearBottomY) return col;
      if (curTop <= minClearBottomY + 0.04) return null;
      const nextH = Math.max(0.04, curTop - minClearBottomY);
      return {
        ...col,
        size: [col.size[0], r3(nextH), col.size[2]] as [number, number, number],
        center: [col.center[0], r3(minClearBottomY + nextH * 0.5), col.center[2]] as [number, number, number],
      };
    })
    .filter((col): col is NonNullable<typeof col> => col !== null);
  if (chassisColliders.length === 0) {
    chassisColliders.push({
      name: 'Chassis_Col_Fallback',
      size: [r3(bx), r3(by), r3(bz)],
      center: [r3(cx), r3(cy), r3(cz)],
    });
  }
  const baseEngineHp = Math.max(220, Math.round(mass.totalMassKg * 0.24));
  const tuned = applyKolmogorovTuneToRig(session.tune, baseEngineHp, wheels);

  return {
    root,
    chassisGroup,
    partsByName,
    joints,
    wheels,
    thrusters,
    mass,
    engineHp: tuned.engineHp,
    chassisBoxSize: [r3(bx), r3(by), r3(bz)],
    chassisBoxCenter: [r3(cx), r3(cy), r3(cz)],
    chassisColliders,
    ikDots,
    carConfig: tuned.carConfig,
    dispose: () => disposeObjectTree(root),
  };
}
