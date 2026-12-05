import type * as THREE from 'three';
import type { BuiltVehicleRig } from './vehicleBuilder';

export type PartVisibilityAction = 'hide' | 'isolate' | 'show-all';

export function nextHiddenPartNames(
  rig: BuiltVehicleRig,
  partName: string,
  current: ReadonlySet<string>,
  action: PartVisibilityAction,
): Set<string> {
  if (action === 'show-all') return new Set();
  if (action === 'hide') return new Set(current).add(partName);

  const selected = rig.partsByName.get(partName);
  if (!selected) return new Set(current);

  const visibleNames = new Set<string>();
  for (let currentNode: THREE.Object3D | null = selected; currentNode; currentNode = currentNode.parent) {
    if (rig.partsByName.has(currentNode.name)) visibleNames.add(currentNode.name);
  }
  return new Set([...rig.partsByName.keys()].filter((name) => !visibleNames.has(name)));
}

const NO_RAYCAST = () => {};
const savedRaycast = new WeakMap<THREE.Object3D, THREE.Object3D['raycast']>();

export function applyHiddenPartNames(rig: BuiltVehicleRig, hidden: ReadonlySet<string>): void {
  for (const [name, object] of rig.partsByName) {
    const isHidden = hidden.has(name);
    object.visible = !isHidden;
    object.traverse((child) => {
      if (isHidden) {
        if (child.raycast !== NO_RAYCAST) {
          savedRaycast.set(child, child.raycast);
          child.raycast = NO_RAYCAST;
        }
      } else {
        const orig = savedRaycast.get(child);
        if (orig) {
          child.raycast = orig;
          savedRaycast.delete(child);
        }
      }
    });
  }
}
