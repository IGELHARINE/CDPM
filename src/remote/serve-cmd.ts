// `cdpm serve` 명령: 원격 슬롯 서버를 창 없이 뒤에서 띄우고 관리한다.
//   cdpm serve                 뒤에서 켜기 (이미 켜져 있으면 그대로. 버전·옵션이 다르면 끄고 새로 켠다 → 업데이트 뒤 이것만 다시 치면 된다)
//   cdpm serve --stop          끄기
//   cdpm serve --status        켜져 있는지, 몇 버전인지
//   cdpm serve --log           받은 명령 기록 (최근 40줄)
//   cdpm serve --observe-port N  폰 등 다른 기기 브라우저로 여는 옵저버 포트 (기본 14900, off면 안 연다)
// 창(콘솔)으로 띄우는 방식은 두지 않는다: 늘 창 없이 뒤에서 돈다. (--run은 뒤에서 띄울 때 안에서만 쓰는 모양)
// 기록은 CDPM 저장소의 serve.log에 남긴다 (2MB가 넘으면 serve.log.old로 넘기고 새로 쓴다).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpmError } from '../errors.js';
import { cdpmHome } from '../paths.js';
import { pidAlive, sleep } from '../util.js';
import { installedVersion, VERSION } from '../version.js';
import { parseSlotSet, startServe } from './serve.js';
import { SERVE_ALWAYS_ON, SERVE_DENY } from './wrap.js';

interface ServeInfo { pid: number; version: string; host: string; port: number; slots: number[] | null; allow: string[]; startedAt: string; observePort?: number | null; /** cdpm serve에 준 --observe-port 값 그대로 (설정이 바뀌었는지 볼 때) */ observeSpec?: string | null; /** 이 PC의 Tailscale 이름 (폰 주소 안내용) */ name?: string }

const infoFile = () => path.join(cdpmHome(), 'serve.json');
const logFile = () => path.join(cdpmHome(), 'serve.log');

function readInfo(): ServeInfo | undefined {
  try {
    const info = JSON.parse(fs.readFileSync(infoFile(), 'utf8')) as ServeInfo;
    // PC를 다시 켜면 서버는 꺼졌는데 같은 번호를 다른 프로세스가 쓸 수 있다. 부팅 전에 켠 기록이면 꺼진 것으로 본다
    const bootAt = Date.now() - os.uptime() * 1000;
    if (Date.parse(info.startedAt) < bootAt - 60_000) return undefined;
    return pidAlive(info.pid) ? info : undefined;
  } catch {
    return undefined;
  }
}

async function stopRunning(info: ServeInfo): Promise<void> {
  try { process.kill(info.pid); } catch { /* 이미 꺼짐 */ }
  for (let i = 0; i < 50 && pidAlive(info.pid); i++) await sleep(100);
  fs.rmSync(infoFile(), { force: true });
}

function describe(info: ServeInfo): string {
  const shared = info.slots ? info.slots.join(', ') : 'all';
  const off = Object.values(SERVE_DENY).filter((k) => !info.allow.includes(k));
  return [
    `CDPM ${info.version} 원격 슬롯: 켜져 있어요 (${info.host}:${info.port}, Tailscale 안에서만, 창 없이)`,
    `- 같은 Tailscale 계정으로 로그인한 내 다른 PC에서만 이 PC 슬롯을 써요.`,
    `- 공유 슬롯: ${shared === 'all' ? '모두  (일부만: cdpm serve --slots 3-7,9)' : shared}`,
    off.length ? `- 원격에서 막아 둔 기능: ${off.join(', ')}  (켜기: cdpm serve --allow ${off.join(',')})` : '- 막아 둔 기능 없음',
    info.observePort ? `- 폰·다른 기기 브라우저로 옵저버 보기: http://${info.name || info.host}:${info.observePort}  (그 기기도 같은 Tailscale 계정으로 로그인)` : '- 다른 기기 브라우저로 옵저버 보기: 꺼짐',
    `- 받은 명령 기록: cdpm serve --log   끄기: cdpm serve --stop`,
  ].join('\n');
}

export async function serveCommand(rest: string[]): Promise<'running' | 'done'> {
  const opt = (name: string) => {
    const i = rest.indexOf(name);
    if (i < 0) return undefined;
    const v = rest[i + 1];
    if (!v || v.startsWith('--')) throw new CdpmError(`${name} 뒤에 값을 적어 주세요.`);
    return v;
  };
  const running = readInfo();

  if (rest.includes('--stop')) {
    if (!running) { fs.rmSync(infoFile(), { force: true }); console.log('원격 슬롯 서버가 켜져 있지 않아요.'); return 'done'; }
    await stopRunning(running);
    console.log('원격 슬롯 서버를 껐어요. 다른 PC에서 이 PC 슬롯을 더는 쓸 수 없어요.');
    return 'done';
  }
  if (rest.includes('--status')) {
    if (!running) { console.log('원격 슬롯 서버가 꺼져 있어요. 켜기: cdpm serve'); return 'done'; }
    console.log(describe(running));
    const disk = installedVersion();
    if (disk && disk !== running.version) console.log(`- CDPM ${disk}이(가) 깔렸고 서버는 아직 ${running.version}로 돌아요. 1분 안에 저절로 새 버전으로 바뀌어요 (바로 바꾸려면 cdpm serve).`);
    return 'done';
  }
  if (rest.includes('--log')) {
    try {
      const lines = fs.readFileSync(logFile(), 'utf8').trimEnd().split('\n');
      console.log(lines.slice(-40).join('\n'));
    } catch {
      console.log('기록이 아직 없어요.');
    }
    return 'done';
  }

  // 옵션은 띄우기 전에 확인한다 (잘못 쓰면 바로 알린다)
  const slotSpec = opt('--slots');
  const allowSpec = opt('--allow');
  const allow = [...new Set((allowSpec ?? '').split(',').map((x) => x.trim()).filter(Boolean))].filter((a) => !SERVE_ALWAYS_ON.includes(a)).sort();
  const known = Object.values(SERVE_DENY);
  for (const a of allow) if (!known.includes(a)) throw new CdpmError(`--allow 에 쓸 수 있는 것: ${known.join(', ')} (받은 값: ${a})`);
  const slots = slotSpec ? [...parseSlotSet(slotSpec)].sort((a, b) => a - b) : null;
  const port = opt('--port') ? Number(opt('--port')) : undefined;
  const obsSpec = opt('--observe-port');
  const observePort = obsSpec === undefined ? undefined : obsSpec === 'off' ? null : Number(obsSpec);
  if (typeof observePort === 'number' && !(Number.isInteger(observePort) && observePort > 0 && observePort < 65536)) throw new CdpmError(`--observe-port 에는 포트 번호나 off를 적어 주세요 (받은 값: ${obsSpec})`);

  if (rest.includes('--run')) {
    // 서버 본체: 뒤에서 띄울 때는 이 모양으로 불린다 (출력은 serve.log로 간다)
    if (running && running.pid !== process.pid) throw new CdpmError(`원격 슬롯 서버가 이미 켜져 있어요 (pid ${running.pid}). 끄기: cdpm serve --stop`);
    const srv = await startServe({ policy: { slots: slots ? new Set(slots) : null, allow: new Set(allow) }, port, observePort });
    (await import('../index.js')).startBackground();
    const info: ServeInfo = { pid: process.pid, version: VERSION, host: srv.host, port: srv.port, slots, allow, startedAt: new Date().toISOString(), observePort: srv.observePort, observeSpec: obsSpec ?? null, name: srv.name };
    fs.mkdirSync(cdpmHome(), { recursive: true });
    fs.writeFileSync(infoFile(), JSON.stringify(info));
    console.log(`[${new Date().toLocaleString()}] ${describe(info).split('\n')[0]}`);
    const stop = async () => {
      try { if (readInfo()?.pid === process.pid) fs.rmSync(infoFile(), { force: true }); } catch { /* 무시 */ }
      await srv.close().catch(() => undefined);
      process.exit(0);
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop());
    // CDPM을 업데이트하면(새 버전이 깔리면) 1분 안에 스스로 새 버전으로 바뀐다: 같은 설정으로 cdpm serve를 새 버전 파일로 띄우면
    // 그쪽이 이 서버를 끄고 새로 켠다 (폰 관제도 새 버전 관제 서버로 넘어간다)
    const upd = setInterval(() => {
      const v = installedVersion();
      if (!v || v === VERSION) return;
      clearInterval(upd);
      console.log(`[${new Date().toLocaleString()}] CDPM ${v}이(가) 깔려서 원격 슬롯 서버를 새 버전으로 바꿔요 (${VERSION} → ${v}).`);
      const again = process.argv.slice(2).filter((a) => a !== '--run');
      spawn(process.execPath, [fileURLToPath(new URL('../cli.js', import.meta.url)), ...again], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }, 60_000);
    upd.unref();
    return 'running';
  }

  // 이미 같은 버전·같은 옵션으로 켜져 있으면 그대로 둔다. 다르면(업데이트 뒤, 옵션 바꿈) 끄고 새로 켠다
  if (running) {
    const same = running.version === VERSION && JSON.stringify(running.slots) === JSON.stringify(slots) && running.allow.join() === allow.join() && (!port || port === running.port) && (running.observeSpec ?? null) === (obsSpec ?? null);
    if (same) { console.log(describe(running)); return 'done'; }
    console.log(running.version !== VERSION ? `원격 슬롯 서버를 새 버전으로 다시 켜요 (${running.version} → ${VERSION}). 연결된 PC는 저절로 다시 붙어요.` : '바뀐 설정으로 원격 슬롯 서버를 다시 켜요.');
    await stopRunning(running);
  }

  fs.mkdirSync(cdpmHome(), { recursive: true });
  try { if (fs.statSync(logFile()).size > 2 * 1024 * 1024) fs.renameSync(logFile(), `${logFile()}.old`); } catch { /* 없음 */ }
  const fd = fs.openSync(logFile(), 'a');
  const args = [fileURLToPath(new URL('../cli.js', import.meta.url)), 'serve', '--run', ...(slotSpec ? ['--slots', slotSpec] : []), ...(allow.length ? ['--allow', allow.join(',')] : []), ...(port ? ['--port', String(port)] : []), ...(obsSpec ? ['--observe-port', obsSpec] : [])];
  const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
  child.unref();
  fs.closeSync(fd);
  let exited = false;
  child.on('exit', () => { exited = true; });
  for (let i = 0; i < 100 && !exited; i++) {
    const info = readInfo();
    if (info && info.pid === child.pid) { console.log(describe(info)); return 'done'; }
    await sleep(100);
  }
  // 못 켰으면 기록의 마지막 줄을 보여 준다 (Tailscale 꺼짐 등)
  let tail = '';
  try { tail = fs.readFileSync(logFile(), 'utf8').trimEnd().split('\n').slice(-3).join('\n'); } catch { /* 없음 */ }
  throw new CdpmError(`원격 슬롯 서버를 켜지 못했어요.${tail ? `\n${tail}` : ''}`);
}
