import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { disposeObjectTree } from './massInertia';

export type DriverBoneKey =
  | 'hips'
  | 'leftUpperArm' | 'leftLowerArm' | 'leftHand'
  | 'rightUpperArm' | 'rightLowerArm' | 'rightHand'
  | 'leftUpperLeg' | 'leftLowerLeg' | 'leftFoot'
  | 'rightUpperLeg' | 'rightLowerLeg' | 'rightFoot';

export interface BuiltBodyRig {
  root: THREE.Group;
  bones: Partial<Record<DriverBoneKey, THREE.Bone>>;
  dispose(): void;
}

const BONE_ALIASES: Record<string, DriverBoneKey> = {
  hips: 'hips', Hips: 'hips', 'DEF-spine': 'hips', J_Bip_C_Hips: 'hips', mixamorigHips: 'hips',
  leftUpperArm: 'leftUpperArm', LeftArm: 'leftUpperArm', 'DEF-upper_arm.L': 'leftUpperArm', J_Bip_L_UpperArm: 'leftUpperArm', mixamorigLeftArm: 'leftUpperArm',
  leftLowerArm: 'leftLowerArm', LeftForeArm: 'leftLowerArm', 'DEF-forearm.L': 'leftLowerArm', J_Bip_L_LowerArm: 'leftLowerArm', mixamorigLeftForeArm: 'leftLowerArm',
  leftHand: 'leftHand', LeftHand: 'leftHand', 'DEF-hand.L': 'leftHand', J_Bip_L_Hand: 'leftHand', mixamorigLeftHand: 'leftHand',
  rightUpperArm: 'rightUpperArm', RightArm: 'rightUpperArm', 'DEF-upper_arm.R': 'rightUpperArm', J_Bip_R_UpperArm: 'rightUpperArm', mixamorigRightArm: 'rightUpperArm',
  rightLowerArm: 'rightLowerArm', RightForeArm: 'rightLowerArm', 'DEF-forearm.R': 'rightLowerArm', J_Bip_R_LowerArm: 'rightLowerArm', mixamorigRightForeArm: 'rightLowerArm',
  rightHand: 'rightHand', RightHand: 'rightHand', 'DEF-hand.R': 'rightHand', J_Bip_R_Hand: 'rightHand', mixamorigRightHand: 'rightHand',
  leftUpperLeg: 'leftUpperLeg', LeftUpLeg: 'leftUpperLeg', 'DEF-thigh.L': 'leftUpperLeg', J_Bip_L_UpperLeg: 'leftUpperLeg', mixamorigLeftUpLeg: 'leftUpperLeg',
  leftLowerLeg: 'leftLowerLeg', LeftLeg: 'leftLowerLeg', 'DEF-shin.L': 'leftLowerLeg', J_Bip_L_LowerLeg: 'leftLowerLeg', mixamorigLeftLeg: 'leftLowerLeg',
  leftFoot: 'leftFoot', LeftFoot: 'leftFoot', 'DEF-foot.L': 'leftFoot', J_Bip_L_Foot: 'leftFoot', mixamorigLeftFoot: 'leftFoot',
  rightUpperLeg: 'rightUpperLeg', RightUpLeg: 'rightUpperLeg', 'DEF-thigh.R': 'rightUpperLeg', J_Bip_R_UpperLeg: 'rightUpperLeg', mixamorigRightUpLeg: 'rightUpperLeg',
  rightLowerLeg: 'rightLowerLeg', RightLeg: 'rightLowerLeg', 'DEF-shin.R': 'rightLowerLeg', J_Bip_R_LowerLeg: 'rightLowerLeg', mixamorigRightLeg: 'rightLowerLeg',
  rightFoot: 'rightFoot', RightFoot: 'rightFoot', 'DEF-foot.R': 'rightFoot', J_Bip_R_Foot: 'rightFoot', mixamorigRightFoot: 'rightFoot',
};

function indexDriverBones(root: THREE.Object3D): Partial<Record<DriverBoneKey, THREE.Bone>> {
  const bones: Partial<Record<DriverBoneKey, THREE.Bone>> = {};
  root.traverse((obj) => {
    if (!(obj as THREE.Bone).isBone) return;
    const key = BONE_ALIASES[obj.name];
    if (key && !bones[key]) bones[key] = obj as THREE.Bone;
  });
  return bones;
}

export async function importBodyAsset(
  _fileName: string,
  buffer: ArrayBuffer,
  opts?: { heightM?: number },
): Promise<BuiltBodyRig> {
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  const root = new THREE.Group();
  root.name = 'ImportedDriverRig';
  root.add(gltf.scene);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const h = box.max.y - box.min.y;
  if (h > 1e-3 && opts?.heightM) {
    const s = opts.heightM / h;
    gltf.scene.scale.multiplyScalar(s);
    root.updateMatrixWorld(true);
  }
  const bones = indexDriverBones(root);
  return { root, bones, dispose: () => disposeObjectTree(root) };
}

function solveChain2Bone(rootB: THREE.Bone, midB: THREE.Bone, endB: THREE.Bone, targetW: THREE.Vector3, poleW: THREE.Vector3): void {
  rootB.updateWorldMatrix(true, true);
  const pR = rootB.getWorldPosition(new THREE.Vector3());
  const pM = midB.getWorldPosition(new THREE.Vector3());
  const pE = endB.getWorldPosition(new THREE.Vector3());
  const l1 = pM.distanceTo(pR), l2 = pE.distanceTo(pM);
  if (l1 < 1e-4 || l2 < 1e-4) return;
  const vRT = targetW.clone().sub(pR);
  const rawD = vRT.length();
  if (rawD < 1e-4) return;
  const d = THREE.MathUtils.clamp(rawD, Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.999);
  const dirT = vRT.divideScalar(rawD);
  const alpha = Math.acos(THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const pole = poleW.clone().sub(pR).addScaledVector(dirT, -poleW.clone().sub(pR).dot(dirT));
  if (pole.lengthSq() < 1e-6) pole.set(0, 1, 0);
  pole.normalize();
  const desMid = dirT.clone().multiplyScalar(Math.cos(alpha)).addScaledVector(pole, Math.sin(alpha)).normalize();
  const curMid = pM.clone().sub(pR).divideScalar(l1);
  const dq1 = new THREE.Quaternion().setFromUnitVectors(curMid, desMid);
  const pw1 = rootB.parent ? rootB.parent.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion();
  rootB.quaternion.copy(dq1.multiply(rootB.getWorldQuaternion(new THREE.Quaternion())).premultiply(pw1)).normalize();
  rootB.updateMatrixWorld(true);
  const pM2 = midB.getWorldPosition(new THREE.Vector3());
  const pE2 = endB.getWorldPosition(new THREE.Vector3());
  const curEnd = pE2.sub(pM2).normalize();
  const desEnd = targetW.clone().sub(pM2).normalize();
  const dq2 = new THREE.Quaternion().setFromUnitVectors(curEnd, desEnd);
  const pw2 = midB.parent ? midB.parent.getWorldQuaternion(new THREE.Quaternion()).invert() : new THREE.Quaternion();
  midB.quaternion.copy(dq2.multiply(midB.getWorldQuaternion(new THREE.Quaternion())).premultiply(pw2)).normalize();
  midB.updateMatrixWorld(true);
}

/** A visual instance in seat-local coordinates. The imported bind pose stays reusable. */
export function createSeatedDriver(body: BuiltBodyRig, vehicle: THREE.Object3D): {
  root: THREE.Group;
  seat: THREE.Object3D;
  dispose(): void;
} {
  const seat = vehicle.getObjectByName('IK_Hips_Driver');
  if (!seat) throw new Error('Vehicle missing IK_Hips_Driver socket');
  vehicle.updateMatrixWorld(true);
  const cloned = SkeletonUtils.clone(body.root) as THREE.Group;
  const root = new THREE.Group();
  root.name = 'SeatedDriverSeatLocal';
  root.add(cloned);
  const bones = indexDriverBones(cloned);
  if (bones.hips) {
    cloned.updateMatrixWorld(true);
    const hipsPos = bones.hips.getWorldPosition(new THREE.Vector3());
    cloned.position.sub(hipsPos);
  }
  seat.add(root);
  root.updateMatrixWorld(true);
  const seatW = seat.getWorldPosition(new THREE.Vector3());
  const fitLimb = (u?: THREE.Bone, m?: THREE.Bone, e?: THREE.Bone, socketName?: string, poleOff?: [number, number, number]) => {
    if (!u || !m || !e || !socketName || !poleOff) return;
    const sock = vehicle.getObjectByName(socketName);
    if (!sock) return;
    solveChain2Bone(u, m, e, sock.getWorldPosition(new THREE.Vector3()), seatW.clone().add(new THREE.Vector3(...poleOff)));
  };
  fitLimb(bones.leftUpperArm, bones.leftLowerArm, bones.leftHand, 'IK_Hand_Steer_L', [0.35, 0.15, 0.1]);
  fitLimb(bones.rightUpperArm, bones.rightLowerArm, bones.rightHand, 'IK_Hand_Steer_R', [-0.35, 0.15, 0.1]);
  fitLimb(bones.leftUpperLeg, bones.leftLowerLeg, bones.leftFoot, 'IK_Foot_L', [0.14, 0.45, 0.45]);
  fitLimb(bones.rightUpperLeg, bones.rightLowerLeg, bones.rightFoot, 'IK_Foot_R', [-0.14, 0.45, 0.45]);
  seat.remove(root);
  return { root, seat, dispose: () => disposeObjectTree(root) };
}
