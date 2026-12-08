// 새 탭: 기본은 뒤에 열려 사용자가 보고 있는 탭을 바꾸지 않고, front: true면 앞에 열린다.
// 테스트 전용 포트(29221~)와 임시 저장소, 창 없는 브라우저 (창 없는 크롬은 모든 탭을 visible로 알리므로 앞 탭 표시(·front)로만 본다).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-front-'));
const ENV = { ...process.env, CDPM_HOME: HOME, CDPM_TEST_PORT_BASE: '29221' } as Record<string, string>;
const SLOT = 1;

type R = { text: string; isError: boolean };
async function call(c: Client, name: string, args: Record<string, unknown>): Promise<R> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), isError: !!r.isError };
}
const ok = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await call(c, name, args);
  assert.ok(!r.isError, `${name}: ${r.text}`);
  return r.text;
};

describe('새 탭을 앞에 열기', () => {
  let c: Client;
  let site: http.Server;
  let base = '';
  before(async () => {
    site = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<title>p</title><p>보고서</p>'); });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
    c = new Client({ name: 'front', version: '0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: ENV }));
    await ok(c, 'browser_launch', { slot: SLOT, headless: true, agent: 'A', url: base });
  });
  after(async () => {
    await call(c, 'browser_close', { slot: SLOT }).catch(() => undefined);
    await c?.close();
    site?.close();
    fs.rmSync(HOME, { recursive: true, force: true });
  });

  const frontId = async () => (await ok(c, 'browser_tabs', { slot: SLOT, agent: 'A' })).split('\n').find((l) => l.includes('·front'))?.match(/\[(t\d+)\]/)?.[1];

  it('기본 새 탭은 뒤에 열린다', async () => {
    const before = await frontId();
    assert.ok(before);
    const t = await ok(c, 'browser_tab_new', { slot: SLOT, agent: 'A', url: `${base}/back` });
    const id = t.match(/Opened new tab: tab \d+ \[(t\d+)\]/)?.[1];
    assert.ok(id, t);
    assert.equal(await frontId(), before, '앞 탭이 바뀌면 안 됨');
  });

  it('front: true 새 탭은 앞에 열린다', async () => {
    const t = await ok(c, 'browser_tab_new', { slot: SLOT, agent: 'A', url: `${base}/report`, front: true });
    const id = t.match(/Opened new tab in front: tab \d+ \[(t\d+)\]/)?.[1];
    assert.ok(id, t);
    assert.equal(await frontId(), id);
  });

  it('browser_tab_select로 뒤 탭을 앞으로', async () => {
    const tabs = await ok(c, 'browser_tabs', { slot: SLOT, agent: 'A' });
    const back = tabs.split('\n').find((l) => l.includes('/back') && !l.includes('·front'))?.match(/\[(t\d+)\]/)?.[1];
    assert.ok(back, tabs);
    await ok(c, 'browser_tab_select', { slot: SLOT, agent: 'A', tab: back });
    assert.equal(await frontId(), back);
  });
});
