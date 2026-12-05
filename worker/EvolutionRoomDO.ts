import { DurableObject } from 'cloudflare:workers';
import {
  EVO_POSE_FRAME_TYPE,
  type CarEvalResult,
  type EvoServerMessage,
} from '../src/engine/evoProtocol';
import {
  EvolutionRoomEngine,
  type RoomKvStorageLike,
  type WsAttachment,
} from './evoRoomEngine';
import type { Env } from './types';

export class EvolutionRoomDO extends DurableObject<Env> {
  private engine!: EvolutionRoomEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.engine = new EvolutionRoomEngine({
        storage: this.ctx.storage as unknown as RoomKvStorageLike,
        getSockets: () => this.ctx.getWebSockets(),
      });
      await this.engine.load();
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = request.headers.get('X-Evo-Role') === 'headless' ? 'headless' : 'spectator';

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket' || url.pathname === '/ws') {
      const state = await this.engine.ensureState({ role });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const clientHash = request.headers.get('X-Client-Hash') ?? 'anon';

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ clientHash, role } satisfies WsAttachment);
      server.send(
        JSON.stringify({
          type: 'GEN_START',
          snapshot: this.engine.buildSnapshot(state),
        } satisfies EvoServerMessage),
      );

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/init' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        roomId?: string;
        courseSeed?: number;
        popSize?: number;
        mutationRate?: number;
        isPublic?: boolean;
        reset?: boolean;
      };
      const res = await this.engine.handleInitRequest(body, role);
      return Response.json(res.payload, { status: res.status });
    }

    if (url.pathname === '/state' && request.method === 'GET') {
      const state = await this.engine.ensureState({ role });
      return Response.json(this.engine.buildSnapshot(state));
    }

    if (url.pathname === '/inject' && request.method === 'POST') {
      const state = await this.engine.ensureState({ role });
      const body = (await request.json().catch(() => ({}))) as { gene?: string | number };
      if (body.gene === undefined) return Response.json({ error: 'Missing gene' }, { status: 400 });
      const res = await this.engine.enqueueInjection(state, body.gene);
      if (!res) return Response.json({ error: 'Invalid 32-bit Kolmogorov gene' }, { status: 400 });
      return Response.json({ ok: true, ...res, snapshot: this.engine.buildSnapshot(state) });
    }

    if (url.pathname === '/lease-result' && request.method === 'POST') {
      const state = await this.engine.ensureState({ role });
      const body = (await request.json().catch(() => ({}))) as {
        generation?: number;
        results?: CarEvalResult[];
      };
      const clientHash = request.headers.get('X-Client-Hash') ?? 'http-anon';
      const outcome = await this.engine.handleGenResult(
        state,
        body.generation ?? -1,
        body.results ?? [],
        clientHash,
        role,
      );
      return Response.json(outcome.body, { status: outcome.status });
    }

    if (url.pathname === '/pose' && request.method === 'POST') {
      const buf = await request.arrayBuffer();
      const view = new Uint8Array(buf);
      if (view.byteLength < 8 || view[0] !== EVO_POSE_FRAME_TYPE) {
        return Response.json({ error: 'Invalid binary pose frame' }, { status: 400 });
      }
      this.engine.broadcastBinary(buf);
      return new Response(null, { status: 204 });
    }

    return Response.json({ error: 'Not found' }, { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = (ws.deserializeAttachment() as WsAttachment | null) ?? {
      clientHash: 'anon',
      role: 'spectator',
    };
    await this.engine.handleClientSocketMessage(ws, att, message);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // Ignore already closed socket
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // Ignore
    }
  }
}
