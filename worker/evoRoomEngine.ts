import {
  breedNextGeneration,
  createInitialPopulation,
  dailyCourseSeed,
  mulberry32,
  toUint8Array,
  unpackUint32LE,
} from '../src/engine/evoGenetics';
import {
  EVO_MAX_POP_SIZE,
  EVO_POP_SIZE,
  EVO_POSE_FRAME_TYPE,
  reportsMeetQuorum,
  validateGenResultReport,
  type CarEvalResult,
  type ChampionRecord,
  type EvoClientMessage,
  type EvoServerMessage,
  type GenerationHistoryPoint,
  type RoomConfig,
  type RoomSnapshot,
} from '../src/engine/evoProtocol';
import { formatKolmogorovGene, parseKolmogorovGene } from '../src/engine/vehicleBlueprint';

export interface WsAttachment {
  clientHash: string;
  role: 'spectator' | 'headless';
}

export interface PendingQuorumEntry {
  clientHash: string;
  results: CarEvalResult[];
  receivedAt: number;
}

export interface RoomState {
  roomId: string;
  courseSeed: number;
  generation: number;
  genes: Float64Array;
  elites: Float64Array;
  pendingInjections: number[];
  config: RoomConfig;
}

export interface PersistedRoomRecord {
  roomId: string;
  courseSeed: number;
  generation: number;
  genesBin?: Uint8Array;
  genesV2?: number[];
  elitesBin?: Uint8Array;
  elitesV2?: number[];
  pendingInjections: number[];
  config: RoomConfig;
  history: GenerationHistoryPoint[];
  champions: ChampionRecord[];
  quorumByGen: Record<number, PendingQuorumEntry[]>;
}

export interface RoomKvStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface RoomSocketLike {
  send(message: string | ArrayBuffer | Uint8Array): void;
  deserializeAttachment(): unknown;
}

export const MAX_HISTORY_POINTS = 120;
export const MAX_HALL_OF_FAME = 25;
export const MAX_PENDING_INJECTIONS = 16;
const ROOM_STORAGE_KEY = 'evo_room_v2';

function medianOf(values: Float32Array): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) * 0.5
    : sorted[mid]!;
}

export class EvolutionRoomEngine {
  private roomState: RoomState | null = null;
  private history: GenerationHistoryPoint[] = [];
  private champions: ChampionRecord[] = [];
  private quorumBuffer: Map<number, PendingQuorumEntry[]> = new Map();
  private readonly storage: RoomKvStorageLike;
  private readonly getSockets: () => readonly RoomSocketLike[];
  private readonly clockNow: () => Date;

  constructor(opts: {
    storage: RoomKvStorageLike;
    getSockets: () => readonly RoomSocketLike[];
    clockNow?: () => Date;
  }) {
    this.storage = opts.storage;
    this.getSockets = opts.getSockets;
    this.clockNow = opts.clockNow ?? (() => new Date());
  }

  public async load(): Promise<void> {
    const saved = await this.storage.get<PersistedRoomRecord>(ROOM_STORAGE_KEY);
    if (!saved) return;
    this.roomState = {
      roomId: saved.roomId,
      courseSeed: saved.courseSeed >>> 0,
      generation: saved.generation,
      genes: Float64Array.from(saved.genesV2 ?? unpackUint32LE(toUint8Array(saved.genesBin!))),
      elites: Float64Array.from(saved.elitesV2 ?? unpackUint32LE(toUint8Array(saved.elitesBin!))),
      pendingInjections: (saved.pendingInjections ?? [])
        .slice(0, MAX_PENDING_INJECTIONS),
      config: saved.config,
    };
    this.history = (saved.history ?? []).slice(-MAX_HISTORY_POINTS);
    this.champions = (saved.champions ?? []).slice(0, MAX_HALL_OF_FAME);
    this.quorumBuffer.clear();
    if (saved.quorumByGen) {
      for (const [k, entries] of Object.entries(saved.quorumByGen)) {
        const gen = Number(k);
        if (Number.isInteger(gen) && gen >= saved.generation && Array.isArray(entries)) {
          this.quorumBuffer.set(gen, entries);
        }
      }
    }
  }

  private async persist(state: RoomState): Promise<void> {
    const quorumByGen: Record<number, PendingQuorumEntry[]> = {};
    for (const [gen, entries] of this.quorumBuffer.entries()) {
      if (gen >= state.generation && entries.length > 0) {
        quorumByGen[gen] = entries;
      }
    }
    const record: PersistedRoomRecord = {
      roomId: state.roomId,
      courseSeed: state.courseSeed >>> 0,
      generation: state.generation,
      genesV2: Array.from(state.genes),
      elitesV2: Array.from(state.elites),
      pendingInjections: [...state.pendingInjections],
      config: { ...state.config },
      history: [...this.history],
      champions: [...this.champions],
      quorumByGen,
    };
    await this.storage.put(ROOM_STORAGE_KEY, record);
  }

  private readQuorumEntries(generation: number): PendingQuorumEntry[] {
    return this.quorumBuffer.get(generation) ?? [];
  }

  private async saveQuorumEntry(
    state: RoomState,
    generation: number,
    entry: PendingQuorumEntry,
  ): Promise<PendingQuorumEntry[]> {
    const list = [...this.readQuorumEntries(generation)];
    const existingIdx = list.findIndex((e) => e.clientHash === entry.clientHash);
    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      list.push(entry);
    }
    this.quorumBuffer.set(generation, list);
    await this.persist(state);
    return list;
  }

  private clearQuorumUpTo(generation: number): void {
    for (const genKey of this.quorumBuffer.keys()) {
      if (genKey <= generation) this.quorumBuffer.delete(genKey);
    }
  }

  public async rolloverDailyIfNeeded(state: RoomState, now = this.clockNow()): Promise<boolean> {
    if (state.roomId !== 'daily') return false;
    const todaySeed = dailyCourseSeed(now).courseSeed >>> 0;
    if (state.courseSeed === todaySeed) return false;

    state.courseSeed = todaySeed;
    state.generation = 0;
    state.genes = createInitialPopulation(todaySeed, state.config.popSize);
    state.elites = new Float64Array(0);
    state.pendingInjections = [];
    this.history = [];
    this.champions = [];
    this.quorumBuffer.clear();
    await this.persist(state);

    if (this.getSockets().length > 0) {
      this.broadcastJson({ type: 'GEN_START', snapshot: this.buildSnapshot(state) });
    }
    return true;
  }

  public hasInitializedState(): boolean {
    return this.roomState !== null;
  }

  public async ensureState(opts?: {
    roomId?: string;
    courseSeed?: number;
    popSize?: number;
    mutationRate?: number;
    isPublic?: boolean;
    role?: 'spectator' | 'headless';
  }): Promise<RoomState> {
    if (this.roomState) {
      await this.rolloverDailyIfNeeded(this.roomState);
      return this.roomState;
    }
    const now = this.clockNow();
    const daily = dailyCourseSeed(now);
    const roomId = opts?.roomId?.trim() || 'daily';
    const forcedPublic = roomId === 'daily' || roomId.startsWith('public-');
    const isPublic = forcedPublic ? true : (opts?.isPublic ?? false);
    const courseSeed =
      roomId === 'daily'
        ? daily.courseSeed >>> 0
        : (opts?.courseSeed ?? daily.courseSeed) >>> 0;
    const popSize =
      isPublic && opts?.role !== 'headless'
        ? EVO_POP_SIZE
        : Math.max(4, Math.min(EVO_MAX_POP_SIZE, Math.round(opts?.popSize ?? EVO_POP_SIZE)));
    const mutationRate =
      isPublic && opts?.role !== 'headless'
        ? 0.08
        : Math.max(0.01, Math.min(0.5, opts?.mutationRate ?? 0.08));
    const genes = createInitialPopulation(courseSeed, popSize);
    const state: RoomState = {
      roomId,
      courseSeed,
      generation: 0,
      genes,
      elites: new Float64Array(0),
      pendingInjections: [],
      config: {
        popSize,
        mutationRate,
        eliteCount: Math.min(2, popSize),
        immigrantCount: Math.min(2, Math.max(1, popSize - 2)),
        isPublic,
      },
    };
    this.roomState = state;
    this.history = [];
    this.champions = [];
    await this.persist(state);
    return state;
  }

  private hasHeadlessSocket(): boolean {
    for (const ws of this.getSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.role === 'headless') return true;
    }
    return false;
  }

  public buildSnapshot(state: RoomState): RoomSnapshot {
    const pending = this.readQuorumEntries(state.generation).length;
    return {
      roomId: state.roomId,
      courseSeed: state.courseSeed >>> 0,
      generation: state.generation,
      genes: Array.from(state.genes, (g) => formatKolmogorovGene(g)),
      elites: Array.from(state.elites, (g) => formatKolmogorovGene(g)),
      pendingInjections: state.pendingInjections.map((g) => formatKolmogorovGene(g)),
      config: state.config,
      bestHistory: [...this.history],
      hallOfFame: [...this.champions],
      quorumPendingCount: pending,
      headlessActive: this.hasHeadlessSocket(),
    };
  }

  public broadcastJson(msg: EvoServerMessage): void {
    const payload = JSON.stringify(msg);
    for (const ws of this.getSockets()) {
      try {
        ws.send(payload);
      } catch {
        // Ignore stale socket during broadcast
      }
    }
  }

  public broadcastBinary(frame: ArrayBuffer | Uint8Array): void {
    for (const ws of this.getSockets()) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.role === 'headless') continue;
      try {
        ws.send(frame);
      } catch {
        // Ignore stale socket
      }
    }
  }

  public async enqueueInjection(
    state: RoomState,
    rawGene: string | number,
  ): Promise<{ geneHex: string; pendingCount: number } | null> {
    const parsed = parseKolmogorovGene(rawGene);
    if (parsed === null) return null;
    const u = parsed;
    if (!state.pendingInjections.includes(u)) {
      if (state.pendingInjections.length >= MAX_PENDING_INJECTIONS) {
        state.pendingInjections = [...state.pendingInjections.slice(-(MAX_PENDING_INJECTIONS - 1)), u];
      } else {
        state.pendingInjections.push(u);
      }
      await this.persist(state);
    }
    const geneHex = formatKolmogorovGene(u);
    this.broadcastJson({
      type: 'INJECT_QUEUED',
      gene: geneHex,
      pendingCount: state.pendingInjections.length,
    });
    return { geneHex, pendingCount: state.pendingInjections.length };
  }

  public async sealGeneration(
    state: RoomState,
    results: readonly CarEvalResult[],
    verified: boolean,
  ): Promise<EvoServerMessage> {
    const completedGen = state.generation;
    const n = state.genes.length;
    const fitnessArr = new Float32Array(n);
    let bestIdx = 0;
    for (let i = 0; i < n; i++) {
      const f = results[i]!.fitness;
      fitnessArr[i] = f;
      if (f > fitnessArr[bestIdx]!) bestIdx = i;
    }

    const bestResult = results[bestIdx]!;
    const bestGene = bestResult.gene;
    const bestFitness = bestResult.fitness;
    const medianFitness = medianOf(fitnessArr);
    const intactRatio =
      bestResult.totalJoints > 0 ? bestResult.intactJoints / bestResult.totalJoints : 1;
    const bestHex = formatKolmogorovGene(bestGene);

    const histEntry: GenerationHistoryPoint = {
      generation: completedGen,
      bestGene: bestHex,
      bestFitness,
      medianFitness,
      bestDistM: bestResult.maxDistM,
    };
    const existingHistIdx = this.history.findIndex((h) => h.generation === completedGen);
    if (existingHistIdx >= 0) {
      this.history[existingHistIdx] = histEntry;
    } else {
      this.history = [...this.history.slice(-(MAX_HISTORY_POINTS - 1)), histEntry];
    }

    const existingChampIdx = this.champions.findIndex((c) => c.gene === bestGene);
    if (existingChampIdx >= 0) {
      const prev = this.champions[existingChampIdx]!;
      if (bestFitness > prev.fitness) {
        this.champions[existingChampIdx] = {
          gene: bestGene,
          geneHex: bestHex,
          fitness: bestFitness,
          maxDistM: bestResult.maxDistM,
          peakTimeS: bestResult.peakTimeS,
          intactRatio,
          discoveredGen: completedGen,
          roomId: state.roomId,
          verified: prev.verified || verified,
        };
      } else if (verified && !prev.verified) {
        this.champions[existingChampIdx] = { ...prev, verified: true };
      }
    } else {
      this.champions.push({
        gene: bestGene,
        geneHex: bestHex,
        fitness: bestFitness,
        maxDistM: bestResult.maxDistM,
        peakTimeS: bestResult.peakTimeS,
        intactRatio,
        discoveredGen: completedGen,
        roomId: state.roomId,
        verified,
      });
    }
    this.champions.sort((a, b) => b.fitness - a.fitness);
    if (this.champions.length > MAX_HALL_OF_FAME) {
      this.champions.length = MAX_HALL_OF_FAME;
    }

    // Consume at most immigrantCount (<= 2) genes from front of FIFO pendingInjections queue
    const maxConsume = Math.max(0, Math.min(2, state.config.immigrantCount));
    const consumed = state.pendingInjections.splice(0, maxConsume);

    const rng = mulberry32((state.courseSeed ^ ((completedGen + 1) * 0x9e3779b1)) >>> 0);
    const nextGenes = breedNextGeneration(state.genes, fitnessArr, rng, {
      eliteCount: state.config.eliteCount,
      immigrantCount: maxConsume,
      tournamentK: 3,
      mutationRate: state.config.mutationRate,
      injectedGenes: consumed,
    });

    const elites = new Float64Array(Math.min(state.config.eliteCount, nextGenes.length));
    for (let i = 0; i < elites.length; i++) elites[i] = nextGenes[i]!;

    state.genes = nextGenes;
    state.elites = elites;
    state.generation = completedGen + 1;
    this.clearQuorumUpTo(completedGen);
    await this.persist(state);

    const completeMsg: EvoServerMessage = {
      type: 'GEN_COMPLETE',
      completedGen,
      bestGene: bestHex,
      bestFitness,
      medianFitness,
      verified,
      snapshot: this.buildSnapshot(state),
    };
    this.broadcastJson(completeMsg);
    return completeMsg;
  }

  public async handleGenResult(
    state: RoomState,
    generation: number,
    results: CarEvalResult[],
    clientHash: string,
    role: 'spectator' | 'headless',
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    if (generation !== state.generation) {
      return {
        status: 409,
        body: {
          error: `Stale generation ${generation} (current ${state.generation})`,
          snapshot: this.buildSnapshot(state),
        },
      };
    }

    const expectedGenes = Array.from(state.genes);
    const check = validateGenResultReport(generation, results, expectedGenes);
    if (!check.ok) {
      return { status: 400, body: { error: check.error } };
    }

    // Trusted headless worker or solo/private room seals immediately
    if (role === 'headless' || !state.config.isPublic) {
      const msg = await this.sealGeneration(state, results, role === 'headless');
      return { status: 200, body: { sealed: true, verified: role === 'headless', event: msg } };
    }

    // Public shared room: 2-of-N distinct clientHash quorum persisted across hibernation
    const list = await this.saveQuorumEntry(state, generation, {
      clientHash,
      results,
      receivedAt: this.clockNow().getTime(),
    });

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (reportsMeetQuorum(list[i]!.results, list[j]!.results)) {
          const msg = await this.sealGeneration(state, list[j]!.results, true);
          return { status: 200, body: { sealed: true, verified: true, event: msg } };
        }
      }
    }

    this.broadcastJson({
      type: 'QUORUM_PROGRESS',
      generation,
      pendingCount: list.length,
      requiredCount: 2,
    });
    return {
      status: 202,
      body: { sealed: false, pendingCount: list.length, requiredCount: 2 },
    };
  }

  public async applyConfigPatch(
    state: RoomState,
    patch: { mutationRate?: number; popSize?: number; courseSeed?: number; reset?: boolean },
  ): Promise<RoomSnapshot> {
    let needsReset = Boolean(patch.reset);
    if (typeof patch.mutationRate === 'number' && Number.isFinite(patch.mutationRate)) {
      state.config.mutationRate = Math.max(0.01, Math.min(0.5, patch.mutationRate));
    }
    if (typeof patch.popSize === 'number' && Number.isFinite(patch.popSize)) {
      const nextPop = Math.max(4, Math.min(EVO_MAX_POP_SIZE, Math.round(patch.popSize)));
      if (nextPop !== state.config.popSize) {
        state.config.popSize = nextPop;
        state.config.eliteCount = Math.min(2, nextPop);
        state.config.immigrantCount = Math.min(2, Math.max(1, nextPop - 2));
        needsReset = true;
      }
    }
    if (typeof patch.courseSeed === 'number' && Number.isFinite(patch.courseSeed)) {
      const nextSeed = patch.courseSeed >>> 0;
      if (nextSeed !== state.courseSeed) {
        state.courseSeed = nextSeed;
        needsReset = true;
      }
    }
    if (needsReset) {
      const maxConsume = Math.max(0, Math.min(2, state.config.immigrantCount));
      const consumed = state.pendingInjections.splice(0, maxConsume);
      state.generation = 0;
      state.genes = createInitialPopulation(state.courseSeed, state.config.popSize, consumed);
      state.elites = new Float64Array(0);
      this.history = [];
      this.champions = [];
      this.quorumBuffer.clear();
    }
    await this.persist(state);
    const snapshot = this.buildSnapshot(state);
    this.broadcastJson({ type: 'GEN_START', snapshot });
    return snapshot;
  }

  public async handleInitRequest(
    body: {
      roomId?: string;
      courseSeed?: number;
      popSize?: number;
      mutationRate?: number;
      isPublic?: boolean;
      reset?: boolean;
    },
    role: 'spectator' | 'headless',
  ): Promise<{ status: number; payload: RoomSnapshot | { type: 'ERROR'; message: string; error: string } }> {
    const hadState = this.roomState !== null;
    const state = await this.ensureState({ ...body, role });
    const hasMutation =
      body.courseSeed !== undefined ||
      body.popSize !== undefined ||
      body.mutationRate !== undefined ||
      Boolean(body.reset);

    if (hasMutation) {
      if (state.config.isPublic && role !== 'headless') {
        if (state.generation > 0 || Boolean(body.reset) || hadState || state.roomId === 'daily') {
          return {
            status: 403,
            payload: {
              type: 'ERROR',
              message: 'Public room config is locked',
              error: 'Public room config is locked',
            },
          };
        }
      } else {
        await this.applyConfigPatch(state, {
          courseSeed: body.courseSeed,
          popSize: body.popSize,
          mutationRate: body.mutationRate,
          reset: body.reset,
        });
      }
    }

    return { status: 200, payload: this.buildSnapshot(state) };
  }

  public async handleClientSocketMessage(
    ws: RoomSocketLike,
    att: WsAttachment,
    message: string | ArrayBuffer,
  ): Promise<void> {
    const state = await this.ensureState({ role: att.role });

    if (message instanceof ArrayBuffer) {
      const view = new Uint8Array(message);
      if (view.byteLength >= 8 && view[0] === EVO_POSE_FRAME_TYPE && att.role === 'headless') {
        this.broadcastBinary(message);
      }
      return;
    }

    let msg: EvoClientMessage;
    try {
      msg = JSON.parse(message) as EvoClientMessage;
    } catch {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Malformed JSON' } satisfies EvoServerMessage));
      return;
    }

    if (msg.type === 'PING') {
      ws.send(JSON.stringify({ type: 'PONG' } satisfies EvoServerMessage));
      return;
    }

    if (msg.type === 'INJECT_GENE') {
      const res = await this.enqueueInjection(state, msg.gene);
      if (!res) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Invalid gene' } satisfies EvoServerMessage));
      }
      return;
    }

    if (msg.type === 'CONFIG_PATCH') {
      if (state.config.isPublic && att.role !== 'headless') {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Public room config is locked',
          } satisfies EvoServerMessage),
        );
        return;
      }
      await this.applyConfigPatch(state, msg);
      return;
    }

    if (msg.type === 'GEN_RESULT') {
      const outcome = await this.handleGenResult(
        state,
        msg.generation,
        msg.results,
        att.clientHash,
        att.role,
      );
      if (outcome.status >= 400) {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: String(outcome.body.error ?? 'Result rejected'),
          } satisfies EvoServerMessage),
        );
      }
    }
  }
}
