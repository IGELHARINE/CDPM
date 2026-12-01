// 지문 확인: 평범한 Chrome과 다른 점 찾기, 확인 사이트가 안 되면 다음 사이트로, 탭은 늘 닫기
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fingerprintFindings, fingerprintText, measureFingerprint } from '../../src/cdp/fingerprint.js';

const chrome = { source: 'x', ja4: 't13d1517h2_8daaf6152771_cb7bf5808d99', ja3Hash: 'h', http2: '1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p', httpVersion: 'h2', userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36' };

it('평범한 Chrome이면 다른 점이 없고, 헤드리스·다른 HTTP2·http/1.1은 짚는다', () => {
  assert.deepEqual(fingerprintFindings(chrome, chrome.userAgent), []);
  assert.match(fingerprintText(1, { fp: chrome, failed: [] }), /looks like regular desktop Chrome/);
  assert.match(fingerprintFindings({ ...chrome, userAgent: chrome.userAgent.replace('Chrome/', 'HeadlessChrome/') }).join(), /HeadlessChrome/);
  assert.match(fingerprintFindings({ ...chrome, http2: '1:65536;4:131072;5:16384|12517377|3:0:0:201|m,p,a,s' }).join(), /HTTP\/2 fingerprint differs/);
  assert.match(fingerprintFindings({ ...chrome, httpVersion: 'HTTP/1.1' }).join(), /not HTTP\/2/);
});

function fakeBrowser(answers: (string | null)[]) {
  let created = 0, closed = 0, nav = -1;
  const send = async (method: string, params: any) => {
    if (method === 'Target.createTarget') { created++; return { targetId: 'T' + created }; }
    if (method === 'Target.attachToTarget') return { sessionId: 'S' };
    if (method === 'Page.navigate') { nav++; return {}; }
    if (method === 'Runtime.evaluate') { const a = answers[nav]; return { result: { value: a ?? '' } }; }
    if (method === 'Target.closeTarget') { closed++; return {}; }
    return {};
  };
  return { conn: { send } as any, counts: () => ({ created, closed }) };
}

it('첫 사이트가 답하지 않으면 다음 사이트로 가고, 연 탭은 모두 닫는다', async () => {
  const b = fakeBrowser([null, JSON.stringify({ ja4: 't13d1517h2_a_b', ja3_hash: 'h', akamai_text: chrome.http2, user_agent: chrome.userAgent })]);
  const r = await measureFingerprint(b.conn, 900);
  assert.equal(r.fp?.source, 'tls.browserleaks.com');
  assert.deepEqual(r.failed, ['tls.peet.ws']);
  assert.deepEqual(b.counts(), { created: 2, closed: 2 });
});

it('모든 사이트가 안 되면 그렇다고만 알린다', async () => {
  const b = fakeBrowser([null, null]);
  const r = await measureFingerprint(b.conn, 600);
  assert.equal(r.fp, undefined);
  assert.match(fingerprintText(1, r), /did not answer in time\. Nothing else is affected/);
  assert.deepEqual(b.counts(), { created: 2, closed: 2 });
});
