// 시크릿(일회용) 슬롯: 평소 프로필의 쿠키가 안 보이고, 끄면 임시 프로필이 지워지며, 평소 프로필은 그대로 남는다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-it-inc-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('시크릿 슬롯', () => {
  let c: Client;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await c.callTool({ name, arguments: { slot: 1, ...args } })) as { content: { type: string; text?: string }[]; isError?: boolean };
    return r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
  };
  // 쿠키 대신 localStorage로 본다 (data: 주소에서도 되고, 프로필에 저장되는 것은 같다)
  const store = async () => /"([^"]*)"/.exec((await call('browser_eval', { expression: "String(localStorage.getItem('who'))" })).split('[page content').pop() ?? '')?.[1];
  before(async () => {
    c = new Client({ name: 'cdpm-test', version: '0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'dist', 'cli.js')], env: { ...process.env, CDPM_HOME: HOME, CDPM_TEST_PORT_BASE: '29621' } as Record<string, string> }));
  });
  after(async () => { await call('browser_close', {}).catch(() => undefined); await c?.close(); fs.rmSync(HOME, { recursive: true, force: true }); });

  it('평소 프로필과 섞이지 않고, 끄면 흔적이 지워진다', async () => {
    const page = 'https://example.com/';
    await call('browser_launch', { headless: true, url: page }); await sleep(1500);
    await call('browser_eval', { expression: "localStorage.setItem('who', 'normal'); 1" });
    await call('browser_close', {}); await sleep(1000);

    const launched = await call('browser_launch', { headless: true, incognito: true, url: page }); await sleep(1500);
    assert.match(launched, /incognito/);
    assert.equal(await store(), 'null', '시크릿에서는 평소 값이 안 보인다');
    await call('browser_eval', { expression: "localStorage.setItem('who', 'incognito'); 1" });
    assert.equal(fs.readdirSync(path.join(HOME, 'incognito')).length, 1);
    assert.match(await call('browser_close', {}), /incognito/);
    for (let i = 0; i < 30 && fs.readdirSync(path.join(HOME, 'incognito')).length; i++) await sleep(300);
    assert.equal(fs.readdirSync(path.join(HOME, 'incognito')).length, 0, '끄면 임시 프로필이 지워진다');

    await call('browser_launch', { headless: true, url: page }); await sleep(1500);
    assert.equal(await store(), 'normal', '평소 프로필은 그대로');
  });
});
