// 원격 슬롯 통합 시험: 한 PC 안에서 "원격 PC"(cdpm serve)와 "내 쪽"(MCP 서버)을 따로 띄워 진짜 Chrome으로 확인한다.
// 시험 전용: serve는 CDPM_TEST_SERVE_LOCAL로 127.0.0.1에서 Tailscale 확인 없이 열리고, 내 쪽은 CDPM_TEST_REMOTES로 그 주소를 원격 PC로 본다.
// 사용자의 실제 슬롯과 부딪히지 않게 시험 전용 포트와 임시 저장소를 쓴다.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(c: Client, name: string, args: Record<string, unknown>) {
  const r = (await c.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), isError: !!r.isError, images: r.content.filter((x) => x.type === 'image').length };
}

describe('원격 슬롯 (cdpm serve)', () => {
  let serve: ChildProcess;
  let log = '';
  let c: Client;
  let site: { url: string; close: () => Promise<void> };

  before(async () => {
    site = await startSite();
    serve = spawn(process.execPath, [CLI, 'serve', '--slots', '2-3'], {
      env: { ...process.env, CDPM_HOME: HOME_B, CDPM_TEST_PORT_BASE: '29300', CDPM_TEST_SERVE_LOCAL: '1', CDPM_SERVE_PORT: SERVE_PORT },
    });
    serve.stdout!.on('data', (d) => (log += d));
    serve.stderr!.on('data', (d) => (log += d));
    for (let i = 0; i < 50 && !log.includes(SERVE_PORT); i++) await sleep(100);
    assert.match(log, new RegExp(SERVE_PORT));
    fs.writeFileSync(path.join(HOME_A, 'remotes.json'), JSON.stringify({ aliases: { testpc: 'office' } }));
    c = new Client({ name: 'claude-code', version: '0' });
    await c.connect(new StdioClientTransport({
      command: process.execPath, args: [CLI],
      env: { ...process.env, CDPM_HOME: HOME_A, CDPM_TEST_PORT_BASE: '29340', CDPM_TEST_REMOTES: 'testpc@127.0.0.1', CDPM_SERVE_PORT: SERVE_PORT } as Record<string, string>,
    }));
  });

  after(async () => {
    await call(c, 'browser_close', { slot: 'office:2' }).catch(() => undefined);
    await c?.close();
    serve?.kill();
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
    r = await call(c, 'browser_eval', { slot: 'office:2', expression: '1+1', agent: 'rt' });
    assert.ok(r.isError);
    assert.match(r.text, /--allow eval/);
  });

  it('없는 PC, 섞인 호출은 알아듣게 거절한다', async () => {
    let r = await call(c, 'browser_text', { slot: 'nopc:2' });
    assert.ok(r.isError);
    assert.match(r.text, /not found/);
    r = await call(c, 'browser_launch', { slots: [1, 'office:2'], headless: true });
    assert.ok(r.isError);
    assert.match(r.text, /can't be mixed/);
  });

  it('웹 페이지에서 온 요청·머리말 없는 요청은 받지 않는다', async () => {
    const u = `http://127.0.0.1:${SERVE_PORT}/cdpm/hello`;
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1' } })).status, 200);
    assert.equal((await fetch(u)).status, 403);
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1', origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(u, { headers: { 'x-cdpm': '1', 'sec-fetch-site': 'cross-site' } })).status, 403);
  });
});
