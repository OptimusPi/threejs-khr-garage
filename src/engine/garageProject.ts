import {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  type ExportForwardAxis,
  type PartOffsetMap,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs';
import type { TestPadGravityId } from '../components/TestPadSceneLayer';
import type { TestWorldId } from '../worlds/speedway/worldMath';

export const GARAGE_PROJECT_STORAGE_KEY = 'kolmo.garage.project.v1';
export const GARAGE_PROJECT_SCHEMA_VERSION = 1 as const;

export interface GarageProjectDocumentV1 {
  schemaVersion: 1;
  loadout: VehicleLoadout;
  partOffsets: PartOffsetMap;
  kolmoStyle: boolean;
  forwardAxis: ExportForwardAxis;
  worldId: TestWorldId;
  gravityId: TestPadGravityId;
  savedAt?: string;
}

const VALID_WORLDS = new Set<TestWorldId>(['c12-city', 'pad', 'speedway', 'infield']);
const VALID_GRAVITIES = new Set<TestPadGravityId>(['earth', 'moon', 'mars', 'zero']);
const VALID_FINISHES = new Set<VehicleLoadout['finish']>(['cad-harlequin', 'factory-gloss', 'matte-primer', 'kolmo-flat']);
const VALID_DRIVETRAINS = new Set<VehicleLoadout['drivetrain']>(['rwd', 'fwd', 'awd']);
const VALID_SEATS = new Set<VehicleLoadout['seatStyle']>(['bucket', 'bench']);
const VALID_MIRRORS = new Set<VehicleLoadout['mirrorStyle']>(['stock', 'aero', 'tow']);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function sanitizeLoadout(raw: unknown): VehicleLoadout {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_LOADOUT, wheelPuck: { ...DEFAULT_LOADOUT.wheelPuck } };
  const obj = raw as Record<string, unknown>;
  const archetype =
    typeof obj.archetype === 'string' && obj.archetype in ARCHETYPE_SPECS
      ? (obj.archetype as VehicleArchetypeId)
      : DEFAULT_LOADOUT.archetype;
  const finish =
    typeof obj.finish === 'string' && VALID_FINISHES.has(obj.finish as VehicleLoadout['finish'])
      ? (obj.finish as VehicleLoadout['finish'])
      : DEFAULT_LOADOUT.finish;
  const drivetrain =
    typeof obj.drivetrain === 'string' && VALID_DRIVETRAINS.has(obj.drivetrain as VehicleLoadout['drivetrain'])
      ? (obj.drivetrain as VehicleLoadout['drivetrain'])
      : DEFAULT_LOADOUT.drivetrain;
  const seatStyle =
    typeof obj.seatStyle === 'string' && VALID_SEATS.has(obj.seatStyle as VehicleLoadout['seatStyle'])
      ? (obj.seatStyle as VehicleLoadout['seatStyle'])
      : DEFAULT_LOADOUT.seatStyle;
  const mirrorStyle =
    typeof obj.mirrorStyle === 'string' && VALID_MIRRORS.has(obj.mirrorStyle as VehicleLoadout['mirrorStyle'])
      ? (obj.mirrorStyle as VehicleLoadout['mirrorStyle'])
      : DEFAULT_LOADOUT.mirrorStyle;

  const rawWheel = obj.wheelPuck && typeof obj.wheelPuck === 'object' ? (obj.wheelPuck as Record<string, unknown>) : {};
  const wheelPuck: VehicleLoadout['wheelPuck'] = {
    ...DEFAULT_LOADOUT.wheelPuck,
    ...(typeof rawWheel.preset === 'string' ? { preset: rawWheel.preset as VehicleLoadout['wheelPuck']['preset'] } : {}),
    sides: isFiniteNum(rawWheel.sides) ? Math.max(5, Math.min(24, Math.round(rawWheel.sides))) : DEFAULT_LOADOUT.wheelPuck.sides,
    radius: isFiniteNum(rawWheel.radius) ? Math.max(0.18, Math.min(0.8, rawWheel.radius)) : DEFAULT_LOADOUT.wheelPuck.radius,
    width: isFiniteNum(rawWheel.width) ? Math.max(0.1, Math.min(0.55, rawWheel.width)) : DEFAULT_LOADOUT.wheelPuck.width,
    rimRatio: isFiniteNum(rawWheel.rimRatio) ? Math.max(0.3, Math.min(0.85, rawWheel.rimRatio)) : DEFAULT_LOADOUT.wheelPuck.rimRatio,
    cullInnerBackface: typeof rawWheel.cullInnerBackface === 'boolean' ? rawWheel.cullInnerBackface : DEFAULT_LOADOUT.wheelPuck.cullInnerBackface,
  };

  return {
    archetype,
    finish,
    drivetrain,
    wheelPuck,
    wheelbaseScale: isFiniteNum(obj.wheelbaseScale) ? obj.wheelbaseScale : DEFAULT_LOADOUT.wheelbaseScale,
    trackScale: isFiniteNum(obj.trackScale) ? obj.trackScale : DEFAULT_LOADOUT.trackScale,
    rideHeightM: isFiniteNum(obj.rideHeightM) ? obj.rideHeightM : DEFAULT_LOADOUT.rideHeightM,
    suspensionTravelM: isFiniteNum(obj.suspensionTravelM) ? obj.suspensionTravelM : DEFAULT_LOADOUT.suspensionTravelM,
    dualExhaust: typeof obj.dualExhaust === 'boolean' ? obj.dualExhaust : DEFAULT_LOADOUT.dualExhaust,
    moonroof: typeof obj.moonroof === 'boolean' ? obj.moonroof : DEFAULT_LOADOUT.moonroof,
    fenderFlares: typeof obj.fenderFlares === 'boolean' ? obj.fenderFlares : DEFAULT_LOADOUT.fenderFlares,
    addThrusters: typeof obj.addThrusters === 'boolean' ? obj.addThrusters : DEFAULT_LOADOUT.addThrusters,
    thrusterThrustN: isFiniteNum(obj.thrusterThrustN) ? obj.thrusterThrustN : DEFAULT_LOADOUT.thrusterThrustN,
    seatStyle,
    mirrorStyle,
    ...(typeof obj.fourDoor === 'boolean' ? { fourDoor: obj.fourDoor } : {}),
    ...(typeof obj.bodyColorHex === 'string' && /^#?[0-9a-fA-F]{6}$/.test(obj.bodyColorHex)
      ? { bodyColorHex: obj.bodyColorHex }
      : {}),
    ...(obj.shape && typeof obj.shape === 'object' ? { shape: obj.shape as VehicleLoadout['shape'] } : {}),
    ...(Array.isArray(obj.customShapes) ? { customShapes: obj.customShapes as VehicleLoadout['customShapes'] } : { customShapes: [] }),
    ...(obj.tune && typeof obj.tune === 'object' ? { tune: obj.tune as VehicleLoadout['tune'] } : {}),
  };
}

function sanitizePartOffsets(raw: unknown): PartOffsetMap {
  if (!raw || typeof raw !== 'object') return {};
  const out: PartOffsetMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2])) {
      out[k] = [v[0], v[1], v[2]];
    }
  }
  return out;
}

export function createGarageProjectDocument(
  fields: Omit<GarageProjectDocumentV1, 'schemaVersion'>,
): GarageProjectDocumentV1 {
  return {
    schemaVersion: GARAGE_PROJECT_SCHEMA_VERSION,
    loadout: fields.loadout,
    partOffsets: fields.partOffsets,
    kolmoStyle: fields.kolmoStyle,
    forwardAxis: fields.forwardAxis,
    worldId: fields.worldId,
    gravityId: fields.gravityId,
    savedAt: fields.savedAt ?? new Date().toISOString(),
  };
}

export function serializeGarageProject(doc: Omit<GarageProjectDocumentV1, 'schemaVersion'> | GarageProjectDocumentV1): string {
  const normalized = createGarageProjectDocument(doc);
  return JSON.stringify(normalized, null, 2);
}

export function parseGarageProject(rawText: string): GarageProjectDocumentV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid garage project JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid garage project: expected JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== GARAGE_PROJECT_SCHEMA_VERSION) {
    throw new Error(`Unsupported garage project schemaVersion: ${String(obj.schemaVersion)}`);
  }
  const forwardAxis: ExportForwardAxis = obj.forwardAxis === '-Z' ? '-Z' : '+Z';
  const worldId: TestWorldId =
    typeof obj.worldId === 'string' && VALID_WORLDS.has(obj.worldId as TestWorldId)
      ? (obj.worldId as TestWorldId)
      : 'c12-city';
  const gravityId: TestPadGravityId =
    typeof obj.gravityId === 'string' && VALID_GRAVITIES.has(obj.gravityId as TestPadGravityId)
      ? (obj.gravityId as TestPadGravityId)
      : 'earth';

  return {
    schemaVersion: GARAGE_PROJECT_SCHEMA_VERSION,
    loadout: sanitizeLoadout(obj.loadout),
    partOffsets: sanitizePartOffsets(obj.partOffsets),
    kolmoStyle: Boolean(obj.kolmoStyle),
    forwardAxis,
    worldId,
    gravityId,
    ...(typeof obj.savedAt === 'string' ? { savedAt: obj.savedAt } : {}),
  };
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadSavedGarageProject(storage?: StorageLike | null): GarageProjectDocumentV1 | null {
  const store = resolveStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(GARAGE_PROJECT_STORAGE_KEY);
    if (!raw) return null;
    return parseGarageProject(raw);
  } catch {
    return null;
  }
}

export function saveGarageProject(
  doc: Omit<GarageProjectDocumentV1, 'schemaVersion'> | GarageProjectDocumentV1,
  storage?: StorageLike | null,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(GARAGE_PROJECT_STORAGE_KEY, serializeGarageProject(doc));
    return true;
  } catch {
    return false;
  }
}
