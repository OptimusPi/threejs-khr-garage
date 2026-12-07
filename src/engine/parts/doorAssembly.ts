import * as THREE from 'three';
import { boxPart, filletedPlate, finalizeGeometry, loftSections, type Vec3 } from '../cad';
import { computeHullPanelBounds, type HullPanelId, type IndexedHull } from '../indexedHull';
import { DOOR_SHUT_LINE_M } from '../truckSpec';
import { r3, type VehicleBuildContext } from './buildContext';

/**
 * Builds a strictly vertical 0°-roll-down glass prism inset inside the door's actual window
 * opening in (Y, Z) and centered in the narrowest upper frame channel X so zero glass bar
 * ever pokes past the sloped/tumbled-home window frame on either side of the vehicle.
 */
function buildVerticalDoorGlassGeometry(
  hull: IndexedHull,
  glassId: HullPanelId,
  xCenter: number,
  thicknessM: number,
  pivot: readonly [number, number, number],
  sideSign: 1 | -1,
): THREE.BufferGeometry | null {
  const tris: [number, number, number][] = [];
  for (let i = 0; i < hull.triangles.length; i++) {
    if (hull.faceTags[i] === glassId) tris.push(hull.triangles[i]!);
  }
  if (tris.length === 0) return null;

  // Expand glass 3 mm into the hollow window-frame channel on bottom/sides (and flush at top)
  // so closed windows seal tightly inside the door frame with zero daylight cracks around the perimeter.
  let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [a, b, c] of tris) {
    for (const vi of [a, b, c]) {
      const p = hull.positions[vi]!;
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const spanY = Math.max(0.05, maxY - minY);
  const spanZ = Math.max(0.05, maxZ - minZ);
  const channelOverlapM = 0.003;
  const scaleY = (spanY + 2 * channelOverlapM) / spanY;
  const scaleZ = (spanZ + 2 * channelOverlapM) / spanZ;

  const halfT = thicknessM * 0.5;
  const xOuter = xCenter + sideSign * halfT;
  const xInner = xCenter - sideSign * halfT;

  const directed = new Set<string>();
  for (const [a, b, c] of tris) {
    directed.add(`${a},${b}`);
    directed.add(`${b},${c}`);
    directed.add(`${c},${a}`);
  }

  const projectYZ = (p: readonly [number, number, number]): [number, number] => [
    cy + (p[1] - cy) * scaleY,
    cz + (p[2] - cz) * scaleZ,
  ];

  const pos: number[] = [];
  const pushTri = (p0: Vec3, p1: Vec3, p2: Vec3) => {
    pos.push(
      p0[0] - pivot[0], p0[1] - pivot[1], p0[2] - pivot[2],
      p1[0] - pivot[0], p1[1] - pivot[1], p1[2] - pivot[2],
      p2[0] - pivot[0], p2[1] - pivot[1], p2[2] - pivot[2],
    );
  };

  for (const [a, b, c] of tris) {
    const [ya, za] = projectYZ(hull.positions[a]!);
    const [yb, zb] = projectYZ(hull.positions[b]!);
    const [yc, zc] = projectYZ(hull.positions[c]!);

    const oa: Vec3 = [xOuter, ya, za];
    const ob: Vec3 = [xOuter, yb, zb];
    const oc: Vec3 = [xOuter, yc, zc];
    const ia: Vec3 = [xInner, ya, za];
    const ib: Vec3 = [xInner, yb, zb];
    const ic: Vec3 = [xInner, yc, zc];

    pushTri(oa, ob, oc);
    pushTri(ia, ic, ib);

    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      if (directed.has(`${v},${u}`)) continue;
      const [yu, zu] = projectYZ(hull.positions[u]!);
      const [yv, zv] = projectYZ(hull.positions[v]!);
      const ou: Vec3 = [xOuter, yu, zu];
      const ov: Vec3 = [xOuter, yv, zv];
      const iu: Vec3 = [xInner, yu, zu];
      const iv: Vec3 = [xInner, yv, zv];
      pushTri(ov, ou, iu);
      pushTri(ov, iu, iv);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return finalizeGeometry(geo, { flatShading: true });
}

/**
 * Builds front revolute doors (with surface-mounted outboard mirrors), rear revolute doors,
 * minivan 2-stage sliding doors, and 0°-vertical roll-down window assemblies.
 */
export function buildDoorAssemblies(ctx: VehicleBuildContext): void {
  const {
    loadout, grid, hull, surface, mats, flatShading, chassisGroup, joints,
    wallT, glassT, glassChannelInset, isMinivan, hasRearRevoluteDoors,
    registerPart, buildHullPanelMesh, makeSocket,
  } = ctx;
  const { ySill, beltY, roofY, xOut } = grid;
  const planes = hull.planes;

  const attachRollDownWindow = (
    doorGroup: THREE.Group,
    side: string,
    glassMesh: THREE.Mesh,
    center: [number, number, number],
    massKg = 3,
  ): void => {
    const name = `window_${side}`;
    const windowGroup = new THREE.Group();
    windowGroup.name = name;
    windowGroup.add(glassMesh);
    doorGroup.add(windowGroup);
    registerPart(name, windowGroup, massKg, center, true);
    glassMesh.geometry.computeBoundingBox();
    let travel = 0.08;
    if (glassMesh.geometry.boundingBox) {
      const panelBottom = ySill - doorGroup.position.y + 0.008;
      const box = glassMesh.geometry.boundingBox;
      const glassSpanY = Math.max(0.08, box.max.y - box.min.y);
      const roomBelow = Math.max(0.08, box.min.y - panelBottom);
      travel = r3(Math.max(0.08, Math.min(glassSpanY - 0.012, roomBelow)));
    }
    joints.push({
      nodeName: name,
      connectedNodeName: doorGroup.name,
      role: 'glass',
      kind: 'prismatic',
      axis: [0, 1, 0],
      limits: [-travel, 0],
      stiffness: 42,
      damping: 12,
      massKg,
      breakawayImpulseNs: 900,
    });
  };

  const makeDoorVerticalGlass = (
    meshName: string,
    glassId: HullPanelId,
    doorId: HullPanelId,
    s: 1 | -1,
    pivot: Vec3,
  ): THREE.Mesh | null => {
    const gBounds = computeHullPanelBounds(hull, glassId);
    const dBounds = computeHullPanelBounds(hull, doorId);
    if (!gBounds || !dBounds) return null;
    // Place the vertical roll-down glass strictly inboard of the narrowest (top) glass X edge
    // so neither upper nor lower edges can poke outside the tumbled-home window frame.
    const margin = glassT * 0.55;
    const insetFromTopSkin = glassChannelInset + glassT * 0.5 + 0.002;
    const rawX = s > 0 ? gBounds.minX - insetFromTopSkin : gBounds.maxX + insetFromTopSkin;
    const clampedX = THREE.MathUtils.clamp(rawX, dBounds.minX + margin, dBounds.maxX - margin);
    const geo = buildVerticalDoorGlassGeometry(hull, glassId, clampedX, glassT, pivot, s);
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mats.glass);
    mesh.name = meshName;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  };

  const doorFrontMat = mats.panel('door_front');
  const rubY = ySill + (beltY - ySill) * 0.30;

  // Front Doors (`door_fl`, `door_fr`)
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'fl' : 'fr';
    const doorId = s > 0 ? 'door_fl' : 'door_fr';
    const glassId = s > 0 ? 'glass_door_fl' : 'glass_door_fr';
    const piv: Vec3 = [s * xOut, ySill, planes.zCowl];
    const doorGroup = new THREE.Group();
    doorGroup.name = `door_${side}`;
    doorGroup.position.set(piv[0], piv[1], piv[2]);

    const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorFrontMat, piv);
    if (panelMesh) doorGroup.add(panelMesh);

    const doorSpanZ = Math.max(0.35, planes.zCowl - planes.zDoorRear);
    const doorMidZ = (planes.zCowl + planes.zDoorRear) * 0.5;
    doorGroup.add(
      boxPart(
        `door_rub_${side}`,
        [0.014, 0.038, Math.max(0.24, doorSpanZ - 0.06)],
        [s * (surface.wallXAt(doorMidZ, rubY) + 0.005) - piv[0], rubY - piv[1], doorMidZ - piv[2]],
        mats.trim,
        flatShading,
      ),
    );

    const handleZ = planes.zDoorRear + 0.10;
    const handleY = beltY - 0.045;
    const handleX = s * (surface.wallXAt(handleZ, handleY) + 0.012);
    const handle = boxPart(
      `door_handle_${side}`,
      [0.022, 0.044, 0.12],
      [handleX - piv[0], handleY - piv[1], handleZ - piv[2]],
      mats.trim,
      flatShading,
    );
    handle.add(makeSocket(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
    doorGroup.add(handle);

    // Side Mirror: mounted cleanly on the outer door skin below beltline, aft of the A-pillar sweep,
    // with stalk starting flush at the skin and extending strictly outboard (zero A-pillar stab!).
    const mw = loadout.mirrorStyle === 'tow' ? 0.22 : loadout.mirrorStyle === 'aero' ? 0.14 : 0.17;
    const mh = loadout.mirrorStyle === 'tow' ? 0.18 : 0.11;
    const mirrorDepth = 0.085;
    const zMirror = Math.max(planes.zDoorRear + 0.16, planes.zCowl - 0.15);
    const yMirrorBase = beltY - 0.028;
    const [skinX] = surface.outerSkinPoint(zMirror, yMirrorBase, s);
    const stalkLen = 0.055;

    const mg = new THREE.Group();
    mg.name = `mirror_${side}`;
    mg.position.set(skinX - piv[0], yMirrorBase - piv[1], zMirror - piv[2]);

    const stalk = filletedPlate(
      `mirror_stalk_${side}`,
      [stalkLen, mh * 0.28, mirrorDepth * 0.52],
      [s * (stalkLen * 0.5 - 0.004), mh * 0.26, -mirrorDepth * 0.35],
      mats.trim,
      0.2,
      flatShading,
    );
    const housingCenterX = s * (stalkLen + mw * 0.46);
    const housing = loftSections(
      `mirror_housing_${side}`,
      { z: -mirrorDepth, yBot: 0.008, yTop: mh - 0.006, halfWBot: mw * 0.44, halfWTop: mw * 0.48 },
      { z: 0, yBot: mh * 0.18, yTop: mh * 0.84, halfWBot: mw * 0.36, halfWTop: mw * 0.32 },
      doorFrontMat,
      flatShading,
    );
    housing.position.x = housingCenterX;
    mg.add(
      stalk,
      housing,
      filletedPlate(
        `mirror_plane_${side}`,
        [mw * 0.82, mh * 0.76, 0.008],
        [housingCenterX, mh * 0.5, -mirrorDepth - 0.003],
        mats.mirror,
        0.22,
        false,
      ),
    );
    doorGroup.add(mg);
    registerPart(`mirror_${side}`, mg, 1.8, [skinX + housingCenterX, yMirrorBase + mh * 0.5, zMirror - mirrorDepth * 0.5], true);

    chassisGroup.add(doorGroup);
    registerPart(`door_${side}`, doorGroup, 22.5, [s * xOut, (ySill + roofY) * 0.5, doorMidZ], true);
    joints.push(
      {
        nodeName: `door_${side}`,
        connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_fl' : 'door_fr',
        kind: 'revolute',
        axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 65,
        damping: 14,
        massKg: 22.5,
        breakawayImpulseNs: 2400,
      },
      {
        nodeName: `mirror_${side}`,
        connectedNodeName: doorGroup.name,
        role: 'mirror',
        kind: 'fixed',
        axis: [0, 1, 0],
        limits: [0, 0],
        stiffness: 0,
        damping: 0,
        massKg: 1.8,
        breakawayImpulseNs: 180,
      },
    );

    const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, doorId, s, piv);
    if (glassMesh) {
      attachRollDownWindow(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, doorMidZ], 2);
    }
  }

  // Rear Revolute Doors (`pickup-ext` 4D, `car-4door-trunk`, `suv-4door`)
  if (hasRearRevoluteDoors && planes.zRearDoorRear !== undefined) {
    const doorRearMat = mats.panel('door_rear');
    const zRearDoorFront = planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5;
    const zRearDoorBack = planes.zRearDoorRear;
    const rSpanZ = Math.max(0.28, zRearDoorFront - zRearDoorBack);
    const rMidZ = (zRearDoorFront + zRearDoorBack) * 0.5;
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'rl' : 'rr';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const piv: Vec3 = [s * xOut, ySill, zRearDoorFront];
      const doorGroup = new THREE.Group();
      doorGroup.name = `door_${side}`;
      doorGroup.position.set(piv[0], piv[1], piv[2]);

      const panelMesh = buildHullPanelMesh(`door_panel_${side}`, doorId, doorRearMat, piv);
      if (panelMesh) doorGroup.add(panelMesh);
      doorGroup.add(
        boxPart(
          `door_rub_${side}`,
          [0.014, 0.038, Math.max(0.2, rSpanZ - 0.06)],
          [s * (surface.wallXAt(rMidZ, rubY) + 0.005) - piv[0], rubY - piv[1], rMidZ - piv[2]],
          mats.trim,
          flatShading,
        ),
      );
      const rHandleZ = zRearDoorBack + 0.10;
      const rHandleY = beltY - 0.045;
      const rHandleX = s * (surface.wallXAt(rHandleZ, rHandleY) + 0.012);
      const handle = boxPart(
        `door_handle_${side}`,
        [0.022, 0.044, 0.12],
        [rHandleX - piv[0], rHandleY - piv[1], rHandleZ - piv[2]],
        mats.trim,
        flatShading,
      );
      handle.add(makeSocket(`IK_DoorHandle_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);

      chassisGroup.add(doorGroup);
      registerPart(`door_${side}`, doorGroup, 19.5, [s * xOut, (ySill + roofY) * 0.5, rMidZ], true);
      joints.push({
        nodeName: `door_${side}`,
        connectedNodeName: 'Chassis',
        role: s > 0 ? 'door_rl' : 'door_rr',
        kind: 'revolute',
        axis: [0, 1, 0],
        limits: s > 0 ? [-1.18, 0] : [0, 1.18],
        stiffness: 65,
        damping: 14,
        massKg: 19.5,
        breakawayImpulseNs: 2400,
      });

      const glassMesh = makeDoorVerticalGlass(`door_glass_${side}`, glassId, doorId, s, piv);
      if (glassMesh) {
        attachRollDownWindow(doorGroup, side, glassMesh, [s * xOut, (beltY + roofY) * 0.5, rMidZ], 2);
      }
    }
  } else if (isMinivan && planes.zRearDoorRear !== undefined) {
    const doorSlideMat = mats.panel('door_slide');
    const zSlideFront = planes.zDoorRear - DOOR_SHUT_LINE_M * 0.5;
    const zSlideBack = planes.zRearDoorRear;
    const slideSpanZ = Math.max(0.42, zSlideFront - zSlideBack);
    const slideMidZ = (zSlideFront + zSlideBack) * 0.5;
    const slideTravel = r3(Math.max(0.55, slideSpanZ * 0.88));
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'l' : 'r';
      const doorId = s > 0 ? 'door_rl' : 'door_rr';
      const glassId = s > 0 ? 'glass_door_rl' : 'glass_door_rr';
      const carrierName = `slide_carrier_${side}`;
      const slideName = `door_slide_${side}`;
      const carrierPiv: Vec3 = [s * xOut, (ySill + beltY) * 0.5, zSlideBack];

      const carrierGroup = new THREE.Group();
      carrierGroup.name = carrierName;
      carrierGroup.position.set(carrierPiv[0], carrierPiv[1], carrierPiv[2]);
      carrierGroup.add(boxPart(`${carrierName}_rail`, [0.036, 0.045, 0.14], [-s * 0.018, 0, 0], mats.trim, flatShading));

      const doorGroup = new THREE.Group();
      doorGroup.name = slideName;
      const panelMesh = buildHullPanelMesh(`door_slide_panel_${side}`, doorId, doorSlideMat, carrierPiv);
      if (panelMesh) doorGroup.add(panelMesh);
      doorGroup.add(
        boxPart(
          `door_rub_slide_${side}`,
          [0.014, 0.038, Math.max(0.24, slideSpanZ - 0.06)],
          [s * (surface.wallXAt(slideMidZ, rubY) + 0.005) - carrierPiv[0], rubY - carrierPiv[1], slideMidZ - carrierPiv[2]],
          mats.trim,
          flatShading,
        ),
      );
      const sHandleZ = zSlideFront - 0.10;
      const sHandleY = beltY - 0.045;
      const sHandleX = s * (surface.wallXAt(sHandleZ, sHandleY) + 0.012);
      const handle = boxPart(
        `door_handle_slide_${side}`,
        [0.022, 0.044, 0.12],
        [sHandleX - carrierPiv[0], sHandleY - carrierPiv[1], sHandleZ - carrierPiv[2]],
        mats.trim,
        flatShading,
      );
      handle.add(makeSocket(`IK_DoorHandle_SLIDE_${side.toUpperCase()}`, [s > 0 ? 0.052 : -0.052, 0, 0]));
      doorGroup.add(handle);
      carrierGroup.add(doorGroup);
      chassisGroup.add(carrierGroup);

      registerPart(carrierName, carrierGroup, 3, carrierPiv, true);
      registerPart(slideName, doorGroup, 24, [s * xOut, (ySill + roofY) * 0.5, slideMidZ], true);
      joints.push(
        {
          nodeName: carrierName,
          connectedNodeName: 'Chassis',
          role: 'static_part',
          kind: 'prismatic',
          axis: [s, 0, 0],
          limits: [0, 0.09],
          stiffness: 90,
          damping: 18,
          massKg: 3,
          breakawayImpulseNs: 2200,
        },
        {
          nodeName: slideName,
          connectedNodeName: carrierName,
          role: s > 0 ? 'door_slide_l' : 'door_slide_r',
          kind: 'prismatic',
          axis: [0, 0, -1],
          limits: [0, slideTravel],
          stiffness: 65,
          damping: 14,
          massKg: 24,
          breakawayImpulseNs: 2400,
        },
      );

      const glassMesh = makeDoorVerticalGlass(`door_slide_glass_${side}`, glassId, doorId, s, carrierPiv);
      if (glassMesh) {
        attachRollDownWindow(doorGroup, `slide_${side}`, glassMesh, [s * xOut, (beltY + roofY) * 0.5, slideMidZ], 2);
      }
    }
  }
  void wallT;
}
