import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 8788);
const APP_URL = process.env.EVO_APP_URL ?? 'https://khr-garage.optimuspi.workers.dev';
const ROOM_ID = process.env.EVO_ROOM_ID ?? 'daily';

export interface BrowserPageLike {
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  goto(url: string, opts?: { waitUntil?: string }): Promise<unknown>;
  on(event: string, listener: (arg: unknown) => void): void;
  close(): Promise<void>;
}

export interface BrowserLike {
  newPage(): Promise<BrowserPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightLike {
  chromium: {
    launch(opts?: { headless?: boolean; args?: string[] }): Promise<BrowserLike>;
  };
}

let activeBrowser: BrowserLike | null = null;
let targetUrl: string | null = null;

export function buildHeadlessRunnerTargets(
  appUrl: string,
  roomId: string,
  headlessToken?: string,
): { publicUrl: string; navigationUrl: string; extraHeaders: Record<string, string> | null } {
  const cleanBase = `${appUrl.replace(/\/$/, '')}/?mode=evolve&room=${encodeURIComponent(roomId)}`;
  const token = headlessToken?.trim();
  if (!token) {
    return { publicUrl: cleanBase, navigationUrl: cleanBase, extraHeaders: null };
  }
  return {
    publicUrl: cleanBase,
    navigationUrl: `${cleanBase}&headlessToken=${encodeURIComponent(token)}`,
    extraHeaders: { Authorization: `Bearer ${token}` },
  };
}

async function startRealEngineHeadlessBrowser(): Promise<void> {
  const dynImport = new Function('m', 'return import(m)') as (m: string) => Promise<PlaywrightLike>;
  const pw = await dynImport('playwright');
  const browser = await pw.chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  activeBrowser = browser;
  const page = await browser.newPage();
  page.on('pageerror', (err) => {
    console.error('[sim-worker] pageerror:', err);
  });

  const targets = buildHeadlessRunnerTargets(APP_URL, ROOM_ID, process.env.EVO_HEADLESS_TOKEN);
  if (targets.extraHeaders) {
    await page.setExtraHTTPHeaders(targets.extraHeaders);
  }
  targetUrl = targets.publicUrl;
  await page.goto(targets.navigationUrl, { waitUntil: 'networkidle' });
  console.log(`[sim-worker] real @khr3/core + ecctrl runner attached to ${targets.publicUrl}`);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (url.pathname === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        engine: '@khr3/core + @pinkaphant/ecctrl (real browser WASM)',
        attached: Boolean(activeBrowser),
        targetUrl,
      }),
    );
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule && process.env.EVO_SKIP_LISTEN !== '1') {
  server.listen(PORT, () => {
    console.log(`[sim-worker] listening on http://0.0.0.0:${PORT}`);
    if (process.env.EVO_AUTORUN !== '0') {
      startRealEngineHeadlessBrowser().catch((err) => {
        console.warn(
          '[sim-worker] playwright not started (install playwright to run headless Chromium):',
          String(err),
        );
      });
    }
  });
}
