import * as THREE from 'three';
import { buildCrownWheelMeta, type EcctrlWheelMeta, type KhrJointSpec, type VehicleSemanticRole } from './vehicleSpecs';
import { STATION_GAUGE } from './vehicleBlueprint';
import type { BuiltVehicleRig } from './vehicleBuilder';
import {
  buildCompoundCollidersFromObject,
  computeCompositeMass,
  disposeObjectTree,
  measureMeshMassProperties,
  type PartMassItem,
} from './massInertia';
import { buildWheelPuckGroup, DEFAULT_WHEEL_PUCK } from './wheelMaker';
import { extrudeCoplanarPolygon3D, triangulateCoplanarShapeToFaces3D, type Vec3 as CadVec3 } from './shapeCad';
import {
  buildQuadShellGeometry,
  buildSharedShellOffsetMap,
  translateFaces,
  type ShellFace,
  type Vec3 as LoftVec3,
} from './cadLoft';

/**
 * Builds a flat-shaded, watertight, closed 2-manifold solid shell mesh
 * via `THREE.Shape` + `THREE.ExtrudeGeometry` on the polygon's exact 3D tangent plane.
 * Supports convex and concave polygons across `0.01..0.20 m` (`1..20 cm`).
 */
export function buildExtrudedSealedPolygon(
  pts: readonly THREE.Vector3[],
  thicknessM: number,
  flipWinding = false,
  hintOutward?: THREE.Vector3
): THREE.BufferGeometry {
  const cleanPts: THREE.Vector3[] = [];
  for (const p of pts) {
    if (cleanPts.length === 0 || cleanPts[cleanPts.length - 1].distanceToSquared(p) > 1e-10) {
      cleanPts.push(p);
    }
  }
  while (cleanPts.length > 2 && cleanPts[cleanPts.length - 1].distanceToSquared(cleanPts[0]) <= 1e-10) {
    cleanPts.pop();
  }
  const n = cleanPts.length;
  if (n < 3) return new THREE.BufferGeometry();

  const centroid = new THREE.Vector3();
  for (const p of cleanPts) centroid.add(p);
  centroid.divideScalar(n);

  const interiorRef = new THREE.Vector3(
    0,
    Math.min(0.35, centroid.y * 0.5),
    THREE.MathUtils.clamp(centroid.z * 0.5, -0.8, 0.8)
  );
  const outRef =
    hintOutward && hintOutward.lengthSq() > 1e-6
      ? hintOutward.clone().normalize()
      : centroid.clone().sub(interiorRef).normalize();
  if (flipWinding) outRef.negate();

  const wallT = THREE.MathUtils.clamp(thicknessM, 0.01, 0.2);
  const loop3D: CadVec3[] = cleanPts.map((p) => [p.x, p.y, p.z]);
  return extrudeCoplanarPolygon3D(loop3D, [], wallT, {
    hintOutward: [outRef.x, outRef.y, outRef.z],
    offsetMode: 'inward',
  });
}


export interface TraceVertex { id: number; pos: [number, number, number]; normal: [number, number, number]; centerline: boolean; }
export interface TracePanel {
  id: string; name: string; role: VehicleSemanticRole; colorHex: string;
  vertexIds: number[]; thicknessM: number; mirrorX: boolean; bridgeCenter: boolean; hingeEdgeIndex: number | null;
}
export interface OpenRingEdge { v0: number; v1: number; fromPanel: string; }
export interface TraceShellState {
  vertices: TraceVertex[]; panels: TracePanel[]; draftVertexIds: number[];
  openEdges: OpenRingEdge[]; activeOpenEdgeIdx: number; nextVertexId: number;
}

export const RING_SEQUENCE: {
  role: VehicleSemanticRole; name: string; label: string; colorHex: string; mirrorX: boolean; bridgeCenter: boolean; hinged: boolean;
}[] = [
  { role: 'door_fl', name: 'door_fl', label: '1. Door FL (+Mirror FR)', colorHex: '#d1322c', mirrorX: true, bridgeCenter: false, hinged: true },
  { role: 'static_part', name: 'cab_roof', label: '2. Cabin Cap (Bridge L↔R)', colorHex: '#f4be37', mirrorX: false, bridgeCenter: true, hinged: false },
  { role: 'glass', name: 'windshield_glass', label: '3. Windshield (Bridge L↔R)', colorHex: '#7dd3fc', mirrorX: false, bridgeCenter: true, hinged: false },
  { role: 'hood', name: 'hood', label: '4. Hood (Bridge L↔R)', colorHex: '#3b6bc4', mirrorX: false, bridgeCenter: true, hinged: true },
  { role: 'static_part', name: 'fender_fl', label: '5. Front Fender (+Mirror)', colorHex: '#3dc4c9', mirrorX: true, bridgeCenter: false, hinged: false },
  { role: 'bumper', name: 'bumper_front', label: '6. Front Bumper (Bridge L↔R)', colorHex: '#e25aa8', mirrorX: false, bridgeCenter: true, hinged: false },
  { role: 'static_part', name: 'rocker_l', label: '7. Rocker Sill (+Mirror)', colorHex: '#9b55c7', mirrorX: true, bridgeCenter: false, hinged: false },
  { role: 'static_part', name: 'quarter_rl', label: '8. Rear Quarter (+Mirror)', colorHex: '#2d8a4e', mirrorX: true, bridgeCenter: false, hinged: false },
  { role: 'tailgate', name: 'tailgate', label: '9. Tailgate / Trunk (Bridge)', colorHex: '#c93b98', mirrorX: false, bridgeCenter: true, hinged: true },
];

export function createEmptyTraceState(): TraceShellState {
  return { vertices: [], panels: [], draftVertexIds: [], openEdges: [], activeOpenEdgeIdx: 0, nextVertexId: 1 };
}

export function computeOpenRingEdges(panels: readonly TracePanel[]): OpenRingEdge[] {
  const edgeCounts = new Map<string, { v0: number; v1: number; fromPanel: string; count: number }>();
  for (const p of panels) {
    const ids = p.vertexIds, limit = p.bridgeCenter ? ids.length - 1 : ids.length;
    for (let i = 0; i < limit; i++) {
      const a = ids[i], b = ids[(i + 1) % ids.length];
      if (a === b) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`, prev = edgeCounts.get(key);
      if (prev) prev.count++;
      else edgeCounts.set(key, { v0: b, v1: a, fromPanel: p.name, count: 1 });
    }
  }
  return Array.from(edgeCounts.values()).filter((e) => e.count === 1);
}

export function findOrAddTraceVertex(
  state: TraceShellState, point: [number, number, number], normal: [number, number, number],
  snapRadiusM = 0.12, centerSnapM = 0.07
): { state: TraceShellState; vertexId: number } {
  let bestId = -1, bestD2 = snapRadiusM * snapRadiusM;
  for (const v of state.vertices) {
    const d2 = (v.pos[0] - point[0]) ** 2 + (v.pos[1] - point[1]) ** 2 + (v.pos[2] - point[2]) ** 2;
    if (d2 <= bestD2) { bestD2 = d2; bestId = v.id; }
  }
  if (bestId > 0) return { state, vertexId: bestId };
  const isCenter = Math.abs(point[0]) <= centerSnapM;
  const rawN: [number, number, number] = isCenter ? [0, normal[1], normal[2]] : normal;
  const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
  const newVert: TraceVertex = {
    id: state.nextVertexId, pos: [isCenter ? 0 : point[0], point[1], point[2]],
    normal: [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen], centerline: isCenter,
  };
  return { state: { ...state, vertices: [...state.vertices, newVert], nextVertexId: state.nextVertexId + 1 }, vertexId: newVert.id };
}

export function sealDraftPanel(
  state: TraceShellState,
  spec: { name: string; role: VehicleSemanticRole; colorHex: string; thicknessM: number; mirrorX: boolean; bridgeCenter: boolean; hinged: boolean }
): TraceShellState {
  const uniqueIds = Array.from(new Set(state.draftVertexIds));
  if (uniqueIds.length < (spec.bridgeCenter ? 2 : 3)) return state;
  const panel: TracePanel = {
    id: `${spec.name}_${state.panels.length + 1}`, name: spec.name, role: spec.role,
    colorHex: spec.colorHex, vertexIds: uniqueIds, thicknessM: spec.thicknessM,
    mirrorX: spec.mirrorX, bridgeCenter: spec.bridgeCenter, hingeEdgeIndex: spec.hinged ? 0 : null,
  };
  const panels = [...state.panels, panel], vertMap = new Map(state.vertices.map((v) => [v.id, v]));
  const openEdges = computeOpenRingEdges(panels).sort((ea, eb) => {
    const aR = ea.fromPanel === panel.name ? 1 : 0, bR = eb.fromPanel === panel.name ? 1 : 0;
    if (aR !== bR) return bR - aR;
    const ay = ((vertMap.get(ea.v0)?.pos[1] ?? 0) + (vertMap.get(ea.v1)?.pos[1] ?? 0)) * 0.5;
    const by = ((vertMap.get(eb.v0)?.pos[1] ?? 0) + (vertMap.get(eb.v1)?.pos[1] ?? 0)) * 0.5;
    return by - ay;
  });
  const nextEdge = openEdges[0];
  return { ...state, panels, openEdges, activeOpenEdgeIdx: 0, draftVertexIds: nextEdge ? [nextEdge.v0, nextEdge.v1] : [] };
}

export function cycleSharedRingEdge(state: TraceShellState): TraceShellState {
  if (state.openEdges.length === 0) return state;
  const idx = (state.activeOpenEdgeIdx + 1) % state.openEdges.length, e = state.openEdges[idx];
  return { ...state, activeOpenEdgeIdx: idx, draftVertexIds: [e.v0, e.v1] };
}

export function compileTracedShellGroup(state: TraceShellState): {
  root: THREE.Group; joints: KhrJointSpec[]; pivotsByName: Map<string, THREE.Group>;
} {
  const root = new THREE.Group(); root.name = 'Kolmogorov_Traced_PaperShell';
  const chassis = new THREE.Group(); chassis.name = 'Chassis'; root.add(chassis);
  const vertMap = new Map(state.vertices.map((v) => [v.id, v]));
  const joints: KhrJointSpec[] = [], pivotsByName = new Map<string, THREE.Group>();

  interface PendingTracedPanel {
    nodeName: string;
    role: VehicleSemanticRole;
    hingeEdgeIndex: number | null;
    thicknessM: number;
    mat: THREE.Material;
    worldPts: THREE.Vector3[];
    hintOut: THREE.Vector3;
    facesWorld: ShellFace[];
  }

  const pendingPanels: PendingTracedPanel[] = [];
  const allSharedOuterFaces: ShellFace[] = [];

  const buildCoplanarFaces = (pts: THREE.Vector3[], hint: THREE.Vector3): ShellFace[] => {
    const cleanLoop: LoftVec3[] = [];
    for (const p of pts) {
      const prev = cleanLoop[cleanLoop.length - 1];
      if (!prev || (prev[0] - p.x) ** 2 + (prev[1] - p.y) ** 2 + (prev[2] - p.z) ** 2 > 1e-10) {
        cleanLoop.push([p.x, p.y, p.z]);
      }
    }
    while (
      cleanLoop.length > 2 &&
      (cleanLoop[cleanLoop.length - 1]![0] - cleanLoop[0]![0]) ** 2 +
        (cleanLoop[cleanLoop.length - 1]![1] - cleanLoop[0]![1]) ** 2 +
        (cleanLoop[cleanLoop.length - 1]![2] - cleanLoop[0]![2]) ** 2 <=
        1e-10
    ) {
      cleanLoop.pop();
    }
    if (cleanLoop.length < 3) return [];

    const centroid = new THREE.Vector3();
    for (const [x, y, z] of cleanLoop) centroid.add(new THREE.Vector3(x, y, z));
    centroid.divideScalar(cleanLoop.length);
    const interiorRef = new THREE.Vector3(
      0,
      Math.min(0.35, centroid.y * 0.5),
      THREE.MathUtils.clamp(centroid.z * 0.5, -0.8, 0.8),
    );
    const outRef =
      hint.lengthSq() > 1e-6 ? hint.clone().normalize() : centroid.clone().sub(interiorRef).normalize();
    return triangulateCoplanarShapeToFaces3D(cleanLoop, [], [outRef.x, outRef.y, outRef.z]);
  };

  for (const panel of state.panels) {
    const baseVerts = panel.vertexIds.map((id) => vertMap.get(id)).filter((v): v is TraceVertex => Boolean(v));
    if (baseVerts.length < (panel.bridgeCenter ? 2 : 3)) continue;
    const isGlass = panel.role === 'glass' || panel.role === 'moonroof';
    const makePanelMat = (n: string) => new THREE.MeshStandardMaterial({
      name: `${n}_Mat`, color: new THREE.Color(panel.colorHex), roughness: isGlass ? 0.08 : 0.52,
      metalness: 0.14, transparent: isGlass, opacity: isGlass ? 0.34 : 1.0, flatShading: true,
      side: isGlass ? THREE.DoubleSide : THREE.FrontSide,
    });
    const avgNorm = new THREE.Vector3();
    for (const v of baseVerts) avgNorm.add(new THREE.Vector3(v.normal[0], v.normal[1], v.normal[2]));

    if (panel.bridgeCenter) {
      const posSide = baseVerts.map((v) => new THREE.Vector3(Math.abs(v.pos[0]), v.pos[1], v.pos[2]));
      const negSide = [...baseVerts].reverse().filter((v) => Math.abs(v.pos[0]) > 1e-3).map((v) => new THREE.Vector3(-Math.abs(v.pos[0]), v.pos[1], v.pos[2]));
      const loop = [...posSide, ...negSide];
      if (loop.length >= 3) {
        const hintC = new THREE.Vector3(0, avgNorm.y, avgNorm.z);
        const facesWorld = buildCoplanarFaces(loop, hintC);
        if (facesWorld.length > 0) {
          allSharedOuterFaces.push(...facesWorld);
          pendingPanels.push({
            nodeName: panel.name,
            role: panel.role,
            hingeEdgeIndex: panel.hingeEdgeIndex,
            thicknessM: panel.thicknessM,
            mat: makePanelMat(panel.name),
            worldPts: loop,
            hintOut: hintC,
            facesWorld,
          });
        }
      }
      continue;
    }

    const ptsL = baseVerts.map((v) => new THREE.Vector3(v.pos[0], v.pos[1], v.pos[2]));
    const facesL = buildCoplanarFaces(ptsL, avgNorm);
    if (facesL.length > 0) {
      allSharedOuterFaces.push(...facesL);
      pendingPanels.push({
        nodeName: panel.name,
        role: panel.role,
        hingeEdgeIndex: panel.hingeEdgeIndex,
        thicknessM: panel.thicknessM,
        mat: makePanelMat(panel.name),
        worldPts: ptsL,
        hintOut: avgNorm,
        facesWorld: facesL,
      });
    }
    if (panel.mirrorX) {
      const mName = panel.name.includes('_fl') ? panel.name.replace('_fl', '_fr') : panel.name.includes('_rl') ? panel.name.replace('_rl', '_rr') : panel.name.replace('_l', '_r');
      const mRole: VehicleSemanticRole = panel.role === 'door_fl' ? 'door_fr' : panel.role === 'door_rl' ? 'door_rr' : panel.role;
      const ptsR = baseVerts.map((v) => new THREE.Vector3(-v.pos[0], v.pos[1], v.pos[2]));
      const normR = new THREE.Vector3(-avgNorm.x, avgNorm.y, avgNorm.z);
      const facesR = buildCoplanarFaces(ptsR, normR);
      if (facesR.length > 0) {
        allSharedOuterFaces.push(...facesR);
        pendingPanels.push({
          nodeName: mName,
          role: mRole,
          hingeEdgeIndex: panel.hingeEdgeIndex,
          thicknessM: panel.thicknessM,
          mat: makePanelMat(mName),
          worldPts: ptsR,
          hintOut: normR,
          facesWorld: facesR,
        });
      }
    }
  }

  // Compute shared world-space mitered inward offsets across ALL traced panels so seams meet flush with zero gaps
  const sharedOffsets = buildSharedShellOffsetMap(allSharedOuterFaces);

  for (const p of pendingPanels) {
    if (p.hingeEdgeIndex !== null && p.worldPts.length >= 3) {
      const i0 = pickHingeEdgeIndex(p.worldPts, p.role, p.hingeEdgeIndex), i1 = (i0 + 1) % p.worldPts.length;
      const pivotPos = new THREE.Vector3().addVectors(p.worldPts[i0]!, p.worldPts[i1]!).multiplyScalar(0.5);
      const pivTuple: LoftVec3 = [pivotPos.x, pivotPos.y, pivotPos.z];
      const localFaces = translateFaces(p.facesWorld, pivTuple);
      const localGeo = buildQuadShellGeometry(localFaces, THREE.MathUtils.clamp(p.thicknessM, 0.01, 0.2), sharedOffsets, pivTuple);
      attachHingedPanelGeo(chassis, p.nodeName, p.role, i0, i1, p.worldPts, pivotPos, localGeo, p.mat, p.hintOut, joints, pivotsByName);
    } else {
      const worldGeo = buildQuadShellGeometry(p.facesWorld, THREE.MathUtils.clamp(p.thicknessM, 0.01, 0.2), sharedOffsets, [0, 0, 0]);
      const mesh = new THREE.Mesh(worldGeo, p.mat);
      mesh.name = p.nodeName; mesh.castShadow = true; mesh.receiveShadow = true;
      chassis.add(mesh);
    }
  }

  return { root, joints, pivotsByName };
}

function pickHingeEdgeIndex(pts: THREE.Vector3[], role: VehicleSemanticRole, fallback: number): number {
  let bestIdx = fallback % pts.length, bestScore = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const midY = (a.y + b.y) * 0.5, midZ = (a.z + b.z) * 0.5, spanX = Math.abs(b.x - a.x);
    const score =
      role === 'hood' ? -midZ + spanX * 0.25 :
      role === 'tailgate' ? -midY + spanX * 0.25 :
      role === 'trunk' ? midZ + midY * 0.5 : midZ;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  return bestIdx;
}

function attachHingedPanelGeo(
  chassis: THREE.Group, nodeName: string, role: VehicleSemanticRole,
  i0: number, i1: number, worldPts: THREE.Vector3[], pivotPos: THREE.Vector3,
  localGeo: THREE.BufferGeometry, mat: THREE.Material, hintOut: THREE.Vector3,
  joints: KhrJointSpec[], pivotsByName: Map<string, THREE.Group>
): void {
  const axis = new THREE.Vector3().subVectors(worldPts[i1]!, worldPts[i0]!);
  if (axis.lengthSq() < 1e-10) axis.set(0, 1, 0); else axis.normalize();
  const dom = Math.abs(axis.x) >= Math.abs(axis.y) && Math.abs(axis.x) >= Math.abs(axis.z) ? 0 : Math.abs(axis.y) >= Math.abs(axis.z) ? 1 : 2;
  if (axis.getComponent(dom) < 0) axis.negate();

  const centroid = new THREE.Vector3();
  for (const p of worldPts) centroid.add(p);
  centroid.divideScalar(worldPts.length);
  const outDir = hintOut.lengthSq() > 1e-6 ? hintOut.clone().normalize() : centroid.clone().sub(new THREE.Vector3(0, 0.35, 0)).normalize();
  const swing = new THREE.Vector3().crossVectors(axis, centroid.clone().sub(pivotPos)).dot(outDir);
  const maxRad = role === 'hood' || role === 'trunk' ? 0.95 : role === 'tailgate' ? 1.42 : 1.15;

  const pivot = new THREE.Group();
  pivot.name = nodeName; pivot.position.copy(pivotPos);
  const mesh = new THREE.Mesh(localGeo, mat); mesh.castShadow = true; mesh.receiveShadow = true;
  pivot.add(mesh); chassis.add(pivot); pivotsByName.set(nodeName, pivot);
  joints.push({
    nodeName, connectedNodeName: 'Chassis', role, kind: 'revolute',
    axis: [r3(axis.x), r3(axis.y), r3(axis.z)],
    limits: swing >= 0 ? [0, maxRad] : [-maxRad, 0], stiffness: 60, damping: 12, massKg: 24, breakawayImpulseNs: 2600,
  });
}

/**
 * Compiles a traced paper-shell vehicle into a complete drivable `BuiltVehicleRig`
 * with underbody spine, 4 Kolmogorov 12-gon wheel pucks, compound KHR colliders, and shell inertia.
 */
export function compileTracedShellToVehicleRig(
  state: TraceShellState,
  guideBoundsSizeM?: [number, number, number] | null
): BuiltVehicleRig {
  const { root, joints } = compileTracedShellGroup(state);
  const chassisGroup = (root.getObjectByName('Chassis') as THREE.Group | undefined) ?? root;
  const partsByName = new Map<string, THREE.Object3D>();
  const jointByNode = new Map(joints.map((j) => [j.nodeName, j]));
  const massItems: PartMassItem[] = [];

  root.updateMatrixWorld(true);
  const shellBox = new THREE.Box3().setFromObject(chassisGroup);
  const mBox = new THREE.Box3();
  const mc = new THREE.Vector3();
  const ms = new THREE.Vector3();

  for (const child of chassisGroup.children) {
    partsByName.set(child.name, child);
    mBox.setFromObject(child);
    if (mBox.isEmpty()) continue;
    mBox.getCenter(mc);
    mBox.getSize(ms);
    const isJointed = jointByNode.has(child.name);
    const sx = Math.max(0.06, ms.x), sy = Math.max(0.06, ms.y), sz = Math.max(0.06, ms.z);
    const massKg = isJointed ? (jointByNode.get(child.name)?.massKg ?? 24) : Math.max(22, sx * sy * sz * 175);
    massItems.push({ massKg, center: [mc.x, mc.y, mc.z], name: child.name, articulated: isJointed });
  }

  const W = Math.max(1.4, guideBoundsSizeM?.[0] ?? (shellBox.isEmpty() ? 1.78 : shellBox.max.x - shellBox.min.x));
  const H = Math.max(1.1, guideBoundsSizeM?.[1] ?? (shellBox.isEmpty() ? 1.48 : shellBox.max.y));
  const L = Math.max(2.8, guideBoundsSizeM?.[2] ?? (shellBox.isEmpty() ? 4.45 : shellBox.max.z - shellBox.min.z));
  const halfW = W * 0.5;
  const wheelR = THREE.MathUtils.clamp(L * 0.08, 0.28, 0.44);
  const wheelW = THREE.MathUtils.clamp(wheelR * 0.66, 0.18, 0.3);
  const contactY = -2 * wheelR;
  const hubY = -wheelR;
  const floorY = contactY + Math.max(wheelR * 0.76, 0.26);

  // Seat authored minY=0 shell onto contactY = -2 * wheelR so Y = 0 is the ShapeCastWheel crown
  for (const child of chassisGroup.children) {
    child.position.y += contactY;
  }
  for (const item of massItems) {
    item.center = [item.center[0], item.center[1] + contactY, item.center[2]];
  }

  // Add structural underbody spine so traced shells have a solid floorplate
  const spineLen = L * 0.78;
  const spineW = Math.max(0.45, W - wheelW * 2 - 0.24);
  const spineMat = new THREE.MeshStandardMaterial({ name: 'Traced_Floor_Mat', color: 0x262930, roughness: 0.65, metalness: 0.15, flatShading: true });
  const spine = new THREE.Mesh(new THREE.BoxGeometry(spineW, 0.07, spineLen), spineMat);
  spine.name = 'chassis_floorplate';
  spine.position.set(0, floorY, 0);
  spine.castShadow = true;
  spine.receiveShadow = true;
  chassisGroup.add(spine);
  partsByName.set(spine.name, spine);
  massItems.push({ massKg: 480, center: [0, floorY, 0], articulated: false });

  const puckSpec = { ...DEFAULT_WHEEL_PUCK, radius: wheelR, width: wheelW };
  const sag = 0.34 * STATION_GAUGE.sagRatio;
  const axlesZ = [L * 0.31, -L * 0.3];
  const wheels: EcctrlWheelMeta[] = [];

  for (let a = 0; a < 2; a++) {
    const isFront = a === 0;
    const az = axlesZ[a];
    for (const s of [1, -1] as const) {
      const wName = `wheel_${isFront ? 'f' : 'r'}${s > 0 ? 'l' : 'r'}`;
      const wx = s * (halfW - wheelW * 0.44);
      const wg = buildWheelPuckGroup(puckSpec, s, wName, true);
      wg.position.set(wx, hubY, az);
      root.add(wg);
      partsByName.set(wName, wg);
      wheels.push(buildCrownWheelMeta({
        name: wName,
        position: [wx, hubY, az],
        radius: wheelR,
        width: wheelW,
        sag,
        steer: isFront,
        drive: true,
        brake: true,
        driveTorqueWeight: isFront ? 0.72 : 1.28,
        tireGripFactor: 1.48,
      }));
    }
  }

  const chassisColliders = buildCompoundCollidersFromObject(
    chassisGroup,
    wheelR,
    (obj) => obj !== chassisGroup && jointByNode.has(obj.name)
  );
  root.updateMatrixWorld(true);
  const integratedMassItems = massItems.map((item) => {
    if (!item.name) return item; // Analytical floorplate box, assigned 480 kg.
    const node = partsByName.get(item.name);
    const panel = state.panels.find((candidate) => {
      if (candidate.name === item.name) return true;
      if (!candidate.mirrorX) return false;
      const mirrored = candidate.name.includes('_fl')
        ? candidate.name.replace('_fl', '_fr')
        : candidate.name.includes('_rl')
          ? candidate.name.replace('_rl', '_rr')
          : candidate.name.replace('_l', '_r');
      return mirrored === item.name;
    });
    const measured = node ? measureMeshMassProperties(node, root, panel?.thicknessM ?? 0.02) : null;
    if (!measured) throw new Error(`compileTracedShellToVehicleRig: part "${item.name}" has no integrable mesh area or volume`);
    return {
      ...item,
      center: measured.center,
      // Panel volume or surface-area × authored thickness, at 175 kg/m³.
      ...(item.articulated || !panel ? {} : { massKg: measured.massWeightM3 * 175 }),
    };
  });
  const mass = computeCompositeMass(integratedMassItems);
  const topY = H + contactY;

  return {
    root,
    chassisGroup,
    partsByName,
    joints,
    wheels,
    thrusters: [],
    mass,
    engineHp: Math.max(240, Math.round(mass.totalMassKg * 0.25)),
    chassisBoxSize: [r3(W * 0.86), r3(Math.max(0.4, topY - floorY)), r3(L * 0.9)],
    chassisBoxCenter: [0, r3((topY + floorY) * 0.5), 0],
    chassisColliders,
    ikDots: [],
    dispose: () => disposeObjectTree(root),
  };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
