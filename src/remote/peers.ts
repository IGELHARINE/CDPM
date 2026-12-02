// 원격 PC 찾기·연결 (내 쪽). 같은 Tailscale 계정의 켜진 기기 중 `cdpm serve`가 돌고 있는 것을 원격 PC로 본다.
// 원격 슬롯 조작은 CDP를 직접 열지 않고, 원격 PC의 CDPM에 같은 MCP 도구 호출을 그대로 넘긴다 (CDP는 그 PC 밖으로 나가지 않는다).
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { getClientName } from '../client-info.js';
import { cdpmHome } from '../paths.js';
import { VERSION } from '../version.js';
import { isTailscaleIPv4, sameUser, tailscaleStatus, type TsNode } from './tailscale.js';

/** `cdpm serve`가 기다리는 포트 (양쪽이 같아야 한다) */
export const SERVE_PORT = Number(process.env.CDPM_SERVE_PORT) || 14980;
/** 브라우저(웹 페이지)는 이 머리말을 마음대로 못 붙인다 (붙이려면 사전 확인을 거치는데 serve가 거절한다) */
export const SERVE_HEADER = 'x-cdpm';

export interface RemotePc {
  /** Tailscale 기기 이름 (예: desktop-ab12cd3) */
  name: string;
  /** 사용자가 붙인 짧은 이름 (예: office). 없으면 name */
  alias: string;
  /** 그 PC의 실제 이름 (Tailscale에 나오는 기기 이름, 예: DESKTOP-AB12CD3) */
  hostName: string;
  ip: string;
  os: string;
  version: string;
  /** 그 PC의 CDPM이 할 수 있는 것 (옛 버전이면 옵저버가 없을 수 있다) */
  features: string[];
}

// ---------- 별명 ----------

const aliasFile = () => path.join(cdpmHome(), 'remotes.json');

export function readAliases(): Record<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(aliasFile(), 'utf8')) as { aliases?: Record<string, string> };
    return j.aliases && typeof j.aliases === 'object' ? j.aliases : {};
  } catch {
    return {};
  }
}

export const ALIAS_RE = /^[a-z][a-z0-9-]{0,23}$/;

/** 기기에 별명 붙이기 (alias가 비면 지우기) */
export function setAlias(name: string, alias: string | null) {
  const all = readAliases();
  if (alias) {
    for (const [k, v] of Object.entries(all)) if (v === alias && k !== name) delete all[k];
    all[name] = alias;
  } else delete all[name];
  fs.mkdirSync(cdpmHome(), { recursive: true });
  fs.writeFileSync(aliasFile(), JSON.stringify({ aliases: all }, null, 2));
  cache = undefined;
}

// ---------- 찾기 ----------

/** 원격 슬롯 표기 "office:3" */
export const REMOTE_SLOT_RE = /^([a-z0-9][a-z0-9-]{0,62}):(\d{1,2})$/i;

export function parseRemoteSlot(v: unknown): { pc: string; slot: number } | null {
  if (typeof v !== 'string') return null;
  const m = REMOTE_SLOT_RE.exec(v.trim());
  return m ? { pc: m[1].toLowerCase(), slot: Number(m[2]) } : null;
}

async function hello(ip: string, timeoutMs = 1500): Promise<{ version: string; name: string; os: string; features: string[] } | null> {
  try {
    const res = await fetch(`http://${ip}:${SERVE_PORT}/cdpm/hello`, { headers: { [SERVE_HEADER]: '1' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const j = (await res.json()) as { cdpm?: boolean; version?: string; name?: string; os?: string; features?: unknown };
    return j.cdpm ? { version: String(j.version ?? '?'), name: String(j.name ?? ''), os: String(j.os ?? ''), features: Array.isArray(j.features) ? j.features.map(String) : ['mcp'] } : null;
  } catch {
    return null;
  }
}

let cache: { at: number; list: RemotePc[] } | undefined;

/** 시험용: 이 주소들을 원격 PC로 본다 (Tailscale 없이). "name@127.0.0.1" */
function testPeers(): TsNode[] | null {
  const v = process.env.CDPM_TEST_REMOTES;
  if (!v) return null;
  return v.split(',').filter(Boolean).map((s) => {
    const [name, ip] = s.split('@');
    return { name, hostName: name, ips: [ip], online: true, userId: 'test', os: 'test' };
  });
}

/** 같은 계정의 켜진 기기 중 cdpm serve가 도는 PC 목록. 30초 동안 기억한다 (force: 다시 찾기). */
export async function findRemotes(force = false): Promise<RemotePc[]> {
  // 미리보기는 실제 기기에 붙지 않는다 (그 PC 화면이 미리보기에 섞이지 않게)
  if (process.env.CDPM_PREVIEW_TAILSCALE) return [];
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.list;
  let peers = testPeers();
  if (!peers) {
    const st = await tailscaleStatus();
    peers = st ? st.peers.filter((p) => p.online && sameUser(st, p.userId)) : [];
  }
  const aliases = readAliases();
  const found = await Promise.all(peers.map(async (p) => {
    const ip = p.ips.find((x) => isTailscaleIPv4(x) || x === '127.0.0.1');
    if (!ip) return null;
    const h = await hello(ip);
    return h ? { name: p.name, alias: aliases[p.name] ?? p.name, hostName: p.hostName || p.name, ip, os: h.os || p.os, version: h.version, features: h.features } : null;
  }));
  const list = found.filter((x): x is RemotePc => !!x).sort((a, b) => a.alias.localeCompare(b.alias));
  cache = { at: Date.now(), list };
  return list;
}

const osName = (os: string) => ({ windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS' } as Record<string, string>)[os.toLowerCase()] ?? os;

export interface PcOverview {
  tailscale: import('./tailscale.js').TsState;
  login?: string;
  self?: { name: string; hostName: string; os: string };
  /** 같은 계정의 다른 기기 (serve: cdpm serve가 켜져 있어 슬롯을 볼 수 있음) */
  pcs: { name: string; hostName: string; os: string; online: boolean; serve: boolean; version?: string; /** cdpm serve는 켜져 있지만 옵저버가 없는 옛 CDPM */ old?: boolean }[];
}

const PREVIEW_STATES = ['missing', 'notRunning', 'needsLogin', 'needsApproval', 'stopped', 'starting', 'alone', 'noserve'];

/** 옵저버 사이드바용: Tailscale 상태와 내 기기 목록 */
export async function pcOverview(): Promise<PcOverview> {
  // 미리보기용: 여러 상태를 실제로 만들지 않고 보여 준다
  const pv = process.env.CDPM_PREVIEW_TAILSCALE;
  if (pv && PREVIEW_STATES.includes(pv)) {
    if (pv === 'alone') return { tailscale: 'on', login: 'me@example.com', pcs: [] };
    if (pv === 'noserve') return { tailscale: 'on', login: 'me@example.com', pcs: [{ name: 'desktop-office', hostName: 'DESKTOP-OFFICE', os: 'Windows', online: true, serve: false }, { name: 'home-pc', hostName: 'HOME-PC', os: 'Windows', online: false, serve: false }] };
    return { tailscale: pv as PcOverview['tailscale'], ...(pv === 'stopped' || pv === 'needsApproval' ? { login: 'me@example.com' } : {}), pcs: [] };
  }
  const tp = testPeers();
  if (tp) {
    const found = await findRemotes();
    return { tailscale: 'on', login: 'test', self: { name: 'this', hostName: 'This PC', os: process.platform }, pcs: tp.map((p) => { const r = found.find((f) => f.name === p.name); return { name: p.name, hostName: p.hostName, os: r?.os ?? '', online: true, serve: !!r, version: r?.version }; }) };
  }
  const { tailscaleState } = await import('./tailscale.js');
  const ts = await tailscaleState();
  if (ts.state !== 'on') return { tailscale: ts.state, ...(ts.login ? { login: ts.login } : {}), pcs: [] };
  const st = await tailscaleStatus();
  if (!st) return { tailscale: 'starting', pcs: [] };
  const found = await findRemotes();
  const pcs = st.peers.filter((p) => sameUser(st, p.userId)).map((p) => {
    const r = found.find((f) => f.name === p.name);
    return { name: p.name, hostName: p.hostName || p.name, os: r?.os || osName(p.os), online: p.online, serve: !!r, ...(r ? { version: r.version, ...(r.features.includes('observe') ? {} : { old: true }) } : {}) };
  }).sort((a, b) => Number(b.serve) - Number(a.serve) || Number(b.online) - Number(a.online) || a.hostName.localeCompare(b.hostName));
  return { tailscale: 'on', login: st.login, self: { name: st.self.name, hostName: st.self.hostName || st.self.name, os: st.self.os }, pcs };
}

/** 별명이나 기기 이름으로 원격 PC 찾기. 못 찾으면 한 번 새로 찾아본다. */
export async function resolvePc(key: string): Promise<RemotePc | null> {
  const match = (l: RemotePc[]) => l.find((r) => r.alias === key || r.name === key) ?? null;
  return match(await findRemotes()) ?? match(await findRemotes(true));
}

// ---------- 연결 ----------

const clients = new Map<string, Promise<Client>>();

async function connect(pc: RemotePc): Promise<Client> {
  const client = new Client({ name: getClientName() || 'cdpm-remote', version: VERSION });
  const transport = new StreamableHTTPClientTransport(new URL(`http://${pc.ip}:${SERVE_PORT}/mcp`), {
    requestInit: { headers: { [SERVE_HEADER]: '1' } },
  });
  client.onclose = () => clients.delete(pc.ip);
  await client.connect(transport);
  return client;
}

function clientOf(pc: RemotePc): Promise<Client> {
  let c = clients.get(pc.ip);
  if (!c) {
    c = connect(pc);
    c.catch(() => clients.delete(pc.ip));
    clients.set(pc.ip, c);
  }
  return c;
}

/** 원격 PC에 도구 호출을 넘긴다. 연결이 끊겼으면 한 번 다시 붙어서 한 번 더 해 본다. */
export async function callRemote(pc: RemotePc, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  // browser_wait·slot_inbox(wait)는 10분까지 걸릴 수 있다
  const opts = { timeout: 15 * 60_000 };
  try {
    return (await (await clientOf(pc)).callTool({ name, arguments: args }, undefined, opts)) as CallToolResult;
  } catch (e) {
    const old = clients.get(pc.ip);
    clients.delete(pc.ip);
    await old?.then((c) => c.close()).catch(() => undefined);
    if (!/fetch failed|ECONNRESET|socket|session|404|closed/i.test(String((e as Error)?.message ?? e))) throw e;
    return (await (await clientOf(pc)).callTool({ name, arguments: args }, undefined, opts)) as CallToolResult;
  }
}

/** 결과 글의 "[Slot 3]"을 "[Slot office:3]"로 (어느 PC 슬롯인지 헷갈리지 않게) */
export function relabel(result: CallToolResult, alias: string): CallToolResult {
  const content = (result.content ?? []).map((c) =>
    c.type === 'text' ? { ...c, text: c.text.replace(/\[Slot (\d{1,2})\]/g, `[Slot ${alias}:$1]`) } : c);
  return { ...result, content };
}
