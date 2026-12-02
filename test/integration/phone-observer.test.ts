// cdpm serve가 여는 '다른 기기 브라우저용 옵저버' (폰에서 Tailscale 주소:14900으로 여는 것).
// 시험에서는 CDPM_TEST_SERVE_LOCAL로 127.0.0.1에 열고(같은 계정 확인 대신 127.0.0.1만 받음), 이 PC의 관제 서버는 시험용 포트에 띄운다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const SERVE_PORT = 29482;
const PHONE_PORT = 29483;
const WATCH_PORT = 29484;

/** fetch로는 Host 머리말을 바꿀 수 없어서 직접 보낸다 */
function get(p: string, headers: Record<string, string> = {}, method = 'GET', body = ''): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PHONE_PORT, path: p, method, headers: { host: `127.0.0.1:${PHONE_PORT}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        text += d;
        // 화면 흐름(SSE)은 끝나지 않으니 첫 묶음만 보고 끊는다
        if (String(res.headers['content-type']).includes('event-stream') && text.includes('\n\n')) { req.destroy(); resolve({ status: res.statusCode ?? 0, text }); }
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('폰(다른 기기 브라우저)에서 여는 옵저버', () => {
  let home = '';
  let serve: { close: () => Promise<void>; observePort: number | null } | undefined;
  let watch: { close: (exit?: boolean) => void } | undefined;

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-phone-'));
    process.env.CDPM_HOME = home;
    process.env.CDPM_TEST_SERVE_LOCAL = '1';
    process.env.CDPM_TEST_PORT_BASE = '29400';
    const { startWatchServer } = await import('../../src/watch/server.js');
    const { startServe } = await import('../../src/remote/serve.js');
    watch = await startWatchServer(WATCH_PORT);
    serve = await startServe({ policy: { slots: null, allow: new Set() }, port: SERVE_PORT, observePort: PHONE_PORT, watchPort: WATCH_PORT, log: () => undefined });
  });

  after(async () => {
    await serve?.close();
    watch?.close(false);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('옵저버 화면을 그대로 보여 주고, 화면 흐름은 페이지의 표가 있어야 받는다', async () => {
    assert.equal(serve?.observePort, PHONE_PORT);
    const page = await get('/');
    assert.equal(page.status, 200);
    const token = /TOKEN = "([^"]+)"/.exec(page.text)?.[1];
    assert.ok(token, '페이지에 표가 들어 있어야 한다');
    const ev = await get(`/events?token=${token}`);
    assert.equal(ev.status, 200);
    assert.match(ev.text, /event: hello/);
    assert.equal((await get('/events?token=wrong')).status, 403);
    // 같은 주소에서 연 페이지의 요청은 받는다
    assert.equal((await get('/', { origin: `http://127.0.0.1:${PHONE_PORT}`, 'sec-fetch-site': 'same-origin' })).status, 200);
  });

  it('다른 이름으로 부른 것, 다른 사이트에서 부른 것, Claude 전용 요청은 거절한다', async () => {
    assert.equal((await get('/', { host: `evil.example:${PHONE_PORT}` })).status, 403);
    assert.equal((await get('/', { origin: 'http://evil.example' })).status, 403);
    assert.equal((await get('/', { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await get('/api/control', { 'content-type': 'application/json' }, 'POST', '{"cols":2}')).status, 403);
  });
});
