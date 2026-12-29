// 슬롯 디버깅 포트에 CDPM이 아닌 프로그램(다른 자동화 도구·스크립트)이 붙었는지 본다.
// 다른 도구는 Chrome 자체를 바꿀 수 있다: 예를 들어 Playwright는 붙자마자 다운로드 관리자를 자기용으로 바꾸고,
// 그러면 슬롯을 다시 켤 때까지 다운로드 목록의 '열기'·'폴더 열기'가 아무 반응이 없다 (사무실 PC에서 실제로 생김).
// 막을 수는 없으니(포트는 이 PC 안 누구나 붙을 수 있음) 붙은 것을 알아채 사용자에게 바로 알리게 한다.
import { execFile } from 'node:child_process';
import fs, { realpathSync } from 'node:fs';
import path from 'node:path';
import { osNotify } from '../notify.js';
import { portOf } from '../slots.js';
import { readRegistry, updateRegistry } from '../registry/store.js';
import { paths } from '../paths.js';
import { pidAlive } from '../util.js';
import { VERSION } from '../version.js';
import { nowIso } from '../util.js';

export interface ForeignClient { pid: number; name: string }

const run = (cmd: string, args: string[], timeout = 5000) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e, out) => resolve(e && !out ? '' : String(out))));

/** 프로세스 번호 → 이름 (CDPM 자신이면 null). 한 번 본 프로세스는 기억한다 */
const whoCache = new Map<number, string | null>();
async function who(pid: number): Promise<string | null> {
  if (pid === process.pid || markedCdpm(pid)) return null;
  const known = whoCache.get(pid);
  if (known !== undefined) return known;
  let cmd = '';
  if (process.platform === 'win32') {
    cmd = (await run('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}").CommandLine`], 8000)).trim();
  } else {
    cmd = (await run('ps', ['-o', 'command=', '-p', String(Math.trunc(pid))])).trim();
  }
  // CDPM 자신(MCP 서버·옵저버·cdpm serve)과 Chrome(자기 포트에 붙는 일은 없지만 혹시)은 빼고, 못 읽으면 다음에 다시 본다
  if (!cmd) return null;
  const name = isCdpmCommand(cmd) ? null : /chrome|chromium|brave|msedge/i.test(cmd.split(/\s+/)[0] ?? '') ? null : shortName(cmd);
  if (whoCache.size > 500) whoCache.clear();
  whoCache.set(pid, name);
  return name;
}
// CDPM 자체만 뺀다: 설치된 패키지(cdpm-mcp) 또는 cdpm 폴더의 dist/cli.js·dist-test (폴더 이름에 cdpm만 들어간 다른 스크립트는 빼지 않는다)
const cdpmPath = (p: string) => /[\\/]cdpm-mcp[\\/]/i.test(p) || /cdpm[^\s"\\/]*[\\/](?:dist|dist-test)[\\/]/i.test(p) || /(?:^|[\s"\\/])dist-test[\\/]test[\\/]/.test(p);
/** 명령줄이 CDPM인지. 'node /opt/homebrew/bin/cdpm'처럼 링크로 켠 것(Codex 설정이 이렇게 켠다)은 실제 파일로 따라가 본다 */
export function isCdpmCommand(cmd: string): boolean {
  if (cdpmPath(cmd)) return true;
  const args = cmd.match(/"[^"]*"|\S+/g) ?? [];
  for (const a of args.slice(1, 6)) {
    const p = a.replace(/^"|"$/g, '');
    if (p.startsWith('-')) continue;
    try { return cdpmPath(realpathSync(p)); } catch { return false; }
  }
  return false;
}
/**
 * 이 프로세스가 CDPM이라고 표시해 둔다 (MCP 서버·cdpm serve·관제 화면이 켤 때). 명령줄 모양(바로가기, npx, 다른 실행기)과
 * 상관없이 다른 CDPM이 이 프로세스를 다른 자동화 프로그램으로 잘못 알지 않게. 끝난 프로세스의 표시는 이때 치운다.
 */
export function markSelfCdpm(): void {
  try {
    const dir = paths.procs();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, String(process.pid)), VERSION);
    for (const f of fs.readdirSync(dir)) { const n = Number(f); if (n && n !== process.pid && !pidAlive(n)) fs.rmSync(path.join(dir, f), { force: true }); }
  } catch { /* 표시를 못 해도 명령줄로 알아본다 */ }
}
const markedCdpm = (pid: number) => { try { return fs.existsSync(path.join(paths.procs(), String(pid))); } catch { return false; } };

/** 이번에 살펴보고 CDPM 자신으로 판단한 프로세스인지 (예전에 잘못 남은 경고를 걸러 낼 때) */
export const judgedCdpm = (pid: number) => whoCache.get(pid) === null;
function shortName(cmd: string): string {
  const exe = (cmd.match(/^"([^"]+)"/)?.[1] ?? cmd.split(/\s+/)[0] ?? '').split(/[\\/]/).pop() ?? 'unknown';
  // node·python 같은 실행기면 무엇을 돌리는지 (스크립트·패키지 이름) 한 단어 더
  const arg = cmd.slice(cmd.indexOf(exe) + exe.length).match(/[\w@./\\-]*(playwright|puppeteer|selenium|chrome-remote-interface|[\w.-]+\.(?:m?js|py|ts))/i)?.[0];
  return arg ? `${exe} ${arg.split(/[\\/]/).pop()}` : exe;
}

/** 지금 그 슬롯 포트에 붙어 있는 CDPM 아닌 프로그램들 */
export async function foreignClients(slot: number): Promise<ForeignClient[]> {
  return (await foreignAll([slot])).get(slot) ?? [];
}

/** 여러 슬롯을 한 번에 (연결 목록은 한 번만 읽는다) */
export async function foreignAll(slots: number[]): Promise<Map<number, ForeignClient[]>> {
  const bySlot = new Map<number, ForeignClient[]>();
  const slotOfPort = new Map(slots.map((n) => [portOf(n), n]));
  if (!slotOfPort.size) return bySlot;
  const pidsOf = new Map<number, Set<number>>();
  const add = (port: number, pid: number) => { const n = slotOfPort.get(port); if (n === undefined || !pid) return; let set = pidsOf.get(n); if (!set) pidsOf.set(n, (set = new Set())); set.add(pid); };
  if (process.platform === 'win32') {
    const out = await run('netstat', ['-ano', '-p', 'TCP']);
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().split(/\s+/);
      // TCP  127.0.0.1:53211  127.0.0.1:14050  ESTABLISHED  1234  (붙은 쪽: 상대 주소가 슬롯 포트)
      if (m.length >= 5 && m[0] === 'TCP' && m[3] === 'ESTABLISHED') add(Number(m[2].slice(m[2].lastIndexOf(':') + 1)), Number(m[4]));
    }
  } else {
    const out = await run('lsof', ['-nP', '-iTCP', '-sTCP:ESTABLISHED', '-Fpn']);
    let pid = 0;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n')) { const m = /->(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)$/.exec(line); if (m) add(Number(m[1]), pid); }
    }
  }
  for (const [n, pids] of pidsOf) {
    const found: ForeignClient[] = [];
    for (const pid of pids) { const name = await who(pid); if (name) found.push({ pid, name }); }
    if (found.length) bySlot.set(n, found);
  }
  return bySlot;
}

/** 슬롯 기록에 남기고(다시 켤 때까지), 이번에 처음 본 것만 돌려준다 (여러 프로세스가 동시에 봐도 한 번만: 기록 잠금 안에서 판단) */
export async function recordForeign(slot: number, list: ForeignClient[]): Promise<{ pid: number; name: string; at: string }[]> {
  const added: { pid: number; name: string; at: string; by: string }[] = [];
  await updateRegistry((r) => {
    const rec = r.slots[String(slot)];
    if (!rec) return;
    // 0.1.50까지의 판단으로 남은 기록(by 없음)은 버린다: 바로가기로 켠 CDPM을 남으로 잘못 본 것이 섞여 있다
    const seen = (rec.foreign ?? []).filter((x) => x.by && !judgedCdpm(x.pid));
    for (const f of list) if (!seen.some((x) => x.pid === f.pid)) { const e = { ...f, at: nowIso(), by: VERSION }; seen.push(e); added.push(e); }
    rec.foreign = seen.slice(-5);
  }).catch(() => undefined);
  return added;
}

/** 사용자에게 운영체제 알림 (맥 알림 센터, 윈도우 작업표시줄 알림). 기다리지 않는다. 여러 슬롯이면 한 번에 묶어서 */
export function notifyForeign(slot: number, f: { name: string }) { notifyForeignMany([{ slot, name: f.name }]); }
export function notifyForeignMany(hits: { slot: number; name: string }[]) {
  if (!hits.length) return;
  const slots = [...new Set(hits.map((h) => h.slot))];
  const names = (n: number) => [...new Set(hits.filter((h) => h.slot === n).map((h) => h.name))].join(', ');
  const title = slots.length > 1 ? `CDPM · Slots ${slots.join(', ')}: other automation tool attached` : `CDPM · Slot ${slots[0]}: other automation tool attached`;
  const body = `${slots.map((n) => `Slot ${n} ← ${names(n)}`).join(' · ')}. Stealth may be off and downloads may not open until restart.`;
  osNotify(title, body, { warn: true });
}

/** 켜진 슬롯 모두를 한 번 훑고, 새로 본 것은 기록·알림. 새로 본 것이 있으면 true */
export async function sweepForeign(): Promise<boolean> {
  const live = Object.entries(readRegistry().slots).filter(([, r]) => !!r.pid).map(([k]) => Number(k));
  const found = await foreignAll(live).catch(() => new Map<number, ForeignClient[]>());
  const hits: { slot: number; name: string }[] = [];
  for (const [slot, list] of found) for (const e of await recordForeign(slot, list)) hits.push({ slot, name: e.name });
  notifyForeignMany(hits); // 같은 때 여러 슬롯에서 보였으면 알림 하나로
  return hits.length > 0;
}
