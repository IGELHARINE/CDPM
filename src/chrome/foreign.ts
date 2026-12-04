// 슬롯 디버깅 포트에 CDPM이 아닌 프로그램(다른 자동화 도구·스크립트)이 붙었는지 본다.
// 다른 도구는 Chrome 자체를 바꿀 수 있다: 예를 들어 Playwright는 붙자마자 다운로드 관리자를 자기용으로 바꾸고,
// 그러면 슬롯을 다시 켤 때까지 다운로드 목록의 '열기'·'폴더 열기'가 아무 반응이 없다 (사무실 PC에서 실제로 생김).
// 막을 수는 없으니(포트는 이 PC 안 누구나 붙을 수 있음) 붙은 것을 알아채 사용자에게 바로 알리게 한다.
import { execFile } from 'node:child_process';
import { portOf } from '../slots.js';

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
  const name = /cdpm/i.test(cmd) ? null : /chrome|chromium|brave|msedge/i.test(cmd.split(/\s+/)[0] ?? '') ? null : shortName(cmd);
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
  const port = portOf(slot);
  const pids = new Set<number>();
  if (process.platform === 'win32') {
    const out = await run('netstat', ['-ano', '-p', 'TCP']);
    for (const line of out.split(/\r?\n/)) {
      const m = line.trim().split(/\s+/);
      // TCP  127.0.0.1:53211  127.0.0.1:14050  ESTABLISHED  1234  (붙은 쪽: 상대 주소가 슬롯 포트)
      if (m.length >= 5 && m[0] === 'TCP' && m[2].endsWith(`:${port}`) && m[3] === 'ESTABLISHED') pids.add(Number(m[4]));
    }
  } else {
    const out = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpn']);
    let pid = 0;
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line.startsWith('n') && (line.endsWith(`->127.0.0.1:${port}`) || line.endsWith(`->[::1]:${port}`))) pids.add(pid);
    }
  }
  const found: ForeignClient[] = [];
  for (const pid of pids) {
    if (!pid) continue;
    const name = await who(pid);
    if (name) found.push({ pid, name });
  }
  return found;
}
