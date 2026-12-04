// 슬롯 디버깅 포트에 CDPM이 아닌 프로그램(다른 자동화 도구·스크립트)이 붙었는지 본다.
// 다른 도구는 Chrome 자체를 바꿀 수 있다: 예를 들어 Playwright는 붙자마자 다운로드 관리자를 자기용으로 바꾸고,
// 그러면 슬롯을 다시 켤 때까지 다운로드 목록의 '열기'·'폴더 열기'가 아무 반응이 없다 (사무실 PC에서 실제로 생김).
// 막을 수는 없으니(포트는 이 PC 안 누구나 붙을 수 있음) 붙은 것을 알아채 사용자에게 바로 알리게 한다.
import { execFile } from 'node:child_process';
import { portOf } from '../slots.js';
import { readRegistry, updateRegistry } from '../registry/store.js';
import { nowIso } from '../util.js';

export interface ForeignClient { pid: number; name: string }

const run = (cmd: string, args: string[], timeout = 5000) =>
  new Promise<string>((resolve) => execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e, out) => resolve(e && !out ? '' : String(out))));

/** 프로세스 번호 → 이름 (CDPM 자신이면 null). 한 번 본 프로세스는 기억한다 */
const whoCache = new Map<number, string | null>();
async function who(pid: number): Promise<string | null> {
  if (pid === process.pid) return null;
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
  // CDPM 자체만 뺀다: 설치된 패키지(cdpm-mcp) 또는 cdpm 폴더의 dist/cli.js·dist-test (폴더 이름에 cdpm만 들어간 다른 스크립트는 빼지 않는다)
  const isCdpm = /[\\/]cdpm-mcp[\\/]/i.test(cmd) || /cdpm[^\s"\\/]*[\\/](?:dist|dist-test)[\\/]/i.test(cmd) || /(?:^|[\s"\\/])dist-test[\\/]test[\\/]/.test(cmd);
  const name = isCdpm ? null : /chrome|chromium|brave|msedge/i.test(cmd.split(/\s+/)[0] ?? '') ? null : shortName(cmd);
  if (whoCache.size > 500) whoCache.clear();
  whoCache.set(pid, name);
  return name;
}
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
  const added: { pid: number; name: string; at: string }[] = [];
  await updateRegistry((r) => {
    const rec = r.slots[String(slot)];
    if (!rec) return;
    const seen = rec.foreign ?? [];
    for (const f of list) if (!seen.some((x) => x.pid === f.pid)) { const e = { ...f, at: nowIso() }; seen.push(e); added.push(e); }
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
  try {
    if (process.platform === 'darwin') {
      const q = (v: string) => '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
      execFile('osascript', ['-e', `display notification ${q(body)} with title ${q(title)} sound name "Basso"`], () => undefined);
    } else if (process.platform === 'win32') {
      const ps = `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Warning; $n.Visible = $true; $n.ShowBalloonTip(20000, ${JSON.stringify(title)}, ${JSON.stringify(body)}, [System.Windows.Forms.ToolTipIcon]::Warning); Start-Sleep 21; $n.Dispose()`;
      const child = execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true }, () => undefined);
      child.unref();
    }
  } catch { /* 알림 실패는 넘어간다 (관제 화면·도구 결과에는 남는다) */ }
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
