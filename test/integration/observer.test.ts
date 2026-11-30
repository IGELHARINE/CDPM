// 옵저버: 켜진 슬롯은 보이고 꺼진 슬롯은 숫자도 사라진다. 슬롯의 옵저버 끄기는 그 실행에만 묶인다 (슬롯을 끄고 다시 켜면 다시 보임).
// 관제 화면을 창 없는 Chrome에 띄워 실제 페이지 그대로 확인한다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

process.env.CDPM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-life-'));
process.env.CDPM_TEST_PORT_BASE = '29921';
const { launchSlot } = await import('../../src/service.js');
const { probe } = await import('../../src/cdp/targets.js');
const { CdpConnection } = await import('../../src/cdp/client.js');
const { portOf } = await import('../../src/slots.js');
const { startWatchServer } = await import('../../src/watch/server.js');

it('옵저버: 슬롯을 끄면 숫자가 사라지고, 켜면 나타나며, 옵저버 끄기는 슬롯을 다시 켜면 풀린다', async () => {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const page = (t: string) => 'data:text/html;charset=utf-8,' + encodeURIComponent(`<title>${t}</title>${t}`);
  const close = async (n: number) => { const b = await CdpConnection.connect(((await probe(n)) as { version: { webSocketDebuggerUrl: string } }).version.webSocketDebuggerUrl); await b.send('Browser.close').catch(() => {}); b.close(); for (let i = 0; i < 40 && (await probe(n, 300)).state === 'chrome'; i++) await sleep(200); };
  await launchSlot(1, 'test', { headless: true, url: page('ONE') });
  await launchSlot(2, 'test', { headless: true, url: page('TWO') });
  await launchSlot(3, 'test', { headless: true, url: 'about:blank' });
  const w = await startWatchServer(0);
  const b3 = await CdpConnection.connect(((await probe(3)) as { version: { webSocketDebuggerUrl: string } }).version.webSocketDebuggerUrl);
  const { targetId } = await b3.send<{ targetId: string }>('Target.createTarget', { url: `http://127.0.0.1:${w.port}/` });
  const vp = await CdpConnection.connect(`ws://127.0.0.1:${portOf(3)}/devtools/page/${targetId}`);
  const ev = async (e: string) => (await vp.send<{ result: { value: string } }>('Runtime.evaluate', { expression: e, returnByValue: true })).result.value;
  const view = () => ev(`[...document.querySelectorAll('.group')].map(g => g.dataset.s + (g.classList.contains('muted') ? '(옵저버 꺼짐)' : g.querySelector('.cell') ? '(칸 ' + g.querySelectorAll('.cell').length + ')' : g.classList.contains('off') ? '(Slot is off)' : '(빈 줄)')).join(' ')`);
  const waitFor = async (re: RegExp, ms = 12000) => { let v = ''; for (let i = 0; i < ms / 300; i++) { v = await view(); if (re.test(v)) return v; await sleep(300); } return '시간 초과: ' + v; };
  const check = (label: string, v: string, re: RegExp) => assert.match(v, re, label);
  check('1. 처음 (1·2·3 켜짐)', await waitFor(/1\(칸.*2\(칸/), /^1\(칸 \d\) 2\(칸 \d\) 3/);
  await close(2);
  check('2. 2번 슬롯 끔 → 2 사라짐', await waitFor(/^1\(칸 \d\) 3/), /^1\(칸 \d\) 3/);
  await launchSlot(2, 'test', { headless: true, url: page('TWO') });
  check('2. 2번 다시 켬 → 2 나타남', await waitFor(/1\(칸 \d\) 2\(칸/), /2\(칸/);
  await ev(`document.querySelector('.ghead[data-s="2"] .num').click()`);
  check('3. 2번 옵저버 끔 → 색만 꺼짐', await waitFor(/2\(옵저버 꺼짐\)/), /2\(옵저버 꺼짐\)/);
  await ev(`location.reload()`); await sleep(4000);
  check('3. 새로고침해도 꺼진 채 유지', await waitFor(/2\(옵저버 꺼짐\)/), /2\(옵저버 꺼짐\)/);
  await close(2);
  check('4. 옵저버 끈 채 2번 슬롯 끔 → 2 사라짐', await waitFor(/^1\(칸 \d\) 3/), /^1\(칸 \d\) 3/);
  await launchSlot(2, 'test', { headless: true, url: page('TWO') });
  check('4. 2번 다시 켬 → 기본값(보임)으로', await waitFor(/2\(칸/), /2\(칸 \d\)/);
  w.close(false);
  for (const n of [1, 2, 3]) await close(n).catch(() => undefined);
});
