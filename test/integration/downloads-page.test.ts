// 다운로드 목록 페이지(chrome://downloads)는 열리고 읽히고 눌린다. 다른 브라우저 내부 페이지는 막힌다.
// 테스트 전용 포트(29221~)와 임시 저장소, 창 없는 브라우저. CDPM_TEST_BROWSER=brave|edge|chromium으로 브라우저를 고른다.
// 파일 '열기'는 PC에서 프로그램을 띄우므로 CDPM_TEST_OPEN=1일 때만 누른다.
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
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-dlp-'));
// 받은 파일은 시험용 폴더로 (사용자 다운로드 폴더를 어지르지 않게)
const DL = path.join(HOME, 'dl');
fs.mkdirSync(DL);
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ downloadDirs: { 1: DL } }));
const ENV = { ...process.env, CDPM_HOME: HOME, CDPM_TEST_PORT_BASE: '29221' } as Record<string, string>;
const SLOT = 1;
const BROWSER = process.env.CDPM_TEST_BROWSER;
const LIST = BROWSER === 'edge' ? 'edge://downloads' : 'chrome://downloads';

/** 스냅샷에서 pattern이 들어 있는 줄의 [eN] */
const refOf = (snap: string, pattern: RegExp) => { const l = snap.split('\n').find((x) => pattern.test(x) && /\[e\d+\]/.test(x)); return l ? /\[(e\d+)\]/.exec(l)![1] : undefined; };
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

describe(`다운로드 목록 페이지 (${BROWSER ?? 'chrome'})`, () => {
  let c: Client;
  let site: http.Server;
  let base = '';
  const name = `cdpm-dl-${Date.now()}.txt`;
  before(async () => {
    site = http.createServer((req, res) => {
      if (req.url === '/file') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': `attachment; filename="${name}"` }); res.end('hello'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<a href="/file">받기</a>');
    });
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
    c = new Client({ name: 'dlp', version: '0' });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: ENV }));
    await ok(c, 'browser_launch', { slot: SLOT, headless: true, agent: 'A', url: base, ...(BROWSER ? { browser: BROWSER } : {}) });
  });
  after(async () => {
    await call(c, 'browser_close', { slot: SLOT }).catch(() => undefined);
    await c?.close();
    site?.close();
    fs.rmSync(HOME, { recursive: true, force: true });
  });

  it('파일을 받고 다운로드 목록 페이지를 열어 그 파일을 본다', async () => {
    const snap = await ok(c, 'browser_snapshot', { slot: SLOT, agent: 'A' });
    const link = refOf(snap, /받기/);
    assert.ok(link, snap);
    await ok(c, 'browser_click', { slot: SLOT, agent: 'A', ref: link });
    const done = await ok(c, 'browser_download_wait', { slot: SLOT, agent: 'A', timeout: 30 });
    assert.match(done, new RegExp(name.replace(/\./g, '\\.')));
    assert.ok(fs.existsSync(path.join(DL, name)), `시험 폴더에 없음: ${done}`);
    const nav = await ok(c, 'browser_navigate', { slot: SLOT, agent: 'A', url: LIST, read: 'snapshot' });
    assert.match(nav, new RegExp(name.replace(/\./g, '\\.')), nav);
    console.log(nav.split('\n').filter((l) => /\[e\d+\]/.test(l)).slice(0, 25).join('\n'));
  });

  it('목록의 버튼을 누를 수 있다 (목록에서 지우기)', async () => {
    const snap = await ok(c, 'browser_snapshot', { slot: SLOT, agent: 'A', interactive: true });
    const remove = refOf(snap, /Remove from list|기록에서 삭제|목록에서 삭제|목록에서 제거/i);
    assert.ok(remove, snap);
    if (process.env.CDPM_TEST_OPEN === '1') {
      const file = refOf(snap, /cdpm-dl-/);
      assert.ok(file, snap);
      console.log('열기 클릭:', await ok(c, 'browser_click', { slot: SLOT, agent: 'A', ref: file }));
      return;
    }
    await ok(c, 'browser_click', { slot: SLOT, agent: 'A', ref: remove });
    const text = await ok(c, 'browser_text', { slot: SLOT, agent: 'A' });
    assert.doesNotMatch(text, new RegExp(name.replace(/\./g, '\\.')), text);
  });

  it('다른 브라우저 내부 페이지는 막힌다', async () => {
    for (const u of ['chrome://settings', 'chrome://password-manager', 'edge://settings', 'brave://settings']) {
      const r = await call(c, 'browser_navigate', { slot: SLOT, agent: 'A', url: u });
      assert.ok(r.isError && /off-limits/.test(r.text), `${u}: ${r.text}`);
    }
    const t = await call(c, 'browser_tab_new', { slot: SLOT, agent: 'A', url: 'chrome://flags' });
    assert.ok(t.isError && /off-limits/.test(t.text), t.text);
  });
});
