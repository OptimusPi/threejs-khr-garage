// @ts-nocheck — preserved procedural geometry from Nat's speedway sketch.
import * as THREE from 'three';

export function createStadiumSampler(straightHalf, radius) {
  const straightLength = straightHalf * 2;
  const arcLength = Math.PI * radius;
  const totalLength = straightLength * 2 + arcLength * 2;
  const transitionLength = Math.min(34, straightLength * 0.3);
  const straightBank = 1;

  function curveOnStraight(distance) {
    const edgeDistance = Math.min(distance, straightLength - distance);
    if (edgeDistance >= transitionLength) return straightBank;
    const t = THREE.MathUtils.clamp(edgeDistance / transitionLength, 0, 1);
    const smooth = t * t * (3 - 2 * t);
    return 1 - (1 - straightBank) * smooth;
  }

  function sample(distance) {
    let d = ((distance % totalLength) + totalLength) % totalLength;
    if (d < straightLength) {
      return {
        point: new THREE.Vector3(-straightHalf + d, 0, radius),
        tangent: new THREE.Vector3(1, 0, 0),
        normal: new THREE.Vector3(0, 0, 1),
        curve: curveOnStraight(d),
      };
    }
    d -= straightLength;
    if (d < arcLength) {
      const angle = Math.PI / 2 - d / radius;
      return {
        point: new THREE.Vector3(straightHalf + radius * Math.cos(angle), 0, radius * Math.sin(angle)),
        tangent: new THREE.Vector3(Math.sin(angle), 0, -Math.cos(angle)),
        normal: new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)),
        curve: 1,
      };
    }
    d -= arcLength;
    if (d < straightLength) {
      return {
        point: new THREE.Vector3(straightHalf - d, 0, -radius),
        tangent: new THREE.Vector3(-1, 0, 0),
        normal: new THREE.Vector3(0, 0, -1),
        curve: curveOnStraight(d),
      };
    }
    d -= straightLength;
    const angle = -Math.PI / 2 - d / radius;
    return {
      point: new THREE.Vector3(-straightHalf + radius * Math.cos(angle), 0, radius * Math.sin(angle)),
      tangent: new THREE.Vector3(Math.sin(angle), 0, -Math.cos(angle)),
      normal: new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle)),
      curve: 1,
    };
  }

  return { sample, totalLength, straightLength, arcLength };
}

function geometryFrom(positions, uvs, indices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export function bankedHeight(sample, offset, width, bankHeight, lift = 0) {
  const across = THREE.MathUtils.clamp(offset / width + 0.5, 0, 1);
  return 0.16 + sample.curve * bankHeight * Math.pow(across, 1.35) + lift;
}

export function createTrackGeometry(sampler, width, bankHeight, segments = 320, acrossSegments = 12) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const rowStride = acrossSegments + 1;
  for (let i = 0; i <= segments; i += 1) {
    const distance = (i / segments) * sampler.totalLength;
    const current = sampler.sample(distance);
    for (let j = 0; j <= acrossSegments; j += 1) {
      const side = j / acrossSegments;
      const offset = (side - 0.5) * width;
      const point = current.point.clone().addScaledVector(current.normal, offset);
      point.y = bankedHeight(current, offset, width, bankHeight);
      positions.push(point.x, point.y, point.z);
      uvs.push(distance / 18, side);
    }
    if (i < segments) {
      const row0 = i * rowStride;
      const row1 = (i + 1) * rowStride;
      for (let j = 0; j < acrossSegments; j += 1) {
        const a = row0 + j;
        const b = row0 + j + 1;
        const c = row1 + j;
        const d = row1 + j + 1;
        indices.push(a, b, c, c, b, d);
      }
    }
  }
  return geometryFrom(positions, uvs, indices);
}

export function createRibbonGeometry(sampler, offset, ribbonWidth, width, bankHeight, lift = 0.04, segments = 320, start = 0, end = sampler.totalLength) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const distance = start + (i / segments) * (end - start);
    const current = sampler.sample(distance);
    for (let side = 0; side < 2; side += 1) {
      const lateral = offset + (side - 0.5) * ribbonWidth;
      const point = current.point.clone().addScaledVector(current.normal, lateral);
      point.y = bankedHeight(current, lateral, width, bankHeight, lift);
      positions.push(point.x, point.y, point.z);
      uvs.push(distance / 8, side);
    }
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  return geometryFrom(positions, uvs, indices);
}

export function createCurbsGeometry(sampler, offset, curbWidth, width, bankHeight, segments = 240) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const colors = [];
  const red = new THREE.Color(0xc94f3e);
  const white = new THREE.Color(0xe9e8d9);
  for (let i = 0; i < segments; i += 1) {
    const baseVertex = positions.length / 3;
    const color = i % 2 ? white : red;
    for (let end = 0; end < 2; end += 1) {
      const current = sampler.sample(((i + end) / segments) * sampler.totalLength);
      for (let side = 0; side < 2; side += 1) {
        const lateral = offset + (side - 0.5) * curbWidth;
        const point = current.point.clone().addScaledVector(current.normal, lateral);
        point.y = bankedHeight(current, lateral, width, bankHeight, 0.1);
        positions.push(point.x, point.y, point.z);
        uvs.push(end, side);
        colors.push(color.r, color.g, color.b);
      }
    }
    indices.push(baseVertex, baseVertex + 1, baseVertex + 2, baseVertex + 2, baseVertex + 1, baseVertex + 3);
  }
  const geometry = geometryFrom(positions, uvs, indices);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

export function createWallGeometry(sampler, offset, wallHeight, thickness, width, bankHeight, baseLift = 0, segments = 320, start = 0, end = sampler.totalLength) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const addQuad = (a, b, c, d, u) => {
    const base = positions.length / 3;
    [a, b, c, d].forEach((point, index) => {
      positions.push(point.x, point.y, point.z);
      uvs.push(index < 2 ? 0 : 1, index % 2);
    });
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };
  for (let i = 0; i < segments; i += 1) {
    const d0 = start + (i / segments) * (end - start);
    const d1 = start + ((i + 1) / segments) * (end - start);
    const s0 = sampler.sample(d0);
    const s1 = sampler.sample(d1);
    const p00 = s0.point.clone().addScaledVector(s0.normal, offset - thickness / 2);
    const p01 = s0.point.clone().addScaledVector(s0.normal, offset + thickness / 2);
    const p10 = s1.point.clone().addScaledVector(s1.normal, offset - thickness / 2);
    const p11 = s1.point.clone().addScaledVector(s1.normal, offset + thickness / 2);
    p00.y = p01.y = bankedHeight(s0, offset, width, bankHeight, baseLift);
    p10.y = p11.y = bankedHeight(s1, offset, width, bankHeight, baseLift);
    const q00 = p00.clone().add(new THREE.Vector3(0, wallHeight, 0));
    const q01 = p01.clone().add(new THREE.Vector3(0, wallHeight, 0));
    const q10 = p10.clone().add(new THREE.Vector3(0, wallHeight, 0));
    const q11 = p11.clone().add(new THREE.Vector3(0, wallHeight, 0));
    addQuad(p00, p10, q10, q00, d0);
    addQuad(p11, p01, q01, q11, d0);
    addQuad(q00, q10, q11, q01, d0);
  }
  return geometryFrom(positions, uvs, indices);
}

export function createWedgeGeometry(width, length, height) {
  const x0 = -length / 2;
  const x1 = length / 2;
  const z0 = -width / 2;
  const z1 = width / 2;
  const points = [
    [x0, 0, z0], [x0, 0, z1], [x1, 0, z0], [x1, 0, z1], [x1, height, z0], [x1, height, z1],
  ];
  const faces = [
    0, 2, 1, 2, 3, 1,
    0, 4, 2,
    1, 3, 5,
    0, 1, 4, 1, 5, 4,
    4, 5, 3, 4, 3, 2,
  ];
  const positions = points.flat();
  const uvs = points.flatMap(([x, y, z]) => [(x - x0) / length, (z - z0 + y) / width]);
  const indexed = geometryFrom(positions, uvs, faces);
  const geometry = indexed.toNonIndexed();
  indexed.dispose();
  geometry.computeVertexNormals();
  return geometry;
}

export function createBumpGeometry(width, length, height, segments = 12) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const u = i / segments;
    const x = (u - 0.5) * length;
    const y = Math.sin(u * Math.PI) * height;
    positions.push(x, y, -width / 2, x, y, width / 2);
    uvs.push(u, 0, u, 1);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  return geometryFrom(positions, uvs, indices);
}

export function createHalfpipeGeometry(length, radius, segments = 40) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const angle = -Math.PI / 2 + (i / segments) * Math.PI;
    const y = radius * (1 - Math.cos(angle));
    const z = radius * Math.sin(angle);
    positions.push(-length / 2, y, z, length / 2, y, z);
    uvs.push(0, i / segments, 1, i / segments);
    if (i < segments) {
      const a = i * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  return geometryFrom(positions, uvs, indices);
}

export function createBowlGeometry(radius, rings = 24, segments = 64) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let ring = 0; ring <= rings; ring += 1) {
    const r = radius * ring / rings;
    const y = -Math.sqrt(Math.max(0, radius * radius - r * r));
    for (let segment = 0; segment <= segments; segment += 1) {
      const angle = (segment / segments) * Math.PI * 2;
      positions.push(Math.cos(angle) * r, y, Math.sin(angle) * r);
      uvs.push(0.5 + Math.cos(angle) * ring / rings / 2, 0.5 + Math.sin(angle) * ring / rings / 2);
      if (ring < rings && segment < segments) {
        const a = ring * (segments + 1) + segment;
        const b = a + segments + 1;
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  return geometryFrom(positions, uvs, indices);
}

export function horizontalShapeGeometry(shape, curveSegments = 32) {
  const geometry = new THREE.ShapeGeometry(shape, curveSegments);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

export function circleHole(x, z, radius) {
  const hole = new THREE.Path();
  hole.absarc(x, -z, radius, 0, Math.PI * 2, true);
  return hole;
}
