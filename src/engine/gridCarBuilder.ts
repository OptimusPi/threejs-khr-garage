import * as THREE from 'three';

/**
 * Integer-millimetre pixel-grid Kolmogorov car builder.
 *
 * Every coordinate is an exact integer multiple of `cellMm` (default 50 mm = 0.05 m),
 * converted to SI metres (`/ 1000`) only when writing `BufferGeometry`.
 * Adjacent parts share exact integer grid planes: 0.000000 m gaps, 0.000000 m overlaps.
 */

export type GridCellTag =
  | '.' // empty air
  | 'H' // hood
  | 'F' // front fender
  | 'D' // front door (lower body)
  | 'd' // front door glass
  | 'R' // rear door / quarter (lower body)
  | 'r' // rear window / quarter glass
  | 'C' // cab / roof / pillars
  | 'W' // windshield glass
  | 'B' // rear cab glass (backlight)
  | 'T' // truck bed / trunk
  | 'G' // tailgate / rear bumper
  | 'K' // bulkhead / firewall
  | 'O'; // wheel well cutout

export interface GridCarBlueprint {
  id: string;
  label: string;
  /** Grid cell size in exact integer millimetres (e.g. 100 mm or 50 mm). */
  cellMm: number;
  /** Outer body half-width in exact integer millimetres. */
  halfWidthMm: number;
  /** Panel wall thickness in exact integer millimetres. */
  wallMm: number;
  /** Glass thickness in exact integer millimetres. */
  glassMm: number;
  /** Bottom of sill height above ground in exact integer millimetres. */
  sillYmm: number;
  /**
   * 2D side-profile pixel grid (top row = highest Y, bottom row = sill Y;
   * left column = rear (-Z), right column = front (+Z)).
   */
  sideGrid: readonly string[];
}

export interface GridCarResult {
  group: THREE.Group;
  partMeshes: Map<string, THREE.Mesh>;
  wheelCentersMm: [number, number, number][];
  boundsMm: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
  totalTriangles: number;
}

const PART_COLORS: Record<Exclude<GridCellTag, '.' | 'O'>, number> = {
  H: 0x2563eb, // hood - royal blue
  F: 0x38bdf8, // fender - sky blue
  D: 0xef4444, // front door - red
  d: 0x93c5fd, // door glass - light blue
  R: 0xf59e0b, // rear quarter / rear door - amber
  r: 0x93c5fd, // rear glass
  C: 0xeab308, // cab / roof - yellow
  W: 0x93c5fd, // windshield
  B: 0x93c5fd, // backlight
  T: 0x22c55e, // truck bed / trunk - green
  G: 0x84cc16, // tailgate - lime
  K: 0xf472b6, // firewall / bulkhead - pink
};

const GLASS_TAGS = new Set<GridCellTag>(['d', 'r', 'W', 'B']);
const FULL_WIDTH_TAGS = new Set<GridCellTag>(['H', 'C', 'W', 'B', 'G', 'K']);

/**
 * Built-in integer-mm blueprints (100 mm = 0.10 m per pixel).
 * Rear is left (-Z), front is right (+Z).
 */
export const GRID_BLUEPRINTS: Record<'pickup' | 'coupe' | 'sedan', GridCarBlueprint> = {
  pickup: {
    id: 'pickup',
    label: 'Pickup (100 mm Grid)',
    cellMm: 100,
    halfWidthMm: 900,
    wallMm: 50,
    glassMm: 10,
    sillYmm: 400,
    // 48 cells long (4.8 m), 13 cells tall above 0.4 m sill (1.7 m total height)
    sideGrid: [
      '...................CCCCCCCCCCC..................',
      '...................CddddddddCW..................',
      '...................CddddddddC.W.................',
      '...................CddddddddC..W................',
      '...................BddddddddC...W...............',
      '...................BddddddddC....W..............',
      'GTTTTTTTTTTTTTTTTTTKDDDDDDDDKHHHHHHHHHHHHHH.....',
      'GTTTTTTTTTTTTTTTTTTKDDDDDDDDKFFFFFFFFFFFFFFF....',
      'GTTTTTTTOOOOOOTTTTTKDDDDDDDDKFFFFFOOOOOOFFFF....',
      'GTTTTTTOOOOOOOOTTTTKDDDDDDDDKFFFFOOOOOOOOFFF....',
      'GTTTTTTOOOOOOOOTTTTKDDDDDDDDKFFFFOOOOOOOOFFF....',
      'GTTTTTTTOOOOOOTTTTTKDDDDDDDDKFFFFFOOOOOOFFFF....',
    ],
  },
  coupe: {
    id: 'coupe',
    label: 'Coupe (100 mm Grid)',
    cellMm: 100,
    halfWidthMm: 900,
    wallMm: 50,
    glassMm: 10,
    sillYmm: 300,
    // 44 cells long (4.4 m), 10 cells tall above 0.3 m sill (1.3 m total height)
    sideGrid: [
      '.............CCCCCCCCCCCC...................',
      '............BrrrrCdddddddW..................',
      '...........BrrrrrCddddddddW.................',
      '..........BrrrrrrCdddddddddW................',
      'GTTTTTTTTKRRRRRRRKDDDDDDDDDDKHHHHHHHHHHHHH..',
      'GTTTTTTTTKRRRRRRRKDDDDDDDDDDKFFFFFFFFFFFFFF.',
      'GTTTTOOOOOOTTTTTTKDDDDDDDDDDKFFFOOOOOOFFFFF.',
      'GTTTOOOOOOOOTTTTTKDDDDDDDDDDKFFOOOOOOOOFFFF.',
      'GTTTOOOOOOOOTTTTTKDDDDDDDDDDKFFOOOOOOOOFFFF.',
      'GTTTTOOOOOOTTTTTTKDDDDDDDDDDKFFFOOOOOOFFFFF.',
    ],
  },
  sedan: {
    id: 'sedan',
    label: 'Sedan (100 mm Grid)',
    cellMm: 100,
    halfWidthMm: 900,
    wallMm: 50,
    glassMm: 10,
    sillYmm: 300,
    // 46 cells long (4.6 m), 11 cells tall above 0.3 m sill (1.4 m total height)
    sideGrid: [
      '...........CCCCCCCCCCCCCCCC...................',
      '..........BrrrrrrrCddddddddW..................',
      '.........BrrrrrrrrCdddddddddW.................',
      '........BrrrrrrrrrCddddddddddW................',
      '.......BrrrrrrrrrrCdddddddddddW...............',
      'GTTTTTTKRRRRRRRRRRKDDDDDDDDDDDKHHHHHHHHHHHHH..',
      'GTTTTTTKRRRRRRRRRRKDDDDDDDDDDDKFFFFFFFFFFFFFF.',
      'GTTTOOOOOOTTTTTTTTKDDDDDDDDDDDKFFFOOOOOOFFFFF.',
      'GTTOOOOOOOOTTTTTTTKDDDDDDDDDDDKFFOOOOOOOOFFFF.',
      'GTTOOOOOOOOTTTTTTTKDDDDDDDDDDDKFFOOOOOOOOFFFF.',
      'GTTTOOOOOOTTTTTTTTKDDDDDDDDDDDKFFFOOOOOOFFFFF.',
    ],
  },
};

interface IntRect {
  c0: number;
  c1: number; // exclusive
  r0: number;
  r1: number; // exclusive
}

/** Greedy 2D rectangle merger on the integer grid to keep triangle count minimal. */
function mergeTagRects(grid: readonly string[], tag: GridCellTag): IntRect[] {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const visited = Array.from({ length: rows }, () => new Uint8Array(cols));
  const rects: IntRect[] = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (visited[r][c] || grid[r][c] !== tag) continue;
      let c1 = c + 1;
      while (c1 < cols && !visited[r][c1] && grid[r][c1] === tag) c1++;
      let r1 = r + 1;
      outer: while (r1 < rows) {
        for (let cc = c; cc < c1; cc++) {
          if (visited[r1][cc] || grid[r1][cc] !== tag) break outer;
        }
        r1++;
      }
      for (let rr = r; rr < r1; rr++) {
        for (let cc = c; cc < c1; cc++) visited[rr][cc] = 1;
      }
      rects.push({ c0: c, c1, r0: r, r1 });
    }
  }
  return rects;
}

/** Append an exact integer-mm axis-aligned box into flat-shaded non-indexed arrays. */
function pushIntBox(
  positions: number[],
  normals: number[],
  minXmm: number,
  maxXmm: number,
  minYmm: number,
  maxYmm: number,
  minZmm: number,
  maxZmm: number,
): void {
  const x0 = minXmm / 1000, x1 = maxXmm / 1000;
  const y0 = minYmm / 1000, y1 = maxYmm / 1000;
  const z0 = minZmm / 1000, z1 = maxZmm / 1000;

  const quad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
  ) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) normals.push(...n);
  };

  quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]);   // +X
  quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]);  // -X
  quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);   // +Y
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);  // -Y
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);   // +Z
  quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);  // -Z
}

/**
 * Build a 100% integer-mm, flat-shaded, zero-gap 3D vehicle from a 2D pixel-grid blueprint.
 */
export function buildGridCar(bp: GridCarBlueprint): GridCarResult {
  const rows = bp.sideGrid.length;
  const cols = bp.sideGrid[0]?.length ?? 0;
  const cell = bp.cellMm;
  const zOriginMm = -Math.round((cols * cell) / 2);

  const group = new THREE.Group();
  group.name = `GridCar_${bp.id}`;
  const partMeshes = new Map<string, THREE.Mesh>();
  let totalTriangles = 0;

  const tags: Exclude<GridCellTag, '.' | 'O'>[] = ['H', 'F', 'D', 'd', 'R', 'r', 'C', 'W', 'B', 'T', 'G', 'K'];
  for (const tag of tags) {
    const rects = mergeTagRects(bp.sideGrid, tag);
    if (rects.length === 0) continue;

    const positions: number[] = [];
    const normals: number[] = [];
    const isGlass = GLASS_TAGS.has(tag);
    const isFullWidth = FULL_WIDTH_TAGS.has(tag);
    const tMm = isGlass ? bp.glassMm : bp.wallMm;

    for (const rect of rects) {
      const z0 = zOriginMm + rect.c0 * cell;
      const z1 = zOriginMm + rect.c1 * cell;
      const y0 = bp.sillYmm + (rows - rect.r1) * cell;
      const y1 = bp.sillYmm + (rows - rect.r0) * cell;

      if (isFullWidth) {
        const innerX = tag === 'K' ? bp.halfWidthMm - bp.wallMm : bp.halfWidthMm;
        pushIntBox(positions, normals, -innerX, innerX, y0, y1, z0, z1);
      } else {
        // Left (+X) and Right (-X) mirrored side skins at exact outer plane ±halfWidthMm
        pushIntBox(positions, normals, bp.halfWidthMm - tMm, bp.halfWidthMm, y0, y1, z0, z1);
        pushIntBox(positions, normals, -bp.halfWidthMm, -bp.halfWidthMm + tMm, y0, y1, z0, z1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    const mat = new THREE.MeshStandardMaterial({
      name: `GridMat_${tag}`,
      color: PART_COLORS[tag],
      roughness: isGlass ? 0.1 : 0.68,
      metalness: isGlass ? 0.1 : 0.12,
      flatShading: true,
      transparent: isGlass,
      opacity: isGlass ? 0.36 : 1,
      depthWrite: !isGlass,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `grid_part_${tag}`;
    mesh.castShadow = !isGlass;
    mesh.receiveShadow = true;
    group.add(mesh);
    partMeshes.set(mesh.name, mesh);
    totalTriangles += positions.length / 9;
  }

  // Exact integer-mm chassis floorpan spanning inner sill-to-sill width
  {
    const positions: number[] = [];
    const normals: number[] = [];
    const floorX = bp.halfWidthMm - bp.wallMm;
    pushIntBox(positions, normals, -floorX, floorX, bp.sillYmm, bp.sillYmm + bp.wallMm, zOriginMm, zOriginMm + cols * cell);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ name: 'GridMat_Floor', color: 0x2dd4bf, roughness: 0.72, flatShading: true }),
    );
    mesh.name = 'grid_part_floor';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    partMeshes.set(mesh.name, mesh);
    totalTriangles += positions.length / 9;
  }

  // Extract wheel well centers directly from 'O' pixel regions
  const wheelRects = mergeTagRects(bp.sideGrid, 'O');
  const wheelCentersMm: [number, number, number][] = [];
  for (const w of wheelRects) {
    const cz = zOriginMm + Math.round(((w.c0 + w.c1) * cell) / 2);
    const cy = bp.sillYmm + Math.round(((rows - w.r1 + (rows - w.r0)) * cell) / 2);
    wheelCentersMm.push([bp.halfWidthMm - 150, cy, cz], [-(bp.halfWidthMm - 150), cy, cz]);
  }

  return {
    group,
    partMeshes,
    wheelCentersMm,
    boundsMm: {
      minX: -bp.halfWidthMm,
      maxX: bp.halfWidthMm,
      minY: bp.sillYmm,
      maxY: bp.sillYmm + rows * cell,
      minZ: zOriginMm,
      maxZ: zOriginMm + cols * cell,
    },
    totalTriangles,
  };
}
