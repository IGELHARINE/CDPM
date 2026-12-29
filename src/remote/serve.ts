// `cdpm serve`: 이 PC의 슬롯을 같은 Tailscale 계정의 다른 PC가 쓰게 연다.
// 보안:
// - Tailscale 주소(100.x)에서만 기다린다. 공용 와이파이 등 다른 네트워크 쪽에는 열지 않는다.
// - 요청마다 보낸 기기를 Tailscale에 물어(whois) 같은 계정의 기기만 받는다 (태그로 등록된 기기, 공유받은 남의 기기는 거절).
// - 웹 페이지가 보내는 요청(Origin·Sec-Fetch 머리말이 붙음)과 x-cdpm 머리말이 없는 요청은 거절한다
//   (내 노트북 브라우저에서 연 악성 페이지가 몰래 이 주소로 요청하는 것을 막는다). Host 머리말도 확인한다 (DNS 리바인딩 방지).
// - CDP(크롬 조종 통로)는 이 PC 밖으로 내보내지 않는다. CDPM 도구 호출만 받는다.
// - 공유할 슬롯·도구를 정할 수 있고(--slots, --allow), 받은 명령은 이 창에 모두 찍는다.
import { markSelfCdpm } from '../chrome/foreign.js';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { isClaudeCode, setClientName } from '../client-info.js';
import { CdpmError } from '../errors.js';
import { registerTools, serverInstructions } from '../tools/register.js';
import { installedVersion, isOutdated, VERSION } from '../version.js';
import { ensureWatchServer } from '../watch/command.js';
import { startWatchServer, WATCH_PORT } from '../watch/server.js';
import { SERVE_HEADER, SERVE_PORT } from './peers.js';
import { isTailscaleIPv4, tailscaleCli, tailscaleStatus, whois } from './tailscale.js';
import { wrapServe, type ServePolicy } from './wrap.js';

export interface ServeOptions {
  policy: ServePolicy;
  port?: number;
  /** 폰 등 내 다른 기기의 브라우저에서 여는 옵저버 포트 (기본 14900, null이면 안 연다) */
  observePort?: number | null;
  /** 그 옵저버가 넘겨줄 이 PC의 관제 서버 포트 (기본 14900, 시험용) */
  watchPort?: number;
  log?: (line: string) => void;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  ip: string;
  lastAt: number;
}

const MAX_BODY = 20 * 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function deny(res: http.ServerResponse, code: number, text: string) {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

/** 시험 전용: Tailscale 없이 127.0.0.1에서 (whois 확인 없이) 연다 */
const TEST_LOCAL = process.env.CDPM_TEST_SERVE_LOCAL === '1';

export async function startServe(opts: ServeOptions): Promise<{ host: string; port: number; observePort: number | null; name: string; close: () => Promise<void> }> {
  markSelfCdpm(); // 다른 CDPM이 이 프로세스를 다른 자동화 프로그램으로 잘못 알지 않게
  const port = opts.port ?? SERVE_PORT;
  const log = opts.log ?? ((l: string) => console.log(`[${new Date().toLocaleString()}] ${l}`));
  let host: string;
  let selfUser = '';
  let selfName = 'test';
  let selfDns = '';
  if (TEST_LOCAL) {
    host = '127.0.0.1';
  } else {
    if (!tailscaleCli()) throw new CdpmError('Tailscale이 설치돼 있지 않아요. https://tailscale.com/download 에서 설치하고 로그인한 뒤 다시 실행하세요.');
    const st = await tailscaleStatus();
    if (!st) throw new CdpmError('Tailscale이 꺼져 있거나 로그인돼 있지 않아요. Tailscale을 켜고 로그인한 뒤 다시 실행하세요.');
    const ip = st.self.ips.find(isTailscaleIPv4);
    if (!ip) throw new CdpmError('이 PC의 Tailscale 주소(100.x)를 찾지 못했어요.');
    host = ip;
    selfUser = st.self.userId;
    selfName = st.self.name;
    selfDns = st.self.dns;
  }

  const sessions = new Map<string, Session>();
  // 오래 쓰지 않은 연결은 닫는다 (상대 PC가 꺼지거나 잠들어도 쌓이지 않게)
  const idle = setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.lastAt > 30 * 60_000) void s.transport.close().catch(() => undefined), sessions.delete(id);
  }, 60_000);
  idle.unref();
  // 켜 둔 사이 이 PC의 CDPM이 업데이트되면 한 번 알린다 (그동안은 옛 코드 그대로 안전하게 계속 돈다. 다시 켜면 새 버전)
  let toldUpdate = false;
  const upd = setInterval(() => {
    if (!toldUpdate && isOutdated()) { toldUpdate = true; log(`CDPM was updated to ${installedVersion()} on this PC. This server (${VERSION}) switches to the new version by itself within a minute.`); }
  }, 30_000);
  upd.unref();

  async function peerOf(ip: string): Promise<string | null> {
    if (TEST_LOCAL) return ip === '127.0.0.1' ? 'test-peer' : null;
    if (!isTailscaleIPv4(ip)) return null;
    const who = await whois(ip);
    if (!who || who.tagged || who.userId !== selfUser) return null;
    return who.name;
  }

  const told = new Set<string>();

  // ── 옵저버: 이 PC 안에 옵저버를 하나 띄워 두고(127.0.0.1), 공유 슬롯의 상태·화면만 걸러 내보낸다 ──
  let watch: Promise<{ port: number; token: string; close: (exit?: boolean) => void }> | undefined;
  const shared = (n: unknown) => typeof n === 'number' && (!opts.policy.slots || opts.policy.slots.has(n));
  // 옵저버 부품은 처음부터 불러 둔다 (켜 둔 사이 CDPM이 업데이트돼도 옛 코드와 새 파일이 섞이지 않게)
  const watchOf = () => (watch ??= startWatchServer(0, { embedded: true }));

  async function observe(req: http.IncomingMessage, res: http.ServerResponse, url: URL, peer: string) {
    const w = await watchOf();
    if (url.pathname === '/observe/events' && req.method === 'GET') {
      const only = opts.policy.slots ? `&slots=${[...opts.policy.slots].join(',')}` : '';
      const ctrl = new AbortController();
      req.on('close', () => ctrl.abort());
      const up = await fetch(`http://127.0.0.1:${w.port}/events?token=${w.token}${only}`, { signal: ctrl.signal }).catch(() => undefined);
      if (!up?.ok || !up.body) return deny(res, 502, 'observer not available');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      log(`${peer}: observer opened`);
      req.on('close', () => log(`${peer}: observer closed`));
      const dec = new TextDecoder();
      let buf = '';
      try {
        for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1] ?? '';
            const raw = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            let out: string | null = block;
            if (ev === 'state') {
              // 공유 슬롯 중 켜진 것만 (꺼진 공유 슬롯을 빈 칸으로 늘어놓지 않게)
              const list = (JSON.parse(raw) as { no: number; running: boolean }[]).filter((x) => shared(x.no) && x.running);
              out = `event: state\ndata: ${JSON.stringify(list)}`;
            } else if (ev === 'frame' || ev === 'activity') {
              if (!shared((JSON.parse(raw) as { slot: number }).slot)) out = null;
            }
            if (out) res.write(`${out}\n\n`);
          }
        }
      } catch {
        // 끊김
      }
      res.end();
      return;
    }
    const m = /^\/observe(\/api\/(?:tab|slot|move|view))$/.exec(url.pathname);
    if (!m || req.method !== 'POST') return deny(res, 404, 'not found');
    const body = ((await readBody(req)) ?? {}) as Record<string, unknown>;
    for (const k of ['slot', 'from', 'to'] as const) {
      if (k in body && !shared(Number(body[k]))) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, status: 'failed', message: `Slot ${String(body[k])} is not shared from this PC.`, notes: [] }));
        return;
      }
    }
    if (m[1] === '/api/view') {
      body.slots = opts.policy.slots ? [...opts.policy.slots] : [];   // 공유 슬롯만 본다 (다른 슬롯 탭에는 붙지도 않게)
      if (Array.isArray(body.skip)) body.skip = body.skip.filter((n) => shared(Number(n)));
    } else {
      log(`${peer}: observer ${m[1].slice(5)} ${String(body.action ?? 'move')} slot ${String(body.slot ?? `${String(body.from)}→${String(body.to)}`)}`);
    }
    const r = await fetch(`http://127.0.0.1:${w.port}${m[1]}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cdpm-watch': w.token }, body: JSON.stringify(body) });
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(await r.text());
  }

  const server = http.createServer(async (req, res) => {
    const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    try {
      // 웹 페이지에서 온 요청은 받지 않는다 (브라우저는 Origin이나 Sec-Fetch-Site를 붙인다. Node의 fetch는 Sec-Fetch-Mode만 붙여서 그건 보지 않는다).
      // 게다가 x-cdpm 같은 머리말은 웹 페이지가 사전 확인(OPTIONS) 없이 못 붙이는데, 여기선 사전 확인을 받아 주지 않는다.
      if (req.headers.origin || req.headers['sec-fetch-site']) return deny(res, 403, 'forbidden');
      if (req.headers[SERVE_HEADER] !== '1') return deny(res, 403, 'forbidden');
      if (req.headers.host !== `${host}:${port}`) return deny(res, 403, 'forbidden');
      const peer = await peerOf(ip);
      if (!peer) {
        if (!told.has(ip)) {
          told.add(ip);
          log(`${ip}: refused (not a device on this Tailscale account)`);
        }
        return deny(res, 403, 'forbidden');
      }
      const url = new URL(req.url ?? '/', `http://${host}`);
      if (url.pathname === '/cdpm/hello' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ cdpm: true, version: VERSION, features: ['mcp', 'observe'], ...(isOutdated() ? { installed: installedVersion() } : {}), name: selfName, os: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux' }));
        return;
      }
      if (url.pathname.startsWith('/observe/')) return void (await observe(req, res, url, peer));
      if (url.pathname !== '/mcp') return deny(res, 404, 'not found');

      const sid = req.headers['mcp-session-id'];
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      if (typeof sid === 'string' && sessions.has(sid)) {
        const s = sessions.get(sid)!;
        // 연결은 처음 맺은 기기만 쓸 수 있다
        if (s.ip !== ip) return deny(res, 403, 'forbidden');
        s.lastAt = Date.now();
        await s.transport.handleRequest(req, res, body);
        return;
      }
      if (sid || req.method !== 'POST' || !isInitializeRequest(body)) return deny(res, 404, 'unknown session');

      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, { transport, ip, lastAt: Date.now() });
          log(`${peer} connected`);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId && sessions.delete(transport.sessionId)) log(`${peer} disconnected`);
      };
      const mcp = new McpServer({ name: 'cdpm', version: VERSION }, { instructions: serverInstructions(false) });
      const inner = mcp.server as unknown as { _oninitialize: (req: any) => Promise<unknown>; _instructions?: string };
      const onInit = inner._oninitialize.bind(inner);
      inner._oninitialize = (r: any) => {
        // 상대 쪽 클라이언트(Claude Code 등)에 맞는 안내·거절 문구를 쓰게
        setClientName(r?.params?.clientInfo?.name);
        inner._instructions = serverInstructions(r?.params?.clientInfo?.name ?? '');
        return onInit(r);
      };
      wrapServe(mcp, opts.policy, peer, log);
      registerTools(mcp);
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) deny(res, 400, 'bad request');
      log(`${ip}: error ${(e as Error)?.message ?? e}`);
    }
  });
  // ── 폰(또는 내 다른 기기)의 브라우저로 여는 옵저버 ──
  // Tailscale 주소의 14900을 열고, 받은 것을 이 PC의 관제 서버(127.0.0.1:14900)로 그대로 넘긴다 → PC에서 보는 옵저버와 같은 화면.
  // 지키는 것: 같은 계정 기기만(whois), 이 PC 이름으로 부른 것만(Host, DNS 리바인딩 방지), 다른 사이트에서 몰래 부른 요청은 거절(Origin·Sec-Fetch-Site).
  // 화면을 받는 요청·조작 요청은 관제 서버가 페이지에 넣어 준 표(token)가 있어야 하는데, 다른 사이트는 그 페이지를 읽지 못해 표를 모른다.
  async function startPhoneObserver(): Promise<{ server: http.Server; port: number } | null> {
    const phonePort = opts.observePort === undefined ? (TEST_LOCAL ? null : WATCH_PORT) : opts.observePort;
    if (!phonePort) return null;
    const watchPort = opts.watchPort ?? WATCH_PORT;
    const hosts = new Set([host, selfName, selfDns].filter(Boolean).map((h) => `${h.toLowerCase()}:${phonePort}`));
    const ensure = () => ensureWatchServer(watchPort, installedVersion() ?? VERSION);
    const pass = (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer, retry: boolean) => {
      const headers: http.OutgoingHttpHeaders = { host: `127.0.0.1:${watchPort}` };
      for (const k of ['content-type', 'accept', 'x-cdpm-watch', 'cache-control', 'last-event-id'] as const) { const v = req.headers[k]; if (v) headers[k] = v as string; }
      if (body.length) headers['content-length'] = body.length;
      const up = http.request({ host: '127.0.0.1', port: watchPort, method: req.method, path: req.url, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on('error', () => {
        if (retry) return void ensure().then(() => pass(req, res, body, false), () => { if (!res.headersSent) deny(res, 502, 'observer not available'); });
        if (!res.headersSent) deny(res, 502, 'observer not available');
      });
      req.on('close', () => { if (!res.writableEnded) up.destroy(); });
      up.end(body);
    };
    const srv = http.createServer(async (req, res) => {
      const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      try {
        if (!hosts.has(String(req.headers.host ?? '').toLowerCase())) return deny(res, 403, 'forbidden');
        const origin = req.headers.origin;
        if (origin && origin !== `http://${req.headers.host}`) return deny(res, 403, 'forbidden');
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') return deny(res, 403, 'forbidden');
        const peer = await peerOf(ip);
        if (!peer) {
          if (!told.has(ip)) { told.add(ip); log(`${ip}: refused (not a device on this Tailscale account)`); }
          return deny(res, 403, 'forbidden');
        }
        const path = (req.url ?? '/').split('?')[0];
        if (path === '/api/control') return deny(res, 403, 'forbidden');   // Claude가 쓰는 것 (다른 기기에서는 안 씀)
        if (path === '/' && req.method === 'GET') { log(`${peer}: observer opened in a browser`); await ensure(); }
        const chunks: Buffer[] = [];
        if (req.method === 'POST') { for await (const c of req) { chunks.push(c as Buffer); if (chunks.reduce((a, b) => a + b.length, 0) > 200_000) return deny(res, 413, 'too large'); } }
        pass(req, res, Buffer.concat(chunks), true);
      } catch (e) {
        if (!res.headersSent) deny(res, 400, 'bad request');
        log(`${ip}: observer error ${(e as Error)?.message ?? e}`);
      }
    });
    srv.requestTimeout = 0;
    const ok = await new Promise<boolean>((resolve) => {
      srv.once('error', (e: NodeJS.ErrnoException) => { log(`Could not open the observer for other devices on ${host}:${phonePort} (${e.code ?? e.message}). Slots still work.`); resolve(false); });
      srv.listen(phonePort, host, () => resolve(true));
    });
    return ok ? { server: srv, port: phonePort } : null;
  }

  // 오래 기다리는 호출(browser_wait 10분 등)이 끊기지 않게
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' ? new CdpmError(`${host}:${port}를 이미 쓰고 있어요. cdpm serve가 이미 켜져 있는지 확인하세요.`) : e));
    server.listen(port, host, () => resolve());
  });
  const phone = await startPhoneObserver();
  return {
    host,
    port,
    observePort: phone ? phone.port : null,
    name: TEST_LOCAL ? '' : selfName,
    close: async () => {
      if (phone) await new Promise<void>((r) => phone.server.close(() => r()));
      clearInterval(idle);
      clearInterval(upd);
      if (watch) (await watch.catch(() => undefined))?.close(false);
      for (const s of sessions.values()) await s.transport.close().catch(() => undefined);
      sessions.clear();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** "3-7,9" → {3,4,5,6,7,9} */
export function parseSlotSet(spec: string): Set<number> {
  const out = new Set<number>();
  for (const part of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(part);
    if (!m) throw new CdpmError(`슬롯 범위를 못 읽었어요: "${part}" (예: --slots 3-7,9)`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 99 || a > b) throw new CdpmError(`슬롯 범위가 이상해요: "${part}" (1~99)`);
    for (let n = a; n <= b; n++) out.add(n);
  }
  if (!out.size) throw new CdpmError('공유할 슬롯이 없어요 (예: --slots 3-7,9)');
  return out;
}
