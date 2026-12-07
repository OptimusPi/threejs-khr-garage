import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { signal, type Signal } from '@preact/signals-core';
import { CuboidCollider, CylinderCollider, RigidBody, TrimeshCollider, type RapierRigidBody } from '@react-three/rapier';
import type { EcctrlVehicleHandle } from '@pinkaphant/ecctrl/vehicle';
import {
  KHR_TRIMESH_FLAGS,
  cloneKhrBundle,
  disposeKhrBundle,
  type KhrAssetBundle,
} from '@khr3/core';
import { PhysicsWorld } from '@khr3/core/react';
import { KhrVehicle, type KhrVehicleJointsHandle } from '@khr3/core/vehicle';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { extractWorldTrimesh, type BakedTrimeshSlice } from '../worlds/speedway/SpeedwayWorld';
import {
  createEvoFollowCameraState,
  stepEvoFollowCamera,
  type EvoFollowSlot,
} from '../engine/cameraMath';
import {
  aggregateRoundResults,
  createCarAutopilotState,
  finalizeCarResult,
  stepCarAutopilot,
  type CarAutopilotState,
  type CarKinematicsPose,
} from '../engine/evoAutopilot';
import {
  EVO_STREAM_CHUNK_M,
  buildCourseRangeThreeGroups,
  createCourseData,
  evalDrawbridgeAngleRad,
  resolveCourseSpawnPose,
  resolveRoundGridSlot,
  type CourseData,
  type CourseSpawnPose,
  type DrawbridgeSpec,
  type RoundGridAssignment,
} from '../engine/evoCourse';
import {
  EVO_ROUNDS_PER_GEN,
  WORLD_COLLISION_GROUPS,
  type CarEvalResult,
  type DecodedPoseFrame,
} from '../engine/evoProtocol';
import { disposeRigBundle, rigToKhrBundle } from '../engine/rigBundle';
import { buildProceduralVehicle } from '../engine/vehicleBuilder';
import {
  formatKolmogorovGene,
  parseKolmogorovGene,
  unpackKolmogorovGene,
} from '../engine/vehicleBlueprint';
import { CAR_AMPHIBIOUS_WATER_CONFIG, stepVehicleWaterAndThrusters } from '../engine/waterPhysics';
import { KolmoStyle } from './KolmoStyle';

interface CachedTemplateEntry {
  bundle: KhrAssetBundle;
  thrusterParentByName: ReadonlyMap<string, string | undefined>;
  hullHalfHeightM: number;
  refCount: number;
}

const MAX_TEMPLATE_CACHE = 96;
const templateCache = new Map<number, CachedTemplateEntry>();

function retainTemplate(gene: number): void {
  const entry = templateCache.get(gene);
  if (entry) entry.refCount += 1;
}

function releaseTemplate(gene: number): void {
  const entry = templateCache.get(gene);
  if (entry) entry.refCount = Math.max(0, entry.refCount - 1);
}

function getOrCompileGeneTemplate(gene: number): CachedTemplateEntry {
  const u = gene;
  const existing = templateCache.get(u);
  if (existing) {
    templateCache.delete(u);
    templateCache.set(u, existing);
    return existing;
  }
  const rig = buildProceduralVehicle(unpackKolmogorovGene(u));
  const thrusterParentByName = new Map<string, string | undefined>(
    rig.thrusters.map((t) => [t.name, t.parentJointNode]),
  );
  const hullHalfHeightM = Math.max(0.32, rig.chassisBoxSize[1] * 0.5);
  const bundle = rigToKhrBundle(rig, true);
  const entry: CachedTemplateEntry = { bundle, thrusterParentByName, hullHalfHeightM, refCount: 0 };
  templateCache.set(u, entry);
  if (templateCache.size > MAX_TEMPLATE_CACHE) {
    for (const [key, cand] of templateCache) {
      if (key !== u && cand.refCount === 0) {
        templateCache.delete(key);
        disposeRigBundle(cand.bundle);
        if (templateCache.size <= MAX_TEMPLATE_CACHE) break;
      }
    }
  }
  return entry;
}

export interface EvolutionHudRefs {
  headerRef: React.RefObject<HTMLSpanElement | null>;
  leaderRef: React.RefObject<HTMLSpanElement | null>;
  standingsRef: React.RefObject<HTMLDivElement | null>;
}

export interface EvolutionSceneLayerProps {
  courseSeed: number;
  generation: number;
  genes: readonly string[];
  paused: boolean;
  timeScale: number;
  followSlot: EvoFollowSlot;
  onFollowSlotChange?: (next: EvoFollowSlot) => void;
  skipHeatNonce: number;
  breedNowNonce?: number;
  telemetryRef: React.RefObject<HTMLSpanElement | null>;
  hudRefs?: EvolutionHudRefs;
  poseFrameRef?: React.RefObject<DecodedPoseFrame | null>;
  kolmoStyle?: boolean;
  onHeatComplete: (generation: number, results: CarEvalResult[]) => void;
}

interface CompiledSlotTemplate {
  slot: number;
  gene: number;
  geneHex: string;
  template: KhrAssetBundle;
  hasBoosters: boolean;
  totalJoints: number;
  hullHalfHeightM: number;
  thrusterParentByName: ReadonlyMap<string, string | undefined>;
}

interface PreparedSlot extends CompiledSlotTemplate {
  grid: RoundGridAssignment;
  spawn: CourseSpawnPose;
}

interface SlotRuntime {
  slot: number;
  gene: number;
  geneHex: string;
  gridBadge: string;
  hasBoosters: boolean;
  hullHalfHeightM: number;
  thrusterParentByName: ReadonlyMap<string, string | undefined>;
  vehicle: EcctrlVehicleHandle | null;
  joints: KhrVehicleJointsHandle | null;
  autopilot: CarAutopilotState;
  lastSpeed: number;
  priorDistSumM: number;
  priorRounds: number;
}

const _xAxis = new THREE.Vector3(1, 0, 0);
const _southBaseQ = new THREE.Quaternion();
const _northBaseQ = new THREE.Quaternion();
const _pitchQ = new THREE.Quaternion();
const _leafOutQ = new THREE.Quaternion();

function BasculeDrawbridgePair({
  spec,
  elapsedSRef,
}: {
  spec: DrawbridgeSpec;
  elapsedSRef: React.RefObject<number>;
}) {
  const southBodyRef = useRef<RapierRigidBody | null>(null);
  const northBodyRef = useRef<RapierRigidBody | null>(null);

  useFrame(() => {
    const angle = evalDrawbridgeAngleRad(elapsedSRef.current, spec.phaseOffsetS, spec.maxOpenRad);
    if (southBodyRef.current) {
      _southBaseQ.set(...spec.southBaseQuat);
      _pitchQ.setFromAxisAngle(_xAxis, -angle);
      _leafOutQ.copy(_southBaseQ).multiply(_pitchQ);
      southBodyRef.current.setNextKinematicRotation(_leafOutQ);
    }
    if (northBodyRef.current) {
      _northBaseQ.set(...spec.northBaseQuat);
      _pitchQ.setFromAxisAngle(_xAxis, angle);
      _leafOutQ.copy(_northBaseQ).multiply(_pitchQ);
      northBodyRef.current.setNextKinematicRotation(_leafOutQ);
    }
  });

  const halfL = spec.leafLengthM * 0.5;
  const halfW = spec.widthM * 0.5;
  const halfT = spec.thicknessM * 0.5;

  return (
    <>
      <RigidBody
        ref={southBodyRef}
        type="kinematicPosition"
        colliders={false}
        position={spec.southHingePos}
        quaternion={spec.southBaseQuat}
        collisionGroups={WORLD_COLLISION_GROUPS}
        solverGroups={WORLD_COLLISION_GROUPS}
        friction={1.1}
        restitution={0.05}
      >
        <CuboidCollider args={[halfW, halfT, halfL]} position={[0, -halfT, halfL]} />
        <mesh position={[0, -halfT, halfL]} castShadow receiveShadow>
          <boxGeometry args={[spec.widthM, spec.thicknessM, spec.leafLengthM]} />
          <meshStandardMaterial color="#f59e0b" roughness={0.55} metalness={0.35} />
        </mesh>
      </RigidBody>
      <RigidBody
        ref={northBodyRef}
        type="kinematicPosition"
        colliders={false}
        position={spec.northHingePos}
        quaternion={spec.northBaseQuat}
        collisionGroups={WORLD_COLLISION_GROUPS}
        solverGroups={WORLD_COLLISION_GROUPS}
        friction={1.1}
        restitution={0.05}
      >
        <CuboidCollider args={[halfW, halfT, halfL]} position={[0, -halfT, -halfL]} />
        <mesh position={[0, -halfT, -halfL]} castShadow receiveShadow>
          <boxGeometry args={[spec.widthM, spec.thicknessM, spec.leafLengthM]} />
          <meshStandardMaterial color="#f59e0b" roughness={0.55} metalness={0.35} />
        </mesh>
      </RigidBody>
    </>
  );
}

/**
 * Single 150m streamed chunk in the O(1) modulo-K ring buffer.
 * Only rebuilds when its assigned `chunkIdx` advances across the ring horizon.
 */
function EvolutionStreamChunk({
  course,
  chunkIdx,
  elapsedSRef,
}: {
  course: CourseData;
  chunkIdx: number;
  elapsedSRef: React.RefObject<number>;
}) {
  const sStart = chunkIdx * EVO_STREAM_CHUNK_M;
  const sEnd = sStart + EVO_STREAM_CHUNK_M;

  const { groups, trimeshes, bollards, cityColliders, drawbridges } = useMemo(() => {
    const built = buildCourseRangeThreeGroups(course, sStart, sEnd);
    built.road.updateMatrixWorld(true);
    built.terrain.updateMatrixWorld(true);
    const slices: BakedTrimeshSlice[] = [];
    let idx = 0;
    for (const root of [built.road, built.terrain]) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const slice = extractWorldTrimesh(obj, `evo_tri_${chunkIdx}_${idx++}`);
          if (slice) slices.push(slice);
        }
      });
    }
    return {
      groups: built,
      trimeshes: slices,
      bollards: course.bollardsInRange(sStart, sEnd),
      cityColliders: course.cityCollidersInRange(sStart, sEnd),
      drawbridges: course
        .drawbridgesInRange(sStart, sEnd)
        .filter((db) => db.lipS >= sStart && db.lipS < sEnd),
    };
  }, [course, chunkIdx, sStart, sEnd]);

  useEffect(() => () => groups.dispose(), [groups]);

  return (
    <>
      <RigidBody
        type="fixed"
        colliders={false}
        collisionGroups={WORLD_COLLISION_GROUPS}
        solverGroups={WORLD_COLLISION_GROUPS}
        friction={1.05}
        restitution={0.08}
      >
        {trimeshes.map((s) => (
          <TrimeshCollider
            key={s.key}
            args={[s.vertices, s.indices, KHR_TRIMESH_FLAGS] as unknown as [Float32Array, Uint32Array]}
          />
        ))}
        <primitive object={groups.road} dispose={null} />
        {groups.terrain.children.length > 0 && <primitive object={groups.terrain} dispose={null} />}
      </RigidBody>
      {(bollards.length > 0 || cityColliders.length > 0) && (
        <RigidBody
          type="fixed"
          colliders={false}
          collisionGroups={WORLD_COLLISION_GROUPS}
          solverGroups={WORLD_COLLISION_GROUPS}
          friction={0.6}
          restitution={0.25}
        >
          {bollards.map((b, idx) => (
            <CylinderCollider
              key={idx}
              args={[b.height * 0.5, b.radius]}
              position={b.center}
              quaternion={b.quaternion}
            />
          ))}
          {cityColliders.map((cb, idx) => (
            <CuboidCollider
              key={`city_${idx}`}
              args={cb.halfExtents}
              position={cb.center}
              quaternion={cb.quaternion}
            />
          ))}
          <primitive object={groups.bollards} dispose={null} />
        </RigidBody>
      )}
      {drawbridges.map((db) => (
        <BasculeDrawbridgePair key={db.id} spec={db} elapsedSRef={elapsedSRef} />
      ))}
      <primitive object={groups.decor} dispose={null} />
    </>
  );
}

const EVO_RING_WINDOW_CHUNKS = 7; // 7 * 150m = 1050m sliding window in O(1) modulo-7 slots

function EndlessEvolutionStreamWorld({
  course,
  anchorChunkSig,
  elapsedSRef,
}: {
  course: CourseData;
  anchorChunkSig: Signal<number>;
  elapsedSRef: React.RefObject<number>;
}) {
  const subscribeAnchor = useCallback(
    (onStoreChange: () => void) => {
      let queued = false;
      return anchorChunkSig.subscribe(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          onStoreChange();
        });
      });
    },
    [anchorChunkSig],
  );
  const anchorChunk = useSyncExternalStore(subscribeAnchor, () => anchorChunkSig.peek());
  const slotAssignments = useMemo(() => {
    const slots = new Array<number>(EVO_RING_WINDOW_CHUNKS).fill(0);
    for (let k = 0; k < EVO_RING_WINDOW_CHUNKS; k++) {
      const cIdx = anchorChunk + k;
      const ringSlot = ((cIdx % EVO_RING_WINDOW_CHUNKS) + EVO_RING_WINDOW_CHUNKS) % EVO_RING_WINDOW_CHUNKS;
      slots[ringSlot] = cIdx;
    }
    return slots;
  }, [anchorChunk]);

  return (
    <>
      {slotAssignments.map((cIdx, ringSlot) => (
        <EvolutionStreamChunk
          key={`ring_${ringSlot}_${cIdx}`}
          course={course}
          chunkIdx={cIdx}
          elapsedSRef={elapsedSRef}
        />
      ))}
    </>
  );
}

function CollidingVehicleSlot({
  prepared,
  kolmoStyle = false,
  registerSlot,
}: {
  prepared: PreparedSlot;
  kolmoStyle?: boolean;
  registerSlot: (
    slot: number,
    v: EcctrlVehicleHandle | null,
    j: KhrVehicleJointsHandle | null,
  ) => void;
}) {
  const bundle = useMemo(() => cloneKhrBundle(prepared.template), [prepared.template]);
  const mountedRef = useRef<KhrAssetBundle | null>(null);

  useEffect(() => {
    retainTemplate(prepared.gene);
    mountedRef.current = bundle;
    return () => {
      if (mountedRef.current === bundle) mountedRef.current = null;
      queueMicrotask(() => {
        if (mountedRef.current !== bundle) {
          disposeKhrBundle(bundle);
          releaseTemplate(prepared.gene);
        }
      });
    };
  }, [bundle, prepared.gene]);

  const vRef = useRef<EcctrlVehicleHandle | null>(null);
  const jRef = useRef<KhrVehicleJointsHandle | null>(null);

  useEffect(() => {
    registerSlot(prepared.slot, vRef.current, jRef.current);
    return () => registerSlot(prepared.slot, null, null);
  }, [prepared.slot, registerSlot, bundle]);

  const setVehicleRef = useCallback(
    (h: EcctrlVehicleHandle | null) => {
      vRef.current = h;
      registerSlot(prepared.slot, h, jRef.current);
    },
    [prepared.slot, registerSlot],
  );

  const setJointsRef = useCallback(
    (h: KhrVehicleJointsHandle | null) => {
      jRef.current = h;
      registerSlot(prepared.slot, vRef.current, h);
    },
    [prepared.slot, registerSlot],
  );

  return (
    <>
      <KolmoStyle root={bundle.scene} enabled={kolmoStyle} />
      <KhrVehicle
        ref={setVehicleRef}
        jointsRef={setJointsRef}
        bundle={bundle}
        position={prepared.spawn.position}
        rotation={prepared.spawn.rotation}
        waterConfig={CAR_AMPHIBIOUS_WATER_CONFIG}
      />
    </>
  );
}

const _sortScratch: SlotRuntime[] = [];
const _poseScratch: CarKinematicsPose = {
  x: 0,
  y: 0,
  z: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  qw: 1,
  vx: 0,
  vy: 0,
  vz: 0,
};

function countIntactJoints(j: KhrVehicleJointsHandle | null, fallback: number): number {
  if (!j) return fallback;
  const names = j.jointNames;
  let intact = 0;
  for (let i = 0; i < names.length; i++) {
    if (!j.getJointRuntime(names[i]!)?.detached) intact += 1;
  }
  return intact;
}

function runningMeanDistM(rt: SlotRuntime): number {
  return (rt.priorDistSumM + rt.autopilot.maxDistM) / (rt.priorRounds + 1);
}

function updateStandingsDom(container: HTMLDivElement, sorted: readonly SlotRuntime[], count: number): void {
  if (container.firstChild && !(container.firstChild instanceof HTMLDivElement)) {
    container.textContent = '';
  }
  while (container.children.length < count) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-1.5 text-[10px] font-mono tabular-nums';
    const left = document.createElement('span');
    const right = document.createElement('span');
    row.append(left, right);
    container.appendChild(row);
  }
  for (let i = 0; i < container.children.length; i++) {
    const row = container.children[i] as HTMLDivElement;
    if (i >= count) {
      row.style.display = 'none';
      continue;
    }
    row.style.display = '';
    const r = sorted[i]!;
    const left = row.firstElementChild as HTMLSpanElement;
    const right = row.lastElementChild as HTMLSpanElement;
    left.className = r.autopilot.terminated
      ? 'text-[var(--ink-muted)] truncate'
      : 'text-[var(--ink-primary)] truncate';
    left.textContent = `#${r.slot + 1} ${r.gridBadge} ${r.geneHex}`;
    right.className =
      r.autopilot.terminated
        ? 'text-[var(--ink-muted)] shrink-0'
        : 'text-[var(--accent-signal)] shrink-0';
    const meanStr = r.priorRounds > 0 ? ` · μ${runningMeanDistM(r).toFixed(0)}m` : '';
    right.textContent = `${r.autopilot.maxDistM.toFixed(1)}m${meanStr}`;
  }
}

function EvolutionRoundSim({
  course,
  generation,
  roundIndex,
  totalRounds,
  priorRounds,
  preparedSlots,
  paused,
  timeScaleRef,
  followSlot,
  onFollowSlotChange,
  skipHeatNonce,
  breedNowNonce,
  telemetryRef,
  hudRefs,
  kolmoStyle = false,
  onRoundComplete,
}: {
  course: CourseData;
  generation: number;
  roundIndex: number;
  totalRounds: number;
  priorRounds: readonly (readonly CarEvalResult[])[];
  preparedSlots: readonly PreparedSlot[];
  paused: boolean;
  timeScaleRef: React.RefObject<number>;
  followSlot: EvoFollowSlot;
  onFollowSlotChange?: (next: EvoFollowSlot) => void;
  skipHeatNonce: number;
  breedNowNonce: number;
  telemetryRef: React.RefObject<HTMLSpanElement | null>;
  hudRefs?: EvolutionHudRefs;
  kolmoStyle?: boolean;
  onRoundComplete: (roundIdx: number, results: CarEvalResult[], forceBreed: boolean) => void;
}) {
  const { camera, controls } = useThree();
  const runtimesRef = useRef<SlotRuntime[]>([]);
  const sealedRoundRef = useRef(false);
  const hudClockRef = useRef(0);
  const elapsedSRef = useRef(0);
  const anchorChunkSig = useMemo(() => signal(0), []);
  const anchorChunkRef = useRef(0);
  const camStateRef = useRef(createEvoFollowCameraState(followSlot));
  const followSlotRef = useRef(followSlot);
  followSlotRef.current = followSlot;
  const onFollowSlotChangeRef = useRef(onFollowSlotChange);
  onFollowSlotChangeRef.current = onFollowSlotChange;
  const onRoundCompleteRef = useRef(onRoundComplete);
  onRoundCompleteRef.current = onRoundComplete;

  useMemo(() => {
    sealedRoundRef.current = false;
    elapsedSRef.current = 0;
    anchorChunkRef.current = 0;
    camStateRef.current.initialized = false;
    camStateRef.current.hasSyncedTarget = false;
    runtimesRef.current = preparedSlots.map((p) => {
      let priorDistSumM = 0;
      for (let r = 0; r < priorRounds.length; r++) {
        priorDistSumM += priorRounds[r]?.[p.slot]?.maxDistM ?? 0;
      }
      return {
        slot: p.slot,
        gene: p.gene,
        geneHex: p.geneHex,
        gridBadge: p.grid.badge,
        hasBoosters: p.hasBoosters,
        hullHalfHeightM: p.hullHalfHeightM,
        thrusterParentByName: p.thrusterParentByName,
        vehicle: null,
        joints: null,
        autopilot: createCarAutopilotState(
          p.slot,
          p.gene,
          p.totalJoints,
          p.grid.spawnS,
          p.grid.lateralOffsetM,
        ),
        lastSpeed: 0,
        priorDistSumM,
        priorRounds: priorRounds.length,
      };
    });
  }, [preparedSlots, priorRounds]);

  useEffect(() => {
    anchorChunkSig.value = 0;
  }, [preparedSlots, anchorChunkSig]);

  const registerSlot = useCallback(
    (
      slot: number,
      v: EcctrlVehicleHandle | null,
      j: KhrVehicleJointsHandle | null,
    ) => {
      const rt = runtimesRef.current[slot];
      if (!rt) return;
      rt.vehicle = v;
      rt.joints = j;
    },
    [],
  );

  const syncCamera = useCallback(
    (dt: number) => {
      const runtimes = runtimesRef.current;
      const orbit = controls as OrbitControlsImpl | null;
      const curFollow = followSlotRef.current;
      if (runtimes.length === 0) {
        orbit?.update();
        return;
      }
      let bestRt: SlotRuntime = runtimes[0]!;
      for (let i = 1; i < runtimes.length; i++) {
        if (runtimes[i]!.autopilot.maxDistM > bestRt.autopilot.maxDistM) {
          bestRt = runtimes[i]!;
        }
      }
      const targetRt =
        typeof curFollow === 'number' && curFollow >= 0 && curFollow < runtimes.length
          ? runtimes[curFollow]!
          : bestRt;
      const targetPos = targetRt.vehicle?.currPos ?? bestRt.vehicle?.currPos ?? null;
      const res = stepEvoFollowCamera(camStateRef.current, curFollow, targetPos, camera, orbit, dt);
      if (res.unlockedNow) {
        followSlotRef.current = null;
        onFollowSlotChangeRef.current?.(null);
      }
    },
    [camera, controls],
  );

  const sealCurrentRound = useCallback(
    (forceBreed: boolean) => {
      if (sealedRoundRef.current) return;
      const runtimes = runtimesRef.current;
      if (runtimes.length === 0) return;
      sealedRoundRef.current = true;
      const results = runtimes.map((rt) =>
        finalizeCarResult(rt.autopilot, countIntactJoints(rt.joints, rt.autopilot.totalJoints)),
      );
      onRoundCompleteRef.current(roundIndex, results, forceBreed);
    },
    [roundIndex],
  );

  const prevSkipRef = useRef(skipHeatNonce);
  useEffect(() => {
    if (skipHeatNonce === prevSkipRef.current) return;
    prevSkipRef.current = skipHeatNonce;
    sealCurrentRound(false);
  }, [skipHeatNonce, sealCurrentRound]);

  const prevBreedRef = useRef(breedNowNonce);
  useEffect(() => {
    if (breedNowNonce === prevBreedRef.current) return;
    prevBreedRef.current = breedNowNonce;
    sealCurrentRound(true);
  }, [breedNowNonce, sealCurrentRound]);

  useFrame((_, rawDt) => {
    const runtimes = runtimesRef.current;
    if (runtimes.length === 0) return;

    const dt = Math.min(rawDt, 0.05);
    const ts = Math.max(0, timeScaleRef.current);
    const simDt = !paused && rawDt > 0 && ts > 0 ? Math.min(rawDt, 1 / 30) * ts : 0;
    if (simDt > 0) elapsedSRef.current += simDt;

    let activeCount = 0;
    let bestRt: SlotRuntime = runtimes[0]!;
    let minActiveS = Infinity;
    let maxLeaderS = 0;

    for (let i = 0; i < runtimes.length; i++) {
      const rt = runtimes[i]!;
      const v = rt.vehicle;
      const j = rt.joints;

      if (simDt > 0 && v?.body) {
        const q = v.body.rotation();
        _poseScratch.x = v.currPos.x;
        _poseScratch.y = v.currPos.y;
        _poseScratch.z = v.currPos.z;
        _poseScratch.qx = q.x;
        _poseScratch.qy = q.y;
        _poseScratch.qz = q.z;
        _poseScratch.qw = q.w;
        _poseScratch.vx = v.currLinVel.x;
        _poseScratch.vy = v.currLinVel.y;
        _poseScratch.vz = v.currLinVel.z;
        const spd = v.currLinVel.length();
        rt.lastSpeed = Number.isFinite(spd) ? spd : 0;

        const out = stepCarAutopilot(
          rt.autopilot,
          _poseScratch,
          course,
          rt.hasBoosters,
          simDt,
        );
        v.setMovement(out.input);

        const waterSurfaceY = course.waterLevelWorld(_poseScratch.x, _poseScratch.z, rt.autopilot.s);
        stepVehicleWaterAndThrusters(
          v,
          j,
          rt.thrusterParentByName,
          waterSurfaceY,
          rt.hullHalfHeightM,
          simDt,
          out.terminated,
        );
      }

      if (!rt.autopilot.terminated) {
        activeCount += 1;
        if (rt.autopilot.s < minActiveS) minActiveS = rt.autopilot.s;
      }
      if (rt.autopilot.s > maxLeaderS) maxLeaderS = rt.autopilot.s;
      if (rt.autopilot.maxDistM > bestRt.autopilot.maxDistM) {
        bestRt = rt;
      }
    }

    // Advance O(1) modulo-K chunk window so leader always has >= 350m streamed ahead while keeping live pack grounded
    const leadRequiredAnchor = Math.max(
      0,
      Math.floor((maxLeaderS + 360) / EVO_STREAM_CHUNK_M) - (EVO_RING_WINDOW_CHUNKS - 1),
    );
    const trailSafeAnchor = Number.isFinite(minActiveS)
      ? Math.max(0, Math.floor((minActiveS - 75) / EVO_STREAM_CHUNK_M))
      : leadRequiredAnchor;
    const nextAnchor = Math.max(anchorChunkRef.current, Math.max(leadRequiredAnchor, trailSafeAnchor));
    if (nextAnchor !== anchorChunkRef.current) {
      anchorChunkRef.current = nextAnchor;
      anchorChunkSig.value = nextAnchor;
    }

    syncCamera(dt);

    hudClockRef.current += dt;
    if (hudClockRef.current >= 0.08) {
      hudClockRef.current = 0;
      const leaderHex = bestRt.geneHex;
      const leaderDist = bestRt.autopilot.maxDistM;
      const leaderJoints = countIntactJoints(bestRt.joints, bestRt.autopilot.totalJoints);
      const roundTag = `R${roundIndex + 1}/${totalRounds}`;
      if (telemetryRef.current) {
        telemetryRef.current.textContent = `GEN ${generation} · ${roundTag} · ${activeCount}/${runtimes.length} colliding · ${leaderHex} ${leaderDist.toFixed(1)}m ∞ · ${bestRt.lastSpeed.toFixed(1)} m/s`;
      }
      if (hudRefs?.headerRef.current) {
        hudRefs.headerRef.current.textContent = `${roundTag} · ${activeCount}/${runtimes.length} RACING · ${elapsedSRef.current.toFixed(1)}s`;
      }
      if (hudRefs?.leaderRef.current) {
        hudRefs.leaderRef.current.textContent = `${bestRt.gridBadge} ${leaderHex} · ${leaderDist.toFixed(1)}m ∞ · ${bestRt.lastSpeed.toFixed(1)} m/s · ${leaderJoints}/${bestRt.autopilot.totalJoints}J`;
      }
      if (hudRefs?.standingsRef.current) {
        _sortScratch.length = 0;
        for (let i = 0; i < runtimes.length; i++) _sortScratch.push(runtimes[i]!);
        _sortScratch.sort((a, b) => runningMeanDistM(b) - runningMeanDistM(a));
        updateStandingsDom(hudRefs.standingsRef.current, _sortScratch, Math.min(10, _sortScratch.length));
      }
    }

    if (activeCount === 0 && !sealedRoundRef.current) {
      sealCurrentRound(false);
    }
  });

  return (
    <>
      <EndlessEvolutionStreamWorld
        course={course}
        anchorChunkSig={anchorChunkSig}
        elapsedSRef={elapsedSRef}
      />
      {preparedSlots.map((p) => (
        <CollidingVehicleSlot
          key={`${generation}_r${roundIndex}_${p.slot}_${p.geneHex}`}
          prepared={p}
          kolmoStyle={kolmoStyle}
          registerSlot={registerSlot}
        />
      ))}
    </>
  );
}

function buildCompiledTemplates(genesKey: string): CompiledSlotTemplate[] {
  const geneTokens = genesKey ? genesKey.split(',') : [];
  return geneTokens.map((tok, i) => {
    const gene = parseKolmogorovGene(tok) ?? 0;
    const { bundle, thrusterParentByName, hullHalfHeightM } = getOrCompileGeneTemplate(gene);
    const totalJoints = bundle.bodies.filter((b) => !b.isKinematic && b.joint !== null).length;
    return {
      slot: i,
      gene,
      geneHex: formatKolmogorovGene(gene),
      template: bundle,
      hasBoosters: bundle.propellers.length > 0,
      totalJoints,
      hullHalfHeightM,
      thrusterParentByName,
    };
  });
}

export default function EvolutionSceneLayer({
  courseSeed,
  generation,
  genes,
  paused,
  timeScale,
  followSlot,
  onFollowSlotChange,
  skipHeatNonce,
  breedNowNonce = 0,
  telemetryRef,
  hudRefs,
  kolmoStyle = false,
  onHeatComplete,
}: EvolutionSceneLayerProps) {
  const course = useMemo(() => createCourseData(courseSeed), [courseSeed]);

  const timeScaleRef = useRef(timeScale);
  timeScaleRef.current = timeScale;

  const genesKey = genes.join(',');
  const currentGenKey = `${courseSeed}:${generation}:${genesKey}`;

  const compiledTemplates = useMemo(() => buildCompiledTemplates(genesKey), [genesKey]);

  const [roundState, setRoundState] = useState<{
    key: string;
    roundIndex: number;
    completedRounds: CarEvalResult[][];
  }>(() => ({
    key: currentGenKey,
    roundIndex: 0,
    completedRounds: [],
  }));

  const sealedGenKeyRef = useRef<string | null>(null);

  const activeRoundIndex = roundState.key === currentGenKey ? roundState.roundIndex : 0;
  const activeCompletedRounds = roundState.key === currentGenKey ? roundState.completedRounds : [];

  useEffect(() => {
    if (roundState.key !== currentGenKey) {
      sealedGenKeyRef.current = null;
      setRoundState({
        key: currentGenKey,
        roundIndex: 0,
        completedRounds: [],
      });
    }
  }, [currentGenKey, roundState.key]);

  const preparedSlots = useMemo<PreparedSlot[]>(() => {
    const n = compiledTemplates.length;
    return compiledTemplates.map((t) => {
      const grid = resolveRoundGridSlot(t.slot, n, activeRoundIndex);
      const spawn = resolveCourseSpawnPose(course, t.template.wheels, grid.spawnS, grid.lateralOffsetM);
      return {
        ...t,
        grid,
        spawn,
      };
    });
  }, [compiledTemplates, activeRoundIndex, course]);

  const handleRoundComplete = useCallback(
    (roundIdx: number, roundResults: CarEvalResult[], forceBreed: boolean) => {
      setRoundState((prev) => {
        const base =
          prev.key === currentGenKey
            ? prev
            : { key: currentGenKey, roundIndex: 0, completedRounds: [] };
        if (base.roundIndex !== roundIdx) return base;
        const nextRounds = [...base.completedRounds, roundResults];
        const finishedAllRounds = forceBreed || nextRounds.length >= EVO_ROUNDS_PER_GEN;
        if (finishedAllRounds) {
          if (sealedGenKeyRef.current !== currentGenKey) {
            sealedGenKeyRef.current = currentGenKey;
            const aggregated = aggregateRoundResults(nextRounds);
            queueMicrotask(() => {
              onHeatComplete(generation, aggregated);
            });
          }
          return base;
        }
        return {
          key: currentGenKey,
          roundIndex: roundIdx + 1,
          completedRounds: nextRounds,
        };
      });
    },
    [currentGenKey, generation, onHeatComplete],
  );

  return (
    <PhysicsWorld
      key={`${currentGenKey}:r${activeRoundIndex}`}
      gravity={[0, -9.81, 0]}
      paused={paused}
      timeScale={timeScaleRef}
    >
      <EvolutionRoundSim
        course={course}
        generation={generation}
        roundIndex={activeRoundIndex}
        totalRounds={EVO_ROUNDS_PER_GEN}
        priorRounds={activeCompletedRounds}
        preparedSlots={preparedSlots}
        paused={paused}
        timeScaleRef={timeScaleRef}
        followSlot={followSlot}
        onFollowSlotChange={onFollowSlotChange}
        skipHeatNonce={skipHeatNonce}
        breedNowNonce={breedNowNonce}
        telemetryRef={telemetryRef}
        hudRefs={hudRefs}
        kolmoStyle={kolmoStyle}
        onRoundComplete={handleRoundComplete}
      />
    </PhysicsWorld>
  );
}
