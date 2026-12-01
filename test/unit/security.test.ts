// TLS·인증서 요약: 문제 찾기, 지금 페이지만 보기, 혼합 콘텐츠
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { securityReport, tlsDetailText, tlsFromResponse, tlsProblems } from '../../src/cdp/security.js';
import type { NetEntry } from '../../src/cdp/network.js';

const day = 86_400_000, now = Date.now();
const det = (over: Record<string, unknown> = {}) => ({ securityDetails: { protocol: 'TLS 1.3', keyExchange: '', keyExchangeGroup: 'X25519', cipher: 'AES_128_GCM', subjectName: '*.example.com', sanList: ['*.example.com', 'example.com'], issuer: 'Test CA', validFrom: (now - 30 * day) / 1000, validTo: (now + 90 * day) / 1000, certificateTransparencyCompliance: 'compliant', signedCertificateTimestampList: [{}, {}], serverSignatureAlgorithm: 0x0403, ...over } });
const entry = (no: number, url: string, extra: Partial<NetEntry> = {}): NetEntry => ({ no, requestId: String(no), method: 'GET', url, type: 'Script', startedAt: now, status: 200, ...extra });

it('응답에서 TLS 정보를 뽑는다', () => {
  const t = tlsFromResponse(det())!;
  assert.equal(t.protocol, 'TLS 1.3');
  assert.equal(t.serverSignature, 'ECDSA-P256-SHA256');
  assert.equal(t.sctCount, 2);
  assert.deepEqual(tlsProblems(t), []);
  assert.equal(tlsFromResponse({}), undefined);
});

it('낡은 TLS, 약한 암호, 만료·곧 만료되는 인증서를 찾는다', () => {
  assert.match(tlsProblems(tlsFromResponse(det({ protocol: 'TLS 1.1' }))!).join(), /obsolete protocol TLS 1\.1/);
  assert.match(tlsProblems(tlsFromResponse(det({ cipher: 'AES_128_CBC' }))!).join(), /weak cipher/);
  assert.match(tlsProblems(tlsFromResponse(det({ validTo: (now - day) / 1000 }))!).join(), /certificate expired/);
  assert.match(tlsProblems(tlsFromResponse(det({ validTo: (now + 5 * day) / 1000 }))!).join(), /expires in 5 days/);
});

it('지금 페이지만 요약하고, 혼합 콘텐츠와 실패한 인증서를 알린다', () => {
  const tls = tlsFromResponse(det());
  const all = [
    entry(1, 'https://old.example/', { type: 'Document', top: true, tls: tlsFromResponse(det({ protocol: 'TLS 1.0' })) }),
    entry(2, 'https://shop.example.com/', { type: 'Document', top: true, tls }),
    entry(3, 'https://cdn.example.com/a.js', { tls }),
    entry(4, 'http://ads.example.net/pixel.gif', { type: 'Image' }),
    entry(5, 'https://bad.example.org/x.js', { failed: 'net::ERR_CERT_DATE_INVALID' }),
  ];
  const r = securityReport(all);
  assert.doesNotMatch(r, /old\.example|TLS 1\.0/);
  assert.match(r, /Mixed content: 1 request/);
  assert.match(r, /ERR_CERT_DATE_INVALID/);
  assert.match(r, /Main page \(shop\.example\.com\) \[n2\]/);
  assert.match(tlsDetailText(all[3]), /Not encrypted \(http\)/);
  assert.match(securityReport([entry(1, 'https://ok.example.com/', { type: 'Document', top: true, tls })]), /^Security: secure/);
});
