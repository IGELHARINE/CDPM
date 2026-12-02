// Tailscale 연결 정보 (원격 슬롯용). Tailscale 프로그램(tailscale CLI)에 물어서 읽기만 한다. 설정은 바꾸지 않는다.
// 같은 Tailscale 계정으로 로그인한 기기끼리만 원격 슬롯을 주고받는다: 보낸 기기가 누구 것인지는 whois로 확인한다.
import { execFile } from 'node:child_process';
import fs from 'node:fs';

export interface TsNode {
  /** 화면에 보일 이름 (DNS 이름 첫 부분, 예: desktop-ab12cd3) */
  name: string;
  hostName: string;
  ips: string[];
  online: boolean;
  userId: string;
  os: string;
  /** 전체 DNS 이름 (예: desktop-ab12cd3.tail1234.ts.net). 없으면 빈 글자 */
  dns: string;
}

export interface TsStatus {
  self: TsNode;
  peers: TsNode[];
  /** 로그인한 계정 (예: name@gmail.com) */
  login: string;
}

const CANDIDATES = process.platform === 'win32'
  ? [`${process.env.ProgramFiles ?? 'C:\\Program Files'}\\Tailscale\\tailscale.exe`, `${process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'}\\Tailscale\\tailscale.exe`]
  : process.platform === 'darwin'
    ? ['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']
    : ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'];

let cliPath: string | null = null;

/**
 * tailscale 실행 파일. 없으면 null. CDPM_TAILSCALE로 직접 지정할 수 있다.
 * 찾은 경로만 기억한다: "없다"를 기억하면, 옵저버·serve를 켜 둔 채 Tailscale을 깔았을 때 꺼질 때까지 계속 "미설치"로 보인다 (실제로 겪음).
 * 기억한 경로가 사라지면(삭제·옮김) 다시 찾는다.
 */
export function tailscaleCli(): string | null {
  const env = process.env.CDPM_TAILSCALE;
  if (env && fs.existsSync(env)) return (cliPath = env);
  if (cliPath && fs.existsSync(cliPath)) return cliPath;
  cliPath = CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
  return cliPath;
}

function run(args: string[], timeoutMs = 4000): Promise<string> {
  const cli = tailscaleCli();
  if (!cli) return Promise.reject(new Error('Tailscale is not installed'));
  return new Promise((resolve, reject) => {
    execFile(cli, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** DNS 이름 첫 부분을 기기 이름으로 (한글·공백이 섞인 HostName보다 치기 쉽다) */
export function nodeName(dnsName: string | undefined, hostName: string | undefined): string {
  const first = (dnsName ?? '').split('.')[0];
  const base = first || (hostName ?? '');
  return base.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'pc';
}

/**
 * 화면에 보일 기기 이름. Tailscale 관리 화면에서 기기 이름을 바꾸면 DNS 이름만 바뀐다 → 그때는 바꾼 이름(DNS 이름 첫 부분)을,
 * 안 바꿨으면 그 PC의 원래 이름(예: "홍길동의 MacBook Pro", "DESKTOP-AB12CD3")을 보여 준다.
 */
export function displayName(dnsName: string | undefined, hostName: string | undefined): string {
  const label = (dnsName ?? '').split('.')[0];
  const host = hostName ?? '';
  const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!label) return host;
  if (!host || squash(label) !== squash(host)) return label;
  return host;
}

function toNode(p: any): TsNode {
  return {
    name: nodeName(p?.DNSName, p?.HostName),
    hostName: displayName(p?.DNSName, p?.HostName),
    ips: Array.isArray(p?.TailscaleIPs) ? p.TailscaleIPs.map(String) : [],
    online: !!p?.Online,
    userId: String(p?.UserID ?? ''),
    os: String(p?.OS ?? ''),
    dns: String(p?.DNSName ?? '').replace(/\.$/, '').toLowerCase(),
  };
}

/** status --json을 읽기 좋게. 시험용으로 따로 뺐다. */
export function parseStatus(json: any): TsStatus | null {
  if (!json || json.BackendState !== 'Running' || !json.Self) return null;
  const self = { ...toNode(json.Self), online: true };
  const peers = Object.values(json.Peer ?? {}).map(toNode);
  const login = String(json.User?.[String(json.Self.UserID)]?.LoginName ?? '');
  return { self, peers, login };
}

/**
 * Tailscale 상태 (옵저버 안내용)
 * missing: 설치 안 됨, notRunning: 앱·서비스가 꺼짐, needsLogin: 로그아웃(로그인 만료 포함), needsApproval: 관리자 승인 대기,
 * stopped: 로그인은 됐지만 연결을 꺼 둠, starting: 연결 중, on: 연결됨
 */
export type TsState = 'missing' | 'notRunning' | 'needsLogin' | 'needsApproval' | 'stopped' | 'starting' | 'on';

export function stateOf(backend: string | undefined): TsState {
  switch (backend) {
    case 'Running': return 'on';
    case 'NeedsLogin': return 'needsLogin';
    case 'NeedsMachineAuth': return 'needsApproval';
    case 'Stopped': return 'stopped';
    default: return 'starting';
  }
}

let stateCache: { at: number; state: TsState; login: string } | undefined;

/** 지금 Tailscale이 어떤 상태인지 (5초 기억) */
export async function tailscaleState(): Promise<{ state: TsState; login: string }> {
  if (stateCache && Date.now() - stateCache.at < 5000) return stateCache;
  let state: TsState;
  let login = '';
  if (!tailscaleCli()) state = 'missing';
  else {
    try {
      const j = JSON.parse(await run(['status', '--json']));
      state = stateOf(j?.BackendState);
      login = String(j?.User?.[String(j?.Self?.UserID)]?.LoginName ?? '');
    } catch {
      // 앱·서비스가 꺼져 있으면 CLI가 붙지 못하고 실패한다
      state = 'notRunning';
    }
  }
  stateCache = { at: Date.now(), state, login };
  return stateCache;
}

/** Tailscale 앱을 연다 (꺼져 있을 때 켜기, 연결 켜기). 맥: 앱 실행, 윈도우: 트레이 앱 실행 */
export async function openTailscaleApp(): Promise<string | undefined> {
  const { execFile, spawn } = await import('node:child_process');
  stateCache = undefined;
  statusCache = undefined;
  if (process.platform === 'darwin') {
    return new Promise((r) => execFile('open', ['-a', 'Tailscale'], (e) => r(e ? 'Could not open the Tailscale app.' : undefined)));
  }
  if (process.platform === 'win32') {
    const exe = `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\Tailscale\\tailscale-ipn.exe`;
    if (!fs.existsSync(exe)) return 'Could not find the Tailscale app.';
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return undefined;
  }
  return 'Start Tailscale with: sudo tailscale up';
}

let statusCache: { at: number; value: TsStatus | null } | undefined;

/** Tailscale이 켜져 있고 로그인돼 있으면 내 기기와 다른 기기 목록. 아니면 null. 5초 동안은 다시 묻지 않는다. */
export async function tailscaleStatus(): Promise<TsStatus | null> {
  if (statusCache && Date.now() - statusCache.at < 5000) return statusCache.value;
  let value: TsStatus | null = null;
  try {
    value = parseStatus(JSON.parse(await run(['status', '--json'])));
  } catch {
    value = null;
  }
  statusCache = { at: Date.now(), value };
  return value;
}

/** 다음 번에 Tailscale에 새로 묻게 한다 (관제 화면을 새로 열 때) */
export function forgetStatus() {
  statusCache = undefined;
  stateCache = undefined;
}

/** 내 계정의 기기 (태그로 등록된 서버 기기 등은 빼고) */
export function sameUser(status: TsStatus, userId: string): boolean {
  return !!userId && userId === status.self.userId;
}

export interface WhoIs {
  name: string;
  userId: string;
  tagged: boolean;
}

/** whois --json 결과에서 필요한 것만. 시험용으로 따로 뺐다. */
export function parseWhois(json: any): WhoIs | null {
  const node = json?.Node;
  if (!node) return null;
  return {
    name: nodeName(node.Name, node.Hostinfo?.Hostname),
    userId: String(node.User ?? ''),
    tagged: Array.isArray(node.Tags) && node.Tags.length > 0,
  };
}

const whoisCache = new Map<string, { at: number; value: WhoIs | null }>();

/** 이 Tailscale 주소가 어느 기기·누구 것인지. 모르면 null. 1분 동안 기억한다. */
export async function whois(ip: string): Promise<WhoIs | null> {
  const hit = whoisCache.get(ip);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value: WhoIs | null = null;
  try {
    value = parseWhois(JSON.parse(await run(['whois', '--json', ip])));
  } catch {
    value = null;
  }
  if (whoisCache.size > 200) whoisCache.clear();
  whoisCache.set(ip, { at: Date.now(), value });
  return value;
}

/**
 * 로그인 시작: `tailscale login`이 주는 로그인 주소를 돌려준다 (사람이 그 주소에서 구글·깃허브 등으로 로그인한다).
 * 프로그램은 로그인이 끝나거나 2분이 지나면 스스로 끝난다. 맥에서 Tailscale 앱이 꺼져 있으면 먼저 켠다.
 */
export async function startLogin(): Promise<{ url?: string; done?: boolean; error?: string }> {
  const cli = tailscaleCli();
  if (!cli) return { error: 'Tailscale is not installed.' };
  const { spawn } = await import('node:child_process');
  const once = () => new Promise<{ url?: string; done?: boolean; error?: string }>((resolve) => {
    const p = spawn(cli, ['login', '--timeout=120s'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => resolve({ error: out.trim().slice(-200) || 'No sign-in address came back.' }), 15_000);
    const scan = (d: Buffer) => {
      out += d.toString();
      const m = /https:\/\/login\.tailscale\.com\/[^\s]+/.exec(out);
      if (m) { clearTimeout(timer); resolve({ url: m[0] }); }
    };
    p.stdout.on('data', scan);
    p.stderr.on('data', scan);
    p.on('exit', (code) => { clearTimeout(timer); resolve(code === 0 ? { done: true } : { error: out.trim().slice(-200) || `tailscale login ended (${code}).` }); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ error: e.message }); });
  });
  let r = await once();
  if (r.error && process.platform === 'darwin' && /not running|failed to connect|connection refused|is Tailscale running/i.test(r.error)) {
    const { execFile } = await import('node:child_process');
    await new Promise((res) => execFile('open', ['-a', 'Tailscale'], () => res(undefined)));
    await new Promise((res) => setTimeout(res, 4000));
    r = await once();
  }
  statusCache = undefined;
  stateCache = undefined;
  return r;
}

/** Tailscale 주소(100.64.0.0/10)인지 */
export function isTailscaleIPv4(ip: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}
