import { ARCHETYPE_SPECS } from '../src/engine/vehicleSpecs';
import { resolveLoadoutFromUrlToken } from '../src/engine/kolmogorovTune';
import { isHeadlessAuthorized, stripHeadlessTokenFromUrl } from './auth';
import { EvolutionRoomDO } from './EvolutionRoomDO';
import { renderVehicleOgPng } from './ogRenderer';
import type { Env } from './types';

export { EvolutionRoomDO };

function escapeHtmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function hashClientIp(request: Request): Promise<string> {
  const ip =
    request.headers.get('CF-Connecting-IP') ??
    request.headers.get('X-Forwarded-For') ??
    'local-dev';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  const bytes = new Uint8Array(digest);
  return Array.from(bytes.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeRoomId(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  return clean.slice(0, 48) || 'daily';
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Dynamic 1200x630 3D Car OpenGraph PNG card for Discord & Twitter/X
    if (url.pathname === '/api/og' || url.pathname.startsWith('/api/og/')) {
      if (request.method === 'OPTIONS') {
        return withCors(new Response(null, { status: 204 }));
      }
      try {
        const slugRaw = url.pathname.startsWith('/api/og/')
          ? url.pathname.slice('/api/og/'.length).replace(/\.png$/i, '')
          : '';
        const token =
          slugRaw && slugRaw !== 'default'
            ? slugRaw
            : (url.searchParams.get('gene') ?? url.searchParams.get('preset') ?? '0x00000018');
        const rawTune = url.searchParams.get('tune');
        const view = url.searchParams.get('view') === 'rear' ? 'rear' : 'front';
        const { loadout, geneHex } = resolveLoadoutFromUrlToken(token, rawTune);
        const png = await renderVehicleOgPng(loadout, geneHex, { view });
        return withCors(
          new Response(png as unknown as BodyInit, {
            status: 200,
            headers: {
              'Content-Type': 'image/png',
              'Cache-Control': 'public, max-age=86400',
            },
          }),
        );
      } catch (err) {
        return withCors(
          Response.json(
            { error: err instanceof Error ? err.message : String(err) },
            { status: 500 },
          ),
        );
      }
    }

    if (url.pathname.startsWith('/api/evo')) {
      if (request.method === 'OPTIONS') {
        return withCors(new Response(null, { status: 204 }));
      }

      try {
        // POST /api/evo/rooms -> Create or join named room
        if (url.pathname === '/api/evo/rooms' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as {
            roomId?: string;
            courseSeed?: number;
            popSize?: number;
            mutationRate?: number;
            isPublic?: boolean;
            reset?: boolean;
          };
          const roomId = sanitizeRoomId(body.roomId ?? 'daily');
          const role = isHeadlessAuthorized(request, env, url) ? 'headless' : 'spectator';
          const id = env.EVOLUTION_ROOM.idFromName(roomId);
          const stub = env.EVOLUTION_ROOM.get(id);
          const doResp = await stub.fetch('https://evo.internal/init', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Evo-Role': role,
            },
            body: JSON.stringify({ ...body, roomId }),
          });
          if (!doResp.ok) {
            return withCors(
              new Response(doResp.body, { status: doResp.status, headers: doResp.headers }),
            );
          }
          const state = await doResp.json();
          const wsProto = url.protocol === 'https:' ? 'wss:' : 'ws:';
          return withCors(
            Response.json({
              roomId,
              wsUrl: `${wsProto}//${url.host}/api/evo/rooms/${encodeURIComponent(roomId)}/ws`,
              state,
            }),
          );
        }

        // POST /api/evo/inject -> Splice user Build-dock gene into room
        if (url.pathname === '/api/evo/inject' && request.method === 'POST') {
          const body = (await request.json().catch(() => ({}))) as {
            roomId?: string;
            gene?: string | number;
          };
          const roomId = sanitizeRoomId(body.roomId ?? 'daily');
          const stub = env.EVOLUTION_ROOM.get(env.EVOLUTION_ROOM.idFromName(roomId));
          const doResp = await stub.fetch('https://evo.internal/inject', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gene: body.gene }),
          });
          return withCors(new Response(doResp.body, { status: doResp.status, headers: doResp.headers }));
        }

        // Room subroutes: /api/evo/rooms/:roomId[/ws|/lease-result|/pose]
        const roomMatch = url.pathname.match(/^\/api\/evo\/rooms\/([^/]+)(\/ws|\/lease-result|\/pose)?$/);
        if (roomMatch) {
          const roomId = sanitizeRoomId(decodeURIComponent(roomMatch[1]!));
          const sub = roomMatch[2] ?? '';
          const stub = env.EVOLUTION_ROOM.get(env.EVOLUTION_ROOM.idFromName(roomId));
          const clientHash = await hashClientIp(request);
          const role = isHeadlessAuthorized(request, env, url) ? 'headless' : 'spectator';

          if (sub === '/ws') {
            if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
              return withCors(Response.json({ error: 'Expected WebSocket upgrade' }, { status: 426 }));
            }
            const headers = new Headers(request.headers);
            headers.set('X-Client-Hash', clientHash);
            headers.set('X-Evo-Role', role);
            return stub.fetch('https://evo.internal/ws', { headers });
          }

          if (sub === '/lease-result' && request.method === 'POST') {
            const headers = new Headers(request.headers);
            headers.set('X-Client-Hash', clientHash);
            headers.set('X-Evo-Role', role);
            const doResp = await stub.fetch('https://evo.internal/lease-result', {
              method: 'POST',
              headers,
              body: request.body,
            });
            return withCors(new Response(doResp.body, { status: doResp.status, headers: doResp.headers }));
          }

          if (sub === '/pose' && request.method === 'POST') {
            if (!isHeadlessAuthorized(request, env, url)) {
              return withCors(Response.json({ error: 'Unauthorized pose stream' }, { status: 401 }));
            }
            const doResp = await stub.fetch('https://evo.internal/pose', {
              method: 'POST',
              headers: request.headers,
              body: request.body,
            });
            return withCors(new Response(doResp.body, { status: doResp.status, headers: doResp.headers }));
          }

          if (sub === '' && request.method === 'GET') {
            const doResp = await stub.fetch('https://evo.internal/state');
            return withCors(new Response(doResp.body, { status: doResp.status, headers: doResp.headers }));
          }
        }

        return withCors(Response.json({ error: 'Evolution API route not found' }, { status: 404 }));
      } catch (err) {
        return withCors(
          Response.json(
            { error: err instanceof Error ? err.message : String(err) },
            { status: 500 },
          ),
        );
      }
    }

    if (
      request.method === 'GET' &&
      (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/g/'))
    ) {
      const indexReq = new Request(new URL('/', request.url), { method: 'GET' });
      const assetResp = await env.ASSETS.fetch(indexReq);
      if (assetResp.headers.get('Content-Type')?.toLowerCase().includes('text/html')) {
        const gMatch = url.pathname.match(/^\/g\/([^/]+)/);
        const rawToken =
          (gMatch ? gMatch[1] : null) ??
          url.searchParams.get('gene') ??
          url.searchParams.get('preset');
        const rawTune = url.searchParams.get('tune');
        const { loadout, geneHex } = resolveLoadoutFromUrlToken(rawToken ?? '0x00000018', rawTune);
        const specLabel = ARCHETYPE_SPECS[loadout.archetype].label;
        const title = rawToken
          ? `${geneHex} · ${specLabel} (${loadout.drivetrain.toUpperCase()}) — Kolmogorov Garage`
          : 'Kolmogorov Garage — KHR Physics & CAD Workbench';
        const desc = `Build, slice, tune CurveLUTs, and race ${geneHex} (${specLabel}, ${loadout.drivetrain.toUpperCase()}) in Rapier WASM + ecctrl ShapeCastWheel.`;
        const ogQuery = rawTune ? `?tune=${encodeURIComponent(rawTune)}` : '';
        const ogImageUrl = `${url.origin}/api/og/${encodeURIComponent(geneHex)}.png${ogQuery}`;
        const safePublicUrl = stripHeadlessTokenFromUrl(url).toString();

        let html = await assetResp.text();
        html = html
          .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(title)}</title>`)
          .replace(
            /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:title" content="${escapeHtmlAttr(title)}" />`,
          )
          .replace(
            /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:description" content="${escapeHtmlAttr(desc)}" />\n    <meta property="og:url" content="${escapeHtmlAttr(safePublicUrl)}" />`,
          )
          .replace(
            /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
            `<meta property="og:image" content="${escapeHtmlAttr(ogImageUrl)}" />\n    <meta property="og:image:secure_url" content="${escapeHtmlAttr(ogImageUrl)}" />`,
          )
          .replace(
            /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
            `<meta name="twitter:title" content="${escapeHtmlAttr(title)}" />\n    <meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />\n    <meta name="twitter:image" content="${escapeHtmlAttr(ogImageUrl)}" />`,
          );

        const headers = new Headers(assetResp.headers);
        headers.set('Content-Type', 'text/html; charset=utf-8');
        return new Response(html, { status: assetResp.status, headers });
      }
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
