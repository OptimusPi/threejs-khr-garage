import {
  breedNextGeneration,
  createInitialPopulation,
  dailyCourseSeed,
  mulberry32,
  packFloat32LE,
} from './evoGenetics';
import {
  EVO_MAX_POP_SIZE,
  EVO_POP_SIZE,
  computeFitness,
  decodePoseFrame,
  type CarEvalResult,
  type DecodedPoseFrame,
  type EvoClientMessage,
  type EvoServerMessage,
  type RoomSnapshot,
} from './evoProtocol';
import { formatKolmogorovGene, parseKolmogorovGene } from './vehicleBlueprint';

export interface EvoClientCallbacks {
  onSnapshot: (snapshot: RoomSnapshot) => void;
  onStatus?: (msg: string) => void;
  onPoseFrame?: (frame: DecodedPoseFrame) => void;
  onModeChange?: (backend: 'cloud' | 'local') => void;
}

const MAX_PENDING_INJECTIONS = 16;
let cachedHeadlessToken: string | null | undefined;

function readBrowserHeadlessToken(): string | null {
  if (cachedHeadlessToken !== undefined) return cachedHeadlessToken;
  if (typeof window === 'undefined') {
    cachedHeadlessToken = null;
    return null;
  }
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('headlessToken')?.trim() || null;
    cachedHeadlessToken = token;
    if (token) {
      url.searchParams.delete('headlessToken');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return token;
  } catch {
    cachedHeadlessToken = null;
    return null;
  }
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = readBrowserHeadlessToken();
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function attachWsHeadlessToken(wsUrl: string): string {
  const token = readBrowserHeadlessToken();
  if (!token) return wsUrl;
  try {
    const u = new URL(wsUrl);
    u.searchParams.set('headlessToken', token);
    return u.toString();
  } catch {
    const sep = wsUrl.includes('?') ? '&' : '?';
    return `${wsUrl}${sep}headlessToken=${encodeURIComponent(token)}`;
  }
}

function medianOf(values: Float32Array): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) * 0.5 : sorted[mid]!;
}

export class EvoRoomClient {
  private roomId: string;
  private callbacks: EvoClientCallbacks;
  private ws: WebSocket | null = null;
  private closed = false;
  private backend: 'cloud' | 'local' = 'cloud';
  private localSnapshot: RoomSnapshot | null = null;
  private reconnectTimer: number | null = null;

  constructor(roomId: string, callbacks: EvoClientCallbacks) {
    this.roomId = roomId;
    this.callbacks = callbacks;
  }

  public getBackendMode(): 'cloud' | 'local' {
    return this.backend;
  }

  public async connect(opts?: {
    courseSeed?: number;
    popSize?: number;
    mutationRate?: number;
    isPublic?: boolean;
  }): Promise<RoomSnapshot> {
    this.closed = false;
    try {
      const resp = await fetch('/api/evo/rooms', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ roomId: this.roomId, ...opts }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        roomId: string;
        wsUrl: string;
        state: RoomSnapshot;
      };
      this.backend = 'cloud';
      this.callbacks.onModeChange?.('cloud');
      this.callbacks.onSnapshot(data.state);
      this.openWebSocket(data.wsUrl);
      return data.state;
    } catch (err) {
      // Local simulation remains available, but do not disguise why the cloud path failed.
      const reason = err instanceof Error ? err.message : String(err);
      this.callbacks.onStatus?.(`Cloud room unavailable (${reason}); using local simulation`);
      this.backend = 'local';
      this.callbacks.onModeChange?.('local');
      const snap = this.initLocalFallback(opts);
      this.callbacks.onSnapshot(snap);
      return snap;
    }
  }

  private initLocalFallback(opts?: {
    courseSeed?: number;
    popSize?: number;
    mutationRate?: number;
    isPublic?: boolean;
  }): RoomSnapshot {
    const daily = dailyCourseSeed();
    const courseSeed = (opts?.courseSeed ?? daily.courseSeed) >>> 0;
    const popSize = Math.max(4, Math.min(EVO_MAX_POP_SIZE, Math.round(opts?.popSize ?? EVO_POP_SIZE)));
    const mutationRate = opts?.mutationRate ?? 0.08;
    const genes = createInitialPopulation(courseSeed, popSize);
    this.localSnapshot = {
      roomId: this.roomId,
      courseSeed,
      generation: 0,
      genes: Array.from(genes, (g) => formatKolmogorovGene(g)),
      elites: [],
      pendingInjections: [],
      config: {
        popSize,
        mutationRate,
        eliteCount: Math.min(2, popSize),
        immigrantCount: Math.min(2, Math.max(1, popSize - 2)),
        isPublic: false,
      },
      bestHistory: [],
      hallOfFame: [],
      quorumPendingCount: 0,
      headlessActive: false,
    };
    return this.localSnapshot;
  }

  private openWebSocket(wsUrl: string): void {
    if (this.closed || typeof WebSocket === 'undefined') return;
    try {
      const ws = new WebSocket(attachWsHeadlessToken(wsUrl));
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          const frame = decodePoseFrame(ev.data);
          if (frame) this.callbacks.onPoseFrame?.(frame);
          return;
        }
        try {
          const msg = JSON.parse(String(ev.data)) as EvoServerMessage;
          if (msg.type === 'GEN_START') {
            this.callbacks.onSnapshot(msg.snapshot);
          } else if (msg.type === 'GEN_COMPLETE') {
            this.callbacks.onSnapshot(msg.snapshot);
            this.callbacks.onStatus?.(
              `Gen ${msg.completedGen} sealed · best ${msg.bestGene} (${msg.bestFitness.toFixed(1)})${msg.verified ? ' · verified' : ''}`,
            );
          } else if (msg.type === 'QUORUM_PROGRESS') {
            this.callbacks.onStatus?.(
              `Gen ${msg.generation} awaiting public quorum (${msg.pendingCount}/${msg.requiredCount})`,
            );
          } else if (msg.type === 'INJECT_QUEUED') {
            this.callbacks.onStatus?.(`Spliced ${msg.gene} into next generation`);
          } else if (msg.type === 'ERROR') {
            this.callbacks.onStatus?.(`Evo error: ${msg.message}`);
          }
        } catch {
          // Ignore malformed frame
        }
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (!this.closed && this.backend === 'cloud' && typeof window !== 'undefined') {
          this.reconnectTimer = window.setTimeout(() => {
            if (!this.closed) this.openWebSocket(wsUrl);
          }, 2500);
        }
      };
    } catch {
      // Ignore WS failure; HTTP endpoints still work
    }
  }

  private sendWs(msg: EvoClientMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  public async submitGenResult(generation: number, results: CarEvalResult[]): Promise<void> {
    if (this.backend === 'local' && this.localSnapshot) {
      if (generation !== this.localSnapshot.generation) return;
      const snap = this.localSnapshot;
      const genes = new Uint32Array(snap.genes.map((h) => parseKolmogorovGene(h) ?? 0));
      const fitness = new Float32Array(results.length);
      let bestIdx = 0;
      for (let i = 0; i < results.length; i++) {
        fitness[i] = results[i]!.fitness;
        if (fitness[i]! > fitness[bestIdx]!) bestIdx = i;
      }
      const best = results[bestIdx]!;
      const bestHex = formatKolmogorovGene(best.gene);
      const rng = mulberry32((snap.courseSeed ^ ((generation + 1) * 0x9e3779b1)) >>> 0);
      const maxConsume = Math.max(0, Math.min(2, snap.config.immigrantCount));
      const consumedHex = snap.pendingInjections.splice(0, maxConsume);
      const pending = consumedHex.map((h) => parseKolmogorovGene(h) ?? 0);
      const nextGenes = breedNextGeneration(genes, fitness, rng, {
        eliteCount: snap.config.eliteCount,
        immigrantCount: maxConsume,
        tournamentK: 3,
        mutationRate: snap.config.mutationRate,
        injectedGenes: pending,
      });

      const intactRatio = best.totalJoints > 0 ? best.intactJoints / best.totalJoints : 1;
      const nextHof = [...snap.hallOfFame];
      const existing = nextHof.find((c) => c.gene === (best.gene >>> 0));
      if (!existing || best.fitness > existing.fitness) {
        const filtered = nextHof.filter((c) => c.gene !== (best.gene >>> 0));
        filtered.push({
          gene: best.gene >>> 0,
          geneHex: bestHex,
          fitness: best.fitness,
          maxDistM: best.maxDistM,
          peakTimeS: best.peakTimeS,
          intactRatio,
          discoveredGen: generation,
          roomId: snap.roomId,
          verified: false,
        });
        filtered.sort((a, b) => b.fitness - a.fitness);
        snap.hallOfFame = filtered.slice(0, 25);
      }
      snap.bestHistory = [
        ...snap.bestHistory.slice(-119),
        {
          generation,
          bestGene: bestHex,
          bestFitness: best.fitness,
          medianFitness: medianOf(fitness),
          bestDistM: best.maxDistM,
        },
      ];
      snap.generation = generation + 1;
      snap.genes = Array.from(nextGenes, (g) => formatKolmogorovGene(g));
      snap.elites = snap.genes.slice(0, snap.config.eliteCount);
      void packFloat32LE(fitness);
      void computeFitness;
      this.callbacks.onSnapshot({ ...snap });
      return;
    }

    const resp = await fetch(`/api/evo/rooms/${encodeURIComponent(this.roomId)}/lease-result`, {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ generation, results }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        sealed?: boolean;
        pendingCount?: number;
        requiredCount?: number;
        event?: Extract<EvoServerMessage, { type: 'GEN_COMPLETE' }>;
      };
      if (data.event?.snapshot) {
        this.callbacks.onSnapshot(data.event.snapshot);
      } else if (data.sealed === false) {
        this.callbacks.onStatus?.(
          `Gen ${generation} awaiting public quorum (${data.pendingCount ?? 1}/${data.requiredCount ?? 2})`,
        );
      }
    } else if (resp.status === 409) {
      const data = (await resp.json().catch(() => null)) as { snapshot?: RoomSnapshot } | null;
      if (data?.snapshot) this.callbacks.onSnapshot(data.snapshot);
    }
  }

  public async injectGene(gene: string | number): Promise<void> {
    const parsed = parseKolmogorovGene(gene);
    if (parsed === null) return;
    const geneHex = formatKolmogorovGene(parsed);

    if (this.backend === 'local' && this.localSnapshot) {
      if (!this.localSnapshot.pendingInjections.includes(geneHex)) {
        this.localSnapshot.pendingInjections = [
          ...this.localSnapshot.pendingInjections.slice(-(MAX_PENDING_INJECTIONS - 1)),
          geneHex,
        ];
      }
      this.callbacks.onSnapshot({ ...this.localSnapshot });
      this.callbacks.onStatus?.(`Spliced ${geneHex} into next generation`);
      return;
    }

    const resp = await fetch('/api/evo/inject', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ roomId: this.roomId, gene: geneHex }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { snapshot?: RoomSnapshot };
      if (data.snapshot) this.callbacks.onSnapshot(data.snapshot);
      this.callbacks.onStatus?.(`Spliced ${geneHex} into next generation`);
    }
  }

  public async patchConfig(patch: {
    mutationRate?: number;
    popSize?: number;
    courseSeed?: number;
    reset?: boolean;
  }): Promise<void> {
    if (this.backend === 'local' && this.localSnapshot) {
      const snap = this.localSnapshot;
      let needsReset = Boolean(patch.reset);
      if (patch.mutationRate !== undefined) snap.config.mutationRate = patch.mutationRate;
      if (patch.popSize !== undefined) {
        const nextPop = Math.max(4, Math.min(EVO_MAX_POP_SIZE, Math.round(patch.popSize)));
        if (nextPop !== snap.config.popSize) {
          snap.config.popSize = nextPop;
          snap.config.eliteCount = Math.min(2, nextPop);
          snap.config.immigrantCount = Math.min(2, Math.max(1, nextPop - 2));
          needsReset = true;
        }
      }
      if (patch.courseSeed !== undefined && (patch.courseSeed >>> 0) !== snap.courseSeed) {
        snap.courseSeed = patch.courseSeed >>> 0;
        needsReset = true;
      }
      if (needsReset) {
        snap.generation = 0;
        snap.genes = Array.from(
          createInitialPopulation(snap.courseSeed, snap.config.popSize),
          (g) => formatKolmogorovGene(g),
        );
        snap.elites = [];
        snap.bestHistory = [];
        snap.hallOfFame = [];
      }
      this.callbacks.onSnapshot({ ...snap });
      return;
    }

    if (!this.sendWs({ type: 'CONFIG_PATCH', ...patch })) {
      const patchResp = await fetch('/api/evo/rooms', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ roomId: this.roomId, ...patch }),
      });
      if (!patchResp.ok) {
        const errBody = (await patchResp.json().catch(() => null)) as { message?: string; error?: string } | null;
        this.callbacks.onStatus?.(`Evo error: ${errBody?.message ?? errBody?.error ?? `HTTP ${patchResp.status}`}`);
        return;
      }
      const r = await fetch(`/api/evo/rooms/${encodeURIComponent(this.roomId)}`, {
        headers: buildAuthHeaders(),
      });
      if (r.ok) {
        this.callbacks.onSnapshot((await r.json()) as RoomSnapshot);
      }
    }
  }

  public close(): void {
    this.closed = true;
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }
}
