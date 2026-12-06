import {
  ARCHETYPE_SPECS,
  DEFAULT_LOADOUT,
  type ExportForwardAxis,
  type GarageMode,
  type PartOffsetMap,
  type VehicleArchetypeId,
  type VehicleLoadout,
} from './vehicleSpecs';
import type { TestPadGravityId, TestVehicleSource } from './testPadInput';
import type { TestWorldId } from '../worlds/speedway/worldMath';
import type { SerializedPaintSession } from './paintSegmenter';
import type { TraceShellState } from './shellTracer';
import { HULL_SHAPE_RANGES, type HullShapeSpec } from './indexedHull';

export const GARAGE_PROJECT_STORAGE_KEY = 'kolmo.garage.project.v1';
export const GARAGE_PROJECT_IDB_NAME = 'kolmo.garage.idb.v2';
export const GARAGE_PROJECT_IDB_STORE = 'projects';
export const GARAGE_PROJECT_IDB_RECORD_KEY = 'active';
export const GARAGE_PROJECT_SCHEMA_VERSION = 2 as const;
const LOCAL_STORAGE_MAX_BYTES = 3_500_000;

export interface SerializedNativeKhrCar {
  fileName: string;
  glbBase64: string;
}

export interface SerializedTraceProjectState {
  state: TraceShellState;
  stepIdx: number;
  wallThicknessCm: number;
}

export interface GarageProjectDocumentV2 {
  schemaVersion: 2;
  mode: GarageMode;
  testSource: TestVehicleSource;
  loadout: VehicleLoadout;
  partOffsets: PartOffsetMap;
  kolmoStyle: boolean;
  forwardAxis: ExportForwardAxis;
  worldId: TestWorldId;
  gravityId: TestPadGravityId;
  nativeKhrCar: SerializedNativeKhrCar | null;
  paintSession: SerializedPaintSession | null;
  traceState: SerializedTraceProjectState | null;
  savedAt?: string;
}

export type GarageProjectDocumentV1 = GarageProjectDocumentV2;

const VALID_MODES = new Set<GarageMode>(['build', 'trace', 'paint', 'test', 'evolve']);
const VALID_TEST_SOURCES = new Set<TestVehicleSource>(['procedural', 'imported', 'traced', 'native_khr']);
const VALID_WORLDS = new Set<TestWorldId>(['c12-city', 'pad', 'speedway', 'infield']);
const VALID_GRAVITIES = new Set<TestPadGravityId>(['earth', 'moon', 'mars', 'zero']);
const VALID_FINISHES = new Set<VehicleLoadout['finish']>(['cad-harlequin', 'factory-gloss', 'matte-primer', 'kolmo-flat']);
const VALID_DRIVETRAINS = new Set<VehicleLoadout['drivetrain']>(['rwd', 'fwd', 'awd']);
const VALID_SEATS = new Set<VehicleLoadout['seatStyle']>(['bucket', 'bench']);
const VALID_MIRRORS = new Set<VehicleLoadout['mirrorStyle']>(['stock', 'aero', 'tow']);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  if (typeof b64 !== 'string' || b64.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    throw new Error('Invalid base64 binary payload');
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function sanitizeLoadout(raw: unknown): VehicleLoadout {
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
    sides: isFiniteNum(rawWheel.sides) ? clamp(Math.round(rawWheel.sides), 5, 24) : DEFAULT_LOADOUT.wheelPuck.sides,
    radius: isFiniteNum(rawWheel.radius) ? clamp(rawWheel.radius, 0.18, 0.8) : DEFAULT_LOADOUT.wheelPuck.radius,
    width: isFiniteNum(rawWheel.width) ? clamp(rawWheel.width, 0.1, 0.55) : DEFAULT_LOADOUT.wheelPuck.width,
    rimRatio: isFiniteNum(rawWheel.rimRatio) ? clamp(rawWheel.rimRatio, 0.3, 0.85) : DEFAULT_LOADOUT.wheelPuck.rimRatio,
    cullInnerBackface: typeof rawWheel.cullInnerBackface === 'boolean' ? rawWheel.cullInnerBackface : DEFAULT_LOADOUT.wheelPuck.cullInnerBackface,
  };

  return {
    archetype,
    finish,
    drivetrain,
    wheelPuck,
    wheelbaseScale: isFiniteNum(obj.wheelbaseScale)
      ? clamp(obj.wheelbaseScale, 0.65, 1.55)
      : DEFAULT_LOADOUT.wheelbaseScale,
    trackScale: isFiniteNum(obj.trackScale)
      ? clamp(obj.trackScale, 0.70, 1.45)
      : DEFAULT_LOADOUT.trackScale,
    rideHeightM: isFiniteNum(obj.rideHeightM)
      ? clamp(obj.rideHeightM, -0.15, 0.85)
      : DEFAULT_LOADOUT.rideHeightM,
    suspensionTravelM: isFiniteNum(obj.suspensionTravelM)
      ? clamp(obj.suspensionTravelM, 0.05, 0.65)
      : DEFAULT_LOADOUT.suspensionTravelM,
    dualExhaust: typeof obj.dualExhaust === 'boolean' ? obj.dualExhaust : DEFAULT_LOADOUT.dualExhaust,
    moonroof: typeof obj.moonroof === 'boolean' ? obj.moonroof : DEFAULT_LOADOUT.moonroof,
    fenderFlares: typeof obj.fenderFlares === 'boolean' ? obj.fenderFlares : DEFAULT_LOADOUT.fenderFlares,
    addThrusters: typeof obj.addThrusters === 'boolean' ? obj.addThrusters : DEFAULT_LOADOUT.addThrusters,
    thrusterThrustN: isFiniteNum(obj.thrusterThrustN)
      ? clamp(obj.thrusterThrustN, 0, 150000)
      : DEFAULT_LOADOUT.thrusterThrustN,
    seatStyle,
    mirrorStyle,
    hullLod: isFiniteNum(obj.hullLod)
      ? (clamp(Math.round(obj.hullLod), 1, 4) as 1 | 2 | 3 | 4)
      : (DEFAULT_LOADOUT.hullLod ?? 1),
    ...(obj.hullShape && typeof obj.hullShape === 'object'
      ? {
          hullShape: Object.fromEntries(
            (Object.keys(HULL_SHAPE_RANGES) as (keyof HullShapeSpec)[])
              .filter((k) => isFiniteNum((obj.hullShape as Record<string, unknown>)[k]))
              .map((k) => {
                const [lo, hi] = HULL_SHAPE_RANGES[k];
                return [k, clamp((obj.hullShape as Record<string, number>)[k], lo, hi)];
              }),
          ) as Partial<HullShapeSpec>,
        }
      : {}),
    ...(typeof obj.fourDoor === 'boolean' ? { fourDoor: obj.fourDoor } : {}),
    ...(typeof obj.bodyColorHex === 'string' && /^#?[0-9a-fA-F]{6}$/.test(obj.bodyColorHex)
      ? { bodyColorHex: obj.bodyColorHex }
      : {}),
    ...(obj.shape && typeof obj.shape === 'object' ? { shape: obj.shape as VehicleLoadout['shape'] } : {}),
    ...(Array.isArray(obj.customShapes) ? { customShapes: obj.customShapes as VehicleLoadout['customShapes'] } : { customShapes: [] }),
    ...(obj.tune && typeof obj.tune === 'object' ? { tune: obj.tune as VehicleLoadout['tune'] } : {}),
  };
}

export function sanitizePartOffsets(raw: unknown): PartOffsetMap {
  if (!raw || typeof raw !== 'object') return {};
  const out: PartOffsetMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v) && v.length === 3 && isFiniteNum(v[0]) && isFiniteNum(v[1]) && isFiniteNum(v[2])) {
      out[k] = [clamp(v[0], -2.5, 2.5), clamp(v[1], -2.5, 2.5), clamp(v[2], -2.5, 2.5)];
    }
  }
  return out;
}

function validateNativeKhrCar(raw: unknown): SerializedNativeKhrCar | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') throw new Error('Invalid nativeKhrCar object');
  const obj = raw as Record<string, unknown>;
  if (typeof obj.fileName !== 'string' || !obj.fileName.trim()) {
    throw new Error('Invalid nativeKhrCar.fileName');
  }
  if (typeof obj.glbBase64 !== 'string' || obj.glbBase64.length === 0) {
    throw new Error('Invalid nativeKhrCar.glbBase64');
  }
  base64ToArrayBuffer(obj.glbBase64);
  return { fileName: obj.fileName, glbBase64: obj.glbBase64 };
}

function validatePaintSession(raw: unknown): SerializedPaintSession | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') throw new Error('Invalid paintSession object');
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.positionsBase64 !== 'string' ||
    typeof obj.normalsBase64 !== 'string' ||
    typeof obj.smoothNormalsBase64 !== 'string' ||
    typeof obj.facePartIdsBase64 !== 'string' ||
    typeof obj.triMatIdsBase64 !== 'string' ||
    !Array.isArray(obj.parts) ||
    !isFiniteNum(obj.triCount) ||
    obj.triCount <= 0
  ) {
    throw new Error('Invalid paintSession fields');
  }
  return obj as unknown as SerializedPaintSession;
}

function validateTraceState(raw: unknown): SerializedTraceProjectState | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object') throw new Error('Invalid traceState object');
  const obj = raw as Record<string, unknown>;
  const st = obj.state as Record<string, unknown> | undefined;
  if (!st || !Array.isArray(st.vertices) || !Array.isArray(st.panels) || !Array.isArray(st.draftVertexIds)) {
    throw new Error('Invalid traceState.state structure');
  }
  for (const v of st.vertices as Record<string, unknown>[]) {
    if (
      !v ||
      !isFiniteNum(v.id) ||
      !Array.isArray(v.pos) ||
      v.pos.length !== 3 ||
      !v.pos.every(isFiniteNum) ||
      !Array.isArray(v.normal) ||
      v.normal.length !== 3 ||
      !v.normal.every(isFiniteNum)
    ) {
      throw new Error('Invalid traceState vertex');
    }
  }
  const wallThicknessCm = isFiniteNum(obj.wallThicknessCm) ? clamp(obj.wallThicknessCm, 1, 20) : 4;
  const stepIdx = isFiniteNum(obj.stepIdx) ? Math.max(0, Math.round(obj.stepIdx)) : 0;
  return {
    state: st as unknown as TraceShellState,
    stepIdx,
    wallThicknessCm,
  };
}

export type GarageProjectDocumentInput = Omit<
  GarageProjectDocumentV2,
  'schemaVersion' | 'mode' | 'testSource' | 'nativeKhrCar' | 'paintSession' | 'traceState'
> &
  Partial<Pick<GarageProjectDocumentV2, 'mode' | 'testSource' | 'nativeKhrCar' | 'paintSession' | 'traceState'>>;

export function createGarageProjectDocument(fields: GarageProjectDocumentInput): GarageProjectDocumentV2 {
  return {
    schemaVersion: GARAGE_PROJECT_SCHEMA_VERSION,
    mode: fields.mode ?? 'build',
    testSource: fields.testSource ?? 'procedural',
    loadout: sanitizeLoadout(fields.loadout),
    partOffsets: sanitizePartOffsets(fields.partOffsets),
    kolmoStyle: Boolean(fields.kolmoStyle),
    forwardAxis: fields.forwardAxis === '-Z' ? '-Z' : '+Z',
    worldId: VALID_WORLDS.has(fields.worldId) ? fields.worldId : 'c12-city',
    gravityId: VALID_GRAVITIES.has(fields.gravityId) ? fields.gravityId : 'earth',
    nativeKhrCar: fields.nativeKhrCar ?? null,
    paintSession: fields.paintSession ?? null,
    traceState: fields.traceState ?? null,
    savedAt: fields.savedAt ?? new Date().toISOString(),
  };
}

export function serializeGarageProject(doc: GarageProjectDocumentInput | GarageProjectDocumentV2): string {
  const normalized = createGarageProjectDocument(doc);
  return JSON.stringify(normalized, null, 2);
}

export interface ParsedGarageProjectResult {
  document: GarageProjectDocumentV2;
  migratedFromV1: boolean;
  warnings: string[];
}

function collectLoadoutClampWarnings(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const warnings: string[] = [];
  const checkRange = (key: string, min: number, max: number) => {
    const v = obj[key];
    if (isFiniteNum(v) && (v < min || v > max)) {
      warnings.push(`loadout.${key} (${v}) clamped to [${min}, ${max}]`);
    }
  };
  checkRange('wheelbaseScale', 0.65, 1.55);
  checkRange('trackScale', 0.7, 1.45);
  checkRange('rideHeightM', -0.15, 0.85);
  checkRange('suspensionTravelM', 0.05, 0.65);
  checkRange('thrusterThrustN', 0, 150000);
  return warnings;
}

export function parseGarageProjectWithWarnings(rawText: string): ParsedGarageProjectResult {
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
  const warnings = collectLoadoutClampWarnings(obj.loadout);
  const document = parseGarageProject(rawText);
  return {
    document,
    migratedFromV1: obj.schemaVersion === 1,
    warnings,
  };
}

export function parseGarageProject(rawText: string): GarageProjectDocumentV2 {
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
  if (obj.schemaVersion !== 1 && obj.schemaVersion !== GARAGE_PROJECT_SCHEMA_VERSION) {
    throw new Error(`Unsupported garage project schemaVersion: ${String(obj.schemaVersion)}`);
  }

  const mode: GarageMode =
    typeof obj.mode === 'string' && VALID_MODES.has(obj.mode as GarageMode) ? (obj.mode as GarageMode) : 'build';
  const testSource: TestVehicleSource =
    typeof obj.testSource === 'string' && VALID_TEST_SOURCES.has(obj.testSource as TestVehicleSource)
      ? (obj.testSource as TestVehicleSource)
      : 'procedural';
  const forwardAxis: ExportForwardAxis = obj.forwardAxis === '-Z' ? '-Z' : '+Z';
  const worldId: TestWorldId =
    typeof obj.worldId === 'string' && VALID_WORLDS.has(obj.worldId as TestWorldId)
      ? (obj.worldId as TestWorldId)
      : 'c12-city';
  const gravityId: TestPadGravityId =
    typeof obj.gravityId === 'string' && VALID_GRAVITIES.has(obj.gravityId as TestPadGravityId)
      ? (obj.gravityId as TestPadGravityId)
      : 'earth';

  const isV2 = obj.schemaVersion === 2;
  return {
    schemaVersion: GARAGE_PROJECT_SCHEMA_VERSION,
    mode: isV2 ? mode : 'build',
    testSource: isV2 ? testSource : 'procedural',
    loadout: sanitizeLoadout(obj.loadout),
    partOffsets: sanitizePartOffsets(obj.partOffsets),
    kolmoStyle: Boolean(obj.kolmoStyle),
    forwardAxis,
    worldId,
    gravityId,
    nativeKhrCar: isV2 ? validateNativeKhrCar(obj.nativeKhrCar) : null,
    paintSession: isV2 ? validatePaintSession(obj.paintSession) : null,
    traceState: isV2 ? validateTraceState(obj.traceState) : null,
    ...(typeof obj.savedAt === 'string' ? { savedAt: obj.savedAt } : {}),
  };
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export interface SaveProjectResult {
  ok: boolean;
  reason?: string;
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

export function loadSavedGarageProject(storage?: StorageLike | null): GarageProjectDocumentV2 | null {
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
  doc: GarageProjectDocumentInput | GarageProjectDocumentV2,
  storage?: StorageLike | null,
): boolean {
  return saveGarageProjectWithResult(doc, storage).ok;
}

export function saveGarageProjectWithResult(
  doc: GarageProjectDocumentInput | GarageProjectDocumentV2,
  storage?: StorageLike | null,
): SaveProjectResult {
  const store = resolveStorage(storage);
  if (!store) return { ok: false, reason: 'localStorage unavailable' };
  const serialized = serializeGarageProject(doc);
  if (serialized.length > LOCAL_STORAGE_MAX_BYTES) {
    return { ok: false, reason: `Project exceeds localStorage cap (${Math.round(serialized.length / 1024)} KB)` };
  }
  try {
    store.setItem(GARAGE_PROJECT_STORAGE_KEY, serialized);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function openProjectIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(GARAGE_PROJECT_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GARAGE_PROJECT_IDB_STORE)) {
        db.createObjectStore(GARAGE_PROJECT_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open garage IndexedDB'));
  });
}

export async function saveGarageProjectIdb(
  doc: GarageProjectDocumentInput | GarageProjectDocumentV2,
  storage?: StorageLike | null,
): Promise<SaveProjectResult> {
  const serialized = serializeGarageProject(doc);
  let idbOk = false;
  let idbReason: string | undefined;

  try {
    const db = await openProjectIdb();
    if (db) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(GARAGE_PROJECT_IDB_STORE, 'readwrite');
        const store = tx.objectStore(GARAGE_PROJECT_IDB_STORE);
        store.put(serialized, GARAGE_PROJECT_IDB_RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      });
      db.close();
      idbOk = true;
    }
  } catch (err) {
    idbReason = err instanceof Error ? err.message : String(err);
  }

  // Mirror to localStorage only when under 3.5 MB; never truncate or overwrite existing data on failure.
  if (serialized.length <= LOCAL_STORAGE_MAX_BYTES) {
    const lsRes = saveGarageProjectWithResult(doc, storage);
    if (idbOk || lsRes.ok) return { ok: true };
    return { ok: false, reason: idbReason ?? lsRes.reason };
  }

  if (idbOk) return { ok: true };
  return {
    ok: false,
    reason: idbReason ?? `IndexedDB unavailable and project (${Math.round(serialized.length / 1024)} KB) exceeds localStorage cap`,
  };
}

export async function loadSavedGarageProjectAsync(
  storage?: StorageLike | null,
): Promise<GarageProjectDocumentV2 | null> {
  try {
    const db = await openProjectIdb();
    if (db) {
      const raw = await new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(GARAGE_PROJECT_IDB_STORE, 'readonly');
        const store = tx.objectStore(GARAGE_PROJECT_IDB_STORE);
        const req = store.get(GARAGE_PROJECT_IDB_RECORD_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
      });
      db.close();
      if (raw) return parseGarageProject(raw);
    }
  } catch {
    // Fall back to localStorage cleanly
  }
  return loadSavedGarageProject(storage);
}
