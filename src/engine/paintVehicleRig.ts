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
import {
  autoDetectWheelIslands,
  pushPaintUndo,
  recountPartTris,
  syncPaintColors,
  type PaintableMeshSession,
} from './paintSegmenter';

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

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.computeBoundingBox();

    const box = geo.boundingBox!;
    box.getCenter(c);
    box.getSize(sz);
    const sx = Math.max(0.08, sz.x), sy = Math.max(0.08, sz.y), szz = Math.max(0.08, sz.z);
    const meshMat = buildPartMaterial(session, geo, tris, part, nodeName);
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
    const jCfg = resolvePartJointCfg(part.role, box, c);

    if (jCfg) {
      geo.translate(-jCfg.piv[0], -jCfg.piv[1], -jCfg.piv[2]);
      mesh.position.set(...jCfg.piv);
      joints.push({
        nodeName, connectedNodeName: 'Chassis', role: part.role, kind: jCfg.kind, axis: jCfg.axis,
        limits: jCfg.limits, stiffness: jCfg.kind === 'fixed' ? 0 : 60, damping: jCfg.kind === 'fixed' ? 0 : 14,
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
