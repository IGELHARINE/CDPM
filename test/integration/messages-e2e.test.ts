// 진짜 MCP 서버 두 개(창 두 개 또는 에이전트 둘처럼)가 slot_send·slot_inbox로 주고받는 시험.
// 테스트 전용 포트(29221~)와 임시 저장소를 쓴다. 크롬은 창 없이 켠다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-msg-'));
const ENV = { ...process.env, CDPM_HOME: HOME, CDPM_TEST_PORT_BASE: '29221' } as Record<string, string>;
const SLOT = 1;

async function connect(name: string): Promise<Client> {
  const client = new Client({ name, version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env: ENV }));
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
  const text = r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
  assert.ok(!r.isError, text);
  return text;
}

const later = (ms: number, f: () => Promise<unknown>) => new Promise((r) => setTimeout(r, ms)).then(f);

describe('에이전트끼리 메시지 (진짜 MCP 서버 두 개)', () => {
  let a: Client;
  let b: Client;
  before(async () => {
    a = await connect('A');
    b = await connect('B');
    await call(a, 'browser_launch', { slot: SLOT, headless: true, agent: 'A' });
  });
  after(async () => {
    await call(a, 'browser_close', { slot: SLOT }).catch(() => undefined);
    await a?.close();
    await b?.close();
    fs.rmSync(HOME, { recursive: true, force: true });
  });

  it('slot_inbox wait: 다른 서버가 보낸 메시지를 바로 받음', async () => {
    await call(a, 'slot_inbox', { slot: SLOT, agent: 'A' });
    for (const delay of [300, 1500]) {
      let sentAt = 0;
      const t0 = Date.now();
      const [got] = await Promise.all([
        call(a, 'slot_inbox', { slot: SLOT, agent: 'A', wait: 30 }),
        later(delay, async () => { sentAt = Date.now(); await call(b, 'slot_send', { slot: SLOT, agent: 'B', to: 'A', text: `보냄 ${delay}` }); }),
      ]);
      const lag = Date.now() - sentAt;
      assert.match(got, new RegExp(`보냄 ${delay}`));
      assert.ok(lag < 500, `${delay}ms 뒤 보낸 메시지를 ${lag}ms 늦게 받음 (전체 ${Date.now() - t0}ms)`);
      console.log(`  inbox: ${delay}ms 뒤 보낸 메시지를 ${lag}ms 만에 받음`);
    }
  });

  it('browser_wait: 기다리는 도중 메시지가 오면 바로 멈춤', async () => {
    let sentAt = 0;
    const [got] = await Promise.all([
      call(a, 'browser_wait', { slot: SLOT, agent: 'A', text: '절대 안 나오는 글자', timeout: 20 }),
      later(800, async () => { sentAt = Date.now(); await call(b, 'slot_send', { slot: SLOT, agent: 'B', to: 'A', text: '멈춰' }); }),
    ]);
    const lag = Date.now() - sentAt;
    assert.match(got, /new message|멈춰/);
    assert.ok(lag < 1500, `browser_wait가 메시지 뒤 ${lag}ms 만에 멈춤`);
    console.log(`  browser_wait: 메시지 뒤 ${lag}ms 만에 멈춤`);
  });

  it('메시지 없이 기다리면 시간이 다 차서 돌아옴', async () => {
    const t0 = Date.now();
    const got = await call(a, 'slot_inbox', { slot: SLOT, agent: 'A', wait: 3 });
    assert.match(got, /No new messages/);
    assert.ok(Date.now() - t0 >= 2900 && Date.now() - t0 < 4500, `${Date.now() - t0}ms`);
  });
});
