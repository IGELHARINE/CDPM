// 원격 슬롯 통합 시험: 한 PC 안에서 "원격 PC"(cdpm serve)와 "내 쪽"(MCP 서버·옵저버)을 따로 띄워 진짜 Chrome으로 확인한다.
// 시험 전용: serve는 CDPM_TEST_SERVE_LOCAL로 127.0.0.1에서 Tailscale 확인 없이 열리고, 내 쪽은 CDPM_TEST_REMOTES로 그 주소를 원격 PC로 본다.
// serve는 CDPM_TEST_SERVE_OLD로 옛 버전을 흉내 낸다 (browser_fingerprint 도구와 browser_navigate의 read 옵션이 없음).
// 사용자의 실제 슬롯과 부딪히지 않게 시험 전용 포트와 임시 저장소를 쓴다.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startSite } from '../fixtures/site.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const HOME_A = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-rem-a-'));
const HOME_B = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-rem-b-'));
const SERVE_PORT = '29380';
const OBS_PORT = 29381;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LOCAL_ENV = { ...process.env, CDPM_HOME: HOME_A, CDPM_TEST_PORT_BASE: '29340', CDPM_TEST_REMOTES: 'testpc@127.0.0.1', CDPM_SERVE_PORT: SERVE_PORT } as Record<string, string>;

async function call(c: Client, name: string, args: Record<string, unknown>) {
  const r = (await c.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), isError: !!r.isError, images: r.content.filter((x) => x.type === 'image').length };
}

/** 옵저버 흐름(SSE)을 읽어 사건을 모은다 */
function sse(url: string) {
  const events: { event: string; data: any }[] = [];
  const ctrl = new AbortController();
  void (async () => {
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      const dec = new TextDecoder();
      let buf = '';
      for await (const ch of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(ch, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const b = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(b)?.[1] ?? '';
          const d = b.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          try { events.push({ event: ev, data: JSON.parse(d) }); } catch { /* 무시 */ }
        }
      }
    } catch { /* 끝 */ }
  })();
  const waitFor = async (pred: (e: { event: string; data: any }) => boolean, ms = 15_000, from = 0) => {
    for (let t = 0; t < ms; t += 100) {
      const hit = events.slice(from).find(pred);
      if (hit) return hit;
      await sleep(100);
    }
    throw new Error(`event not seen within ${ms}ms (seen: ${[...new Set(events.map((e) => e.event))].join(', ')})`);
  };
  return { events, waitFor, close: () => ctrl.abort() };
}

describe('원격 슬롯 (cdpm serve)', () => {
  let serve: ChildProcess | undefined;
  let log = '';
  let c: Client;
  let site: { url: string; close: () => Promise<void> };
  let obs: ChildProcess | undefined;

  async function startServe() {
    log = '';
    serve = spawn(process.execPath, [CLI, 'serve', '--run', '--slots', '2-3'], {
      env: { ...process.env, CDPM_HOME: HOME_B, CDPM_TEST_PORT_BASE: '29300', CDPM_TEST_SERVE_LOCAL: '1', CDPM_SERVE_PORT: SERVE_PORT, CDPM_TEST_SERVE_OLD: 'browser_fingerprint,browser_navigate.read' },
    });
    serve.stdout!.on('data', (d) => (log += d));
    serve.stderr!.on('data', (d) => (log += d));
    for (let i = 0; i < 80 && !log.includes(SERVE_PORT); i++) await sleep(100);
    assert.match(log, new RegExp(SERVE_PORT));
  }
  async function stopServe() {
    const p = serve;
    serve = undefined;
    if (!p || p.exitCode !== null) return;
    p.kill();
    for (let i = 0; i < 50 && p.exitCode === null && p.signalCode === null; i++) await sleep(100);
  }

  before(async () => {
    site = await startSite();
    await startServe();
    fs.writeFileSync(path.join(HOME_A, 'remotes.json'), JSON.stringify({ aliases: { testpc: 'office' } }));
    c = new Client({ name: 'claude-code', version: '0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: LOCAL_ENV }));
  });

  after(async () => {
    if (!serve) await startServe().catch(() => undefined);
    await call(c, 'browser_close', { slot: 'office:2' }).catch(() => undefined);
    await c?.close();
    await stopServe();
    if (obs && obs.exitCode === null) obs.kill();
    await site?.close();
    await sleep(500);
    for (const h of [HOME_A, HOME_B]) fs.rmSync(h, { recursive: true, force: true });
  });

  it('browser_status에 원격 PC가 별명으로 나온다', async () => {
    const r = await call(c, 'browser_status', {});
    assert.match(r.text, /Remote PC testpc \("office"\)/);
  });

  it('원격 슬롯을 켜고 읽고 조작하고 화면을 받는다', async () => {
    let r = await call(c, 'browser_launch', { slot: 'office:2', headless: true, url: site.url, agent: 'rt' });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /\[Slot office:2\]/);
    r = await call(c, 'browser_snapshot', { slot: 'office:2', agent: 'rt' });
    assert.ok(!r.isError, r.text);
    r = await call(c, 'browser_screenshot', { slot: 'office:2', agent: 'rt' });
    assert.equal(r.images, 1);
    r = await call(c, 'browser_status', {});
    assert.match(r.text, /\[Slot office:2\] port 29302/);
    assert.match(log, /test-peer: browser_launch slot 2 \(rt\)/);
  });

  it('공유하지 않은 슬롯과 막아 둔 기능은 원격 PC가 거절한다', async () => {
    let r = await call(c, 'browser_text', { slot: 'office:5' });
    assert.ok(r.isError);
    assert.match(r.text, /not shared/);
    r = await call(c, 'browser_upload', { slot: 'office:2', files: ['/nonexistent.txt'], agent: 'rt' });
    assert.ok(r.isError);
    assert.match(r.text, /--allow upload/);
    // eval 은 원격에서도 기본으로 된다
    r = await call(c, 'browser_eval', { slot: 'office:2', expression: '1+1', agent: 'rt' });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /\b2\b/);
  });

  it('없는 PC, 섞인 호출은 알아듣게 거절한다', async () => {
    let r = await call(c, 'browser_text', { slot: 'nopc:2' });
    assert.ok(r.isError);
    assert.match(r.text, /not found/);
    r = await call(c, 'browser_launch', { slots: [1, 'office:2'], headless: true });
    assert.ok(r.isError);
    assert.match(r.text, /can't be mixed/);
  });

  it('버전이 달라 그 PC에 없는 도구·옵션은 넘기지 않고 알린다 (옵션이 조용히 빠진 채 실행되지 않게)', async () => {
    let r = await call(c, 'browser_fingerprint', { slot: 'office:2', agent: 'rt' });
    assert.ok(r.isError);
    assert.match(r.text, /browser_fingerprint/);
    assert.match(r.text, /Nothing was run there/);
    r = await call(c, 'browser_navigate', { slot: 'office:2', agent: 'rt', url: site.url, read: 'text' });
    assert.ok(r.isError);
    assert.match(r.text, /"read" of browser_navigate/);
    assert.doesNotMatch(log, /browser_navigate slot 2/, '원격 PC까지 가지 않아야 한다');
    // 그 옵션 없이는 된다
    r = await call(c, 'browser_navigate', { slot: 'office:2', agent: 'rt', url: site.url });
    assert.ok(!r.isError, r.text);
  });

  it('원격 PC의 cdpm serve가 다시 켜져도(업데이트 등) 다음 호출이 저절로 다시 붙는다', async () => {
    await stopServe();
    // 꺼져 있는 동안: 알아듣는 오류 (두 번 실행되지 않음)
    let r = await call(c, 'browser_snapshot', { slot: 'office:2', agent: 'rt' });
    assert.ok(r.isError);
    await startServe();
    // 슬롯 크롬은 serve와 따로 돌아 그대로 있다. 옛 연결(세션)은 없어졌지만 다시 붙어서 된다
    r = await call(c, 'browser_snapshot', { slot: 'office:2', agent: 'rt' });
    assert.ok(!r.isError, r.text);
    assert.match(r.text, /\[Slot office:2\]/);
  });

  it('옵저버: 원격 PC를 고르면 그 슬롯이 보이고, serve가 다시 켜져도 다시 붙는다. Claude가 기기·칸 수를 바꾼다', async () => {
    obs = spawn(process.execPath, [CLI, 'observe', '--serve', '--port', String(OBS_PORT)], { env: LOCAL_ENV, stdio: 'ignore' });
    let tok = '';
    for (let i = 0; i < 50 && !tok; i++) {
      await sleep(150);
      tok = (await fetch(`http://127.0.0.1:${OBS_PORT}/`).then((x) => x.text()).catch(() => '')).match(/const TOKEN = "([a-f0-9]+)"/)?.[1] ?? '';
    }
    assert.ok(tok, '옵저버가 떠야 한다');
    const s = sse(`http://127.0.0.1:${OBS_PORT}/events?token=${tok}`);
    const hello = await s.waitFor((e) => e.event === 'hello');
    const pcs = await s.waitFor((e) => e.event === 'pcs');
    assert.ok(pcs.data.pcs.some((p: { name: string; serve: boolean }) => p.name === 'testpc' && p.serve));
    const view = (body: object) => fetch(`http://127.0.0.1:${OBS_PORT}/api/view`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cdpm-watch': tok }, body: JSON.stringify({ id: hello.data.id, slots: [], skip: [], ...body }) });
    await view({ pc: 'testpc' });
    await s.waitFor((e) => e.event === 'pcstate' && e.data.pc === 'testpc' && e.data.state === 'ok');
    await s.waitFor((e) => e.event === 'state' && e.data.some((x: { pc?: string; n?: number }) => x.pc === 'testpc' && x.n === 2));
    await s.waitFor((e) => e.event === 'frame' && e.data.slot % 1000 === 2 && e.data.slot >= 1000);

    // serve가 꺼지면 '연결 안 됨', 다시 켜지면 저절로 다시 붙어 화면이 다시 온다
    let mark = s.events.length;
    await stopServe();
    await s.waitFor((e) => e.event === 'pcstate' && e.data.state !== 'ok', 15_000, mark);
    mark = s.events.length;
    await startServe();
    await s.waitFor((e) => e.event === 'pcstate' && e.data.state === 'ok', 20_000, mark);
    await s.waitFor((e) => e.event === 'frame' && e.data.slot >= 1000, 20_000, mark);

    // 그 PC가 신호 없이 멈추면(갑자기 꺼짐·네트워크 끊김) 오래 멈춘 화면에 머물지 않고 '연결 안 됨'으로 바뀐다 (윈도우는 프로세스 얼리기가 없어 건너뜀)
    if (process.platform !== 'win32' && serve?.pid) {
      mark = s.events.length;
      process.kill(serve.pid, 'SIGSTOP');
      try {
        await s.waitFor((e) => e.event === 'pcstate' && e.data.state !== 'ok', 25_000, mark);
      } finally {
        process.kill(serve.pid, 'SIGCONT');
      }
      mark = s.events.length;
      await s.waitFor((e) => e.event === 'pcstate' && e.data.state === 'ok', 25_000, mark);
    }

    // Claude가 열린 옵저버를 바꾼다
    mark = s.events.length;
    execFileSync(process.execPath, [CLI, 'observe', '--port', String(OBS_PORT), '--no-open', '--device', 'this', '--cols', '2'], { env: LOCAL_ENV });
    const ctl = await s.waitFor((e) => e.event === 'control', 5000, mark);
    assert.deepEqual(ctl.data, { pc: 'local', cols: 2 });
    assert.throws(() => execFileSync(process.execPath, [CLI, 'observe', '--port', String(OBS_PORT), '--no-open', '--device', 'nopc'], { env: LOCAL_ENV, stdio: 'pipe' }), /No device named "nopc"/);
    // 바꾸기 요청은 표가 있어야 한다
    const bad = await fetch(`http://127.0.0.1:${OBS_PORT}/api/control`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cdpm-ctl': 'wrong' }, body: '{"cols":3}' });
    assert.equal(bad.status, 403);
    s.close();
    obs.kill();
  });

  it('cdpm serve는 창 없이 뒤에서 켜지고, 상태·기록·끄기가 되고, 버전이 다르면 다시 켠다', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-rem-bg-'));
    const env = { ...process.env, CDPM_HOME: home, CDPM_TEST_PORT_BASE: '29360', CDPM_TEST_SERVE_LOCAL: '1', CDPM_SERVE_PORT: '29382' } as Record<string, string>;
    const run = (...a: string[]) => execFileSync(process.execPath, [CLI, 'serve', ...a], { env, encoding: 'utf8' });
    try {
      assert.match(run(), /켜져 있어요 \(127\.0\.0\.1:29382/);
      const info = JSON.parse(fs.readFileSync(path.join(home, 'serve.json'), 'utf8')) as { pid: number; version: string };
      assert.equal((await fetch('http://127.0.0.1:29382/cdpm/hello', { headers: { 'x-cdpm': '1' } })).status, 200);
      // 다시 쳐도 같은 버전·같은 설정이면 그대로 (새로 띄우지 않음)
      run();
      assert.equal((JSON.parse(fs.readFileSync(path.join(home, 'serve.json'), 'utf8')) as { pid: number }).pid, info.pid);
      assert.match(run('--status'), /켜져 있어요/);
      assert.match(run('--log'), /원격 슬롯/);
      // 업데이트 뒤처럼 기록된 버전이 다르면 끄고 새로 켠다
      fs.writeFileSync(path.join(home, 'serve.json'), JSON.stringify({ ...info, version: '0.0.1' }));
      assert.match(run(), /새 버전으로 다시 켜요/);
      const again = JSON.parse(fs.readFileSync(path.join(home, 'serve.json'), 'utf8')) as { pid: number };
      assert.notEqual(again.pid, info.pid);
      assert.match(run('--stop'), /껐어요/);
      assert.ok(!fs.existsSync(path.join(home, 'serve.json')));
      await sleep(300);
      await assert.rejects(fetch('http://127.0.0.1:29382/cdpm/hello', { headers: { 'x-cdpm': '1' }, signal: AbortSignal.timeout(1500) }));
    } finally {
      try { run('--stop'); } catch { /* 무시 */ }
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('웹 페이지에서 온 요청·머리말 없는 요청은 받지 않는다', async () => {
    const u = `http://127.0.0.1:${SERVE_PORT}/cdpm/hello`;
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1' } })).status, 200);
    assert.equal((await fetch(u)).status, 403);
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1', origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1', 'sec-fetch-site': 'cross-site' } })).status, 403);
  });
});
