// @ts-nocheck — preserved procedural geometry from Nat's speedway sketch.
import * as THREE from 'three';

function addBox(parent, geometry, material, position) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addBeam(parent, material, start, end, thickness = 0.18) {
  const a = new THREE.Vector3(...start);
  const b = new THREE.Vector3(...end);
  const direction = b.clone().sub(a);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(thickness, direction.length(), thickness), material);
  beam.position.copy(a).add(b).multiplyScalar(0.5);
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  beam.castShadow = true;
  parent.add(beam);
  return beam;
}

function addChairs(parent, materials, width, baseZ, rows) {
  const positions = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < 60; column += 1) {
      if (column === 29 || column === 30) continue;
      positions.push({
        x: (column - 29.5) * (width / 66),
        y: 1.25 + row * 0.88,
        z: baseZ + row * 2.85 - 0.3,
        color: Math.floor(column / 20),
      });
    }
  }
  const chairMaterials = [materials.tealPaint, materials.redPaint, materials.yellowPaint];
  chairMaterials.forEach((material, colorIndex) => {
    const chairs = positions.filter((position) => position.color === colorIndex);
    const parts = [
      { geometry: new THREE.BoxGeometry(1.8, 0.32, 1.15), offset: [0, 0, 0] },
      { geometry: new THREE.BoxGeometry(1.8, 1.15, 0.22), offset: [0, 0.66, 0.48] },
      { geometry: new THREE.BoxGeometry(1.15, 0.85, 0.18), offset: [0, -0.55, 0.2] },
    ];
    parts.forEach((part) => {
      const instances = new THREE.InstancedMesh(part.geometry, material, chairs.length);
      const dummy = new THREE.Object3D();
      chairs.forEach((chair, index) => {
        dummy.position.set(chair.x + part.offset[0], chair.y + part.offset[1], chair.z + part.offset[2]);
        dummy.updateMatrix();
        instances.setMatrixAt(index, dummy.matrix);
      });
      instances.castShadow = true;
      instances.receiveShadow = true;
      parent.add(instances);
    });
  });
}

export function createBleachers(parent, materials, options) {
  const { width, baseZ, height, rows = 10 } = options;
  const stand = new THREE.Group();
  stand.name = 'Open bleachers with chairs, stairs and braced stilts';
  stand.position.y = height;
  const aisle = 5;
  const sectionWidth = (width - aisle) / 2;

  for (let row = 0; row < rows; row += 1) {
    const y = 0.42 + row * 0.88;
    const z = baseZ + row * 2.85;
    [-1, 1].forEach((side) => {
      addBox(stand, new THREE.BoxGeometry(sectionWidth, 0.85, 3.1), materials.concreteDark, [side * (aisle + sectionWidth) / 2, y, z]);
    });
    addBox(stand, new THREE.BoxGeometry(aisle, 0.32, 1.45), materials.concrete, [0, y + 0.25, z - 0.78]);
  }
  addChairs(stand, materials, width, baseZ, rows);

  const stiltHeight = height + 0.38;
  const stiltGeometry = new THREE.BoxGeometry(0.7, stiltHeight, 0.7);
  const footingGeometry = new THREE.BoxGeometry(1.7, 0.3, 1.7);
  const stiltXs = Array.from({ length: 7 }, (_, index) => (index - 3) * (width / 7));
  stiltXs.forEach((x) => {
    [baseZ + 2, baseZ + (rows - 1) * 2.85].forEach((z) => {
      addBox(stand, stiltGeometry, materials.darkMetal, [x, -stiltHeight / 2, z]);
      addBox(stand, footingGeometry, materials.concrete, [x, -height - 0.23, z]);
    });
    addBox(stand, new THREE.BoxGeometry(0.45, 0.45, rows * 2.85 + 3), materials.darkMetal, [x, -0.3, baseZ + (rows - 1) * 2.85 / 2]);
  });
  for (let index = 0; index < stiltXs.length - 1; index += 1) {
    const left = stiltXs[index];
    const right = stiltXs[index + 1];
    [baseZ + 2, baseZ + (rows - 1) * 2.85].forEach((z) => {
      addBeam(stand, materials.darkMetal, [left, -height + 0.5, z], [right, -0.5, z], 0.2);
      addBeam(stand, materials.darkMetal, [right, -height + 0.5, z], [left, -0.5, z], 0.2);
    });
  }

  const backZ = baseZ + (rows - 1) * 2.85 + 1.4;
  const backY = rows * 0.88 + 1.6;
  addBeam(stand, materials.lightMetal, [-width / 2, backY, backZ], [width / 2, backY, backZ], 0.16);
  [-1, 1].forEach((side) => {
    const x = side * width / 2;
    for (let row = 0; row < rows; row += 2) {
      const z = baseZ + row * 2.85;
      const y = 1.5 + row * 0.88;
      addBeam(stand, materials.lightMetal, [x, y - 1.1, z], [x, y + 0.65, z], 0.14);
    }
    addBeam(stand, materials.lightMetal, [x, 1.55, baseZ - 1.4], [x, backY, backZ], 0.16);
    addBeam(stand, materials.lightMetal, [side * aisle / 2, 1.4, baseZ - 1.4], [side * aisle / 2, backY - 0.2, backZ], 0.14);
  });

  parent.add(stand);
  return stand;
}
