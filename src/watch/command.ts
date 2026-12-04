// `cdpm observe`: 관제 화면(옵저버)을 띄운다. (예전 이름 cdpm watch)
//   cdpm observe              켜져 있는 슬롯 전부
//   cdpm observe 1 2          1번·2번 슬롯만
//   cdpm observe 1 2 --cols 4 한 줄에 4칸
//   cdpm observe --interval 5 화면을 5초마다 받기 (0.25·0.5·1·2·5·10·30, 기본 1)
//   cdpm observe --device DESKTOP-AB12CD3   보는 기기 바꾸기 (this = 이 PC). 열린 관제 화면이 있으면 그 화면을 바로 바꾼다
//   cdpm observe --bg grid    배경 (none·dots·wide·grid·fine·cross·diag·blue·glow·grain)
//   cdpm observe --stop       관제 서버 끄기
// 서버는 따로 떨어진 프로세스로 띄우고 이 명령은 주소만 알려 주고 끝난다 (에이전트가 실행해도 기다리지 않게).
// 이미 떠 있으면 다시 띄우지 않고 그 주소를 연다. 아무도 안 보면 10분 뒤 서버가 스스로 끝난다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cdpmHome } from '../paths.js';
import { pidAlive } from '../util.js';
import { CdpmError } from '../errors.js';
import { VERSION } from '../version.js';
import { isValidSlot } from '../slots.js';
import { startWatchServer, WATCH_PORT, watchInfoFile } from './server.js';

/** 떠 있는 관제 서버의 버전 (없으면 undefined) */
async function aliveVersion(port: number): Promise<string | undefined> {
  return (await alivePing(port))?.version;
}
/** 떠 있는 관제 서버의 버전과 프로세스 번호 */
async function alivePing(port: number): Promise<{ version: string; pid?: number } | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(800) });
    const j = r.ok ? ((await r.json()) as { cdpmWatch?: string; pid?: number }) : undefined;
    return typeof j?.cdpmWatch === 'string' ? { version: j.cdpmWatch, ...(typeof j.pid === 'number' ? { pid: j.pid } : {}) } : undefined;
  } catch {
    return undefined;
  }
}
const alive = async (port: number) => (await aliveVersion(port)) !== undefined;

function openInBrowser(url: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args as string[], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
}

/**
 * 이 PC의 관제 서버(127.0.0.1)가 떠 있게 한다. 없으면 떨어진 프로세스로 띄운다.
 * CDPM을 업데이트한 뒤라 옛 버전이 떠 있으면 끄고 새 버전으로 다시 띄운다 (열린 관제 화면은 저절로 새로 고쳐진다).
 * cdpm serve가 폰에서 여는 옵저버도 이걸 쓴다.
 */
export async function ensureWatchServer(port = WATCH_PORT, want = VERSION): Promise<void> {
  // want: 떠 있어야 할 버전. cdpm serve는 디스크에 깔린 버전을 준다 (serve가 옛 버전으로 돌고 있어도 새 관제 서버를 끄지 않게)
  const ping = await alivePing(port);
  if (ping && ping.version !== want) {
    // 그 서버가 알려 준 프로세스 번호로 끈다 (watch.json은 다른 관제 서버 것일 수 있다: 예전 버전이 남아 포트를 쥐고 있던 일이 실제로 있었음)
    try { if (ping.pid && ping.pid !== process.pid) process.kill(ping.pid); } catch { /* 이미 꺼짐 */ }
    try {
      const info = JSON.parse(fs.readFileSync(watchInfoFile(), 'utf8')) as { pid: number; port?: number };
      if ((!info.port || info.port === port) && info.pid !== ping.pid) process.kill(info.pid);
    } catch { /* 이미 꺼짐 */ }
    for (let i = 0; i < 30 && (await alive(port)); i++) await new Promise((r) => setTimeout(r, 100));
  }
  if (!(await alive(port))) {
    spawn(process.execPath, [fileURLToPath(new URL('../cli.js', import.meta.url)), 'observe', '--serve', '--port', String(port)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { await new Promise((r) => setTimeout(r, 150)); up = await alive(port); }
    if (!up) throw new Error(`관제 화면 서버를 띄우지 못했어요 (포트 ${port}). 다른 프로그램이 그 포트를 쓰고 있으면 --port로 바꿔 주세요.`);
  }
}

/** 폰에서도 이 옵저버를 볼 수 있다는 안내 한 줄 (이 PC의 Tailscale 이름과 cdpm serve 상태에 맞춰) */
async function phoneHint(): Promise<string> {
  let name = '';
  try { const { tailscaleStatus } = await import('../remote/tailscale.js'); name = (await tailscaleStatus())?.self.name ?? ''; } catch { /* Tailscale 없음 */ }
  let port: number | null = null;
  try { const sv = JSON.parse(fs.readFileSync(path.join(cdpmHome(), 'serve.json'), 'utf8')) as { pid: number; observePort?: number | null }; if (pidAlive(sv.pid)) port = sv.observePort ?? null; } catch { /* 꺼짐 */ }
  const addr = `http://${name || '이PC의-Tailscale-이름'}:${port ?? 14900}`;
  return port
    ? `폰에서도 볼 수 있어요: 폰에 Tailscale을 깔고 같은 계정으로 로그인한 뒤 브라우저로 ${addr} 을 여세요.`
    : `폰에서도 보려면: 이 PC에서 \`cdpm serve\`를 켜고, 폰에 Tailscale을 깔아 같은 계정으로 로그인한 뒤 브라우저로 ${addr} 을 여세요.`;
}

export async function watchCommand(args: string[]): Promise<void> {
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const port = Number(flag('--port')) || WATCH_PORT;
  if (args.includes('--serve')) {
    // 서버 본체 (떨어진 프로세스에서 이 모양으로 불린다)
    const w = await startWatchServer(port);
    // cdpm observe --stop 등으로 끝낼 때 정리하고 끝낸다 (탭 줄·권한 요청 읽기 도우미를 남기지 않게)
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => w.close(true));
    return;
  }
  if (args.includes('--stop')) {
    try {
      const info = JSON.parse(fs.readFileSync(watchInfoFile(), 'utf8')) as { pid: number };
      process.kill(info.pid);
      fs.rmSync(watchInfoFile(), { force: true });
      console.log('관제 화면 서버를 껐어요.');
    } catch {
      console.log('관제 화면 서버가 떠 있지 않아요.');
    }
    return;
  }
  // --cols 4, --port 14990 처럼 값을 받는 옵션의 값은 슬롯 번호로 보지 않는다
  const valued = new Set(['--cols', '--port', '--interval', '--device', '--bg']);
  const slots = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? '')).map(Number).filter(isValidSlot);
  await ensureWatchServer(port);
  const cols = flag('--cols') !== undefined ? Number(flag('--cols')) : undefined;
  const every = flag('--interval') !== undefined ? Math.round(Number(flag('--interval')) * 1000) : undefined;
  const device = flag('--device');
  const bg = flag('--bg');
  // 이미 열린 관제 화면이 있으면 새 창을 열지 않고 그 화면을 바꾼다 (기기·칸 수·간격·배경·슬롯)
  const changes = device !== undefined || cols !== undefined || every !== undefined || bg !== undefined || slots.length > 0;
  let pc: string | undefined;
  if (changes) {
    const info = JSON.parse(fs.readFileSync(watchInfoFile(), 'utf8')) as { ctl?: string };
    const r = await fetch(`http://127.0.0.1:${port}/api/control`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-cdpm-ctl': info.ctl ?? '' },
      body: JSON.stringify({ ...(device !== undefined ? { device } : {}), ...(cols !== undefined ? { cols } : {}), ...(every !== undefined ? { every } : {}), ...(bg !== undefined ? { bg } : {}), ...(slots.length ? { slots } : {}) }),
    }).then((x) => x.json() as Promise<{ ok: boolean; message?: string; clients?: number; pc?: string }>).catch(() => ({ ok: false, message: '관제 서버에 바꾸기 요청을 보내지 못했어요.' } as { ok: boolean; message?: string; clients?: number; pc?: string }));
    if (!r.ok) throw new CdpmError(r.message ?? '바꾸지 못했어요.');
    pc = r.pc;
    if (r.clients && !args.includes('--open')) {
      const what = [device !== undefined && `기기: ${device}`, cols !== undefined && `한 줄 ${cols}칸`, every !== undefined && `${every / 1000}초마다`, bg !== undefined && `배경: ${bg}`, slots.length && `${slots.join('·')}번 슬롯`].filter(Boolean).join(', ');
      console.log(`열려 있는 관제 화면 ${r.clients}개를 바꿨어요 (${what}).`);
      return;
    }
  }
  const q = new URLSearchParams();
  if (pc) q.set('pc', pc);
  if (bg) q.set('bg', bg);
  if (slots.length) q.set('slots', [...new Set(slots)].join(','));
  if (Number(flag('--cols'))) q.set('cols', String(Number(flag('--cols'))));
  // --interval 5: 화면을 5초마다 받는다 (0.25·0.5·1·2·5·10·30초 중에서)
  if (Number(flag('--interval'))) q.set('every', String(Number(flag('--interval'))));
  const url = `http://127.0.0.1:${port}/${q.size ? `?${q}` : ''}`;
  if (!args.includes('--no-open')) openInBrowser(url);
  console.log(`관제 화면: ${url}${slots.length ? ` (${slots.join('·')}번 슬롯만 켜 두고 나머지는 옵저버 끔. 번호를 누르면 다시 보여요)` : ' (켜져 있는 슬롯 전부)'}`);
  console.log('다른 PC 슬롯도 여기서 보고 쓰려면: 두 PC 모두 같은 Tailscale 계정으로 로그인하고, 그 PC에서 `cdpm serve`를 켜 두세요.');
  console.log(await phoneHint());
}
