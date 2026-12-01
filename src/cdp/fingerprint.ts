// 슬롯 Chrome이 서버에 보내는 TLS·HTTP/2 지문을 받는 쪽(지문 확인 사이트)에서 읽어 온다.
// 처음 보내는 목록(ClientHello)과 HTTP/2 설정은 CDP로는 보이지 않고, 연결을 받는 서버만 볼 수 있다.
// 그래서 슬롯 안에 보이지 않는 탭을 하나 열어 확인 사이트에 접속하고, 그 사이트가 돌려주는 JSON을 읽은 뒤 탭을 닫는다.
// - 부를 때만 접속한다. 사이트마다 시간 제한이 있고, 하나가 안 되면 다음 사이트로 간다. 다 안 되면 그렇다고만 알린다.
// - 슬롯 Chrome이 직접 접속하므로 프록시를 걸었으면 그 경로 그대로 나간다 (사이트가 보는 것과 같은 값).
import type { CdpConnection } from './client.js';

export interface Fingerprint {
  source: string;
  ja3?: string;
  ja3Hash?: string;
  ja4?: string;
  peetprint?: string;
  http2?: string;
  http2Hash?: string;
  httpVersion?: string;
  userAgent?: string;
  tlsVersion?: string;
  ip?: string;
}

interface Service { name: string; url: string; parse: (j: any) => Fingerprint }
export const SERVICES: Service[] = [
  {
    name: 'tls.peet.ws', url: 'https://tls.peet.ws/api/all',
    parse: (j) => ({ source: 'tls.peet.ws', ja3: j.tls?.ja3, ja3Hash: j.tls?.ja3_hash, ja4: j.tls?.ja4, peetprint: j.tls?.peetprint_hash, http2: j.http2?.akamai_fingerprint, http2Hash: j.http2?.akamai_fingerprint_hash, httpVersion: j.http_version, userAgent: j.user_agent, tlsVersion: tlsName(j.tls?.tls_version_negotiated), ip: j.ip }),
  },
  {
    name: 'tls.browserleaks.com', url: 'https://tls.browserleaks.com/json',
    parse: (j) => ({ source: 'tls.browserleaks.com', ja3: j.ja3_text, ja3Hash: j.ja3_hash, ja4: j.ja4, http2: j.akamai_text, http2Hash: j.akamai_hash, userAgent: j.user_agent }),
  },
];

/** 772 → TLS 1.3 (확인 사이트가 숫자로 줄 때) */
function tlsName(v: unknown): string | undefined {
  const n = Number(v);
  return ({ 772: 'TLS 1.3', 771: 'TLS 1.2', 770: 'TLS 1.1', 769: 'TLS 1.0' } as Record<number, string>)[n] ?? (v ? String(v) : undefined);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 한 사이트에서 읽기. 시간 안에 JSON이 안 오면 undefined. 탭은 늘 닫는다. */
async function readFrom(browser: CdpConnection, svc: Service, timeoutMs: number): Promise<Fingerprint | undefined> {
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', background: true }, 5000);
  try {
    const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }, 5000);
    await browser.send('Page.navigate', { url: svc.url }, 5000, sessionId).catch(() => undefined);
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(400);
      // 페이지 본래 세계에서 읽지만 Runtime.enable 없이 한 번 읽기만 한다 (확인 사이트의 JSON 본문)
      const r = await browser.send<{ result?: { value?: string } }>('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true }, 3000, sessionId).catch(() => undefined);
      const text = r?.result?.value?.trim();
      if (!text || !text.startsWith('{')) continue;
      try { return svc.parse(JSON.parse(text)); } catch { /* 아직 다 안 왔음 */ }
    }
    return undefined;
  } finally {
    await browser.send('Target.closeTarget', { targetId }, 5000).catch(() => undefined);
  }
}

/** 확인 사이트를 차례로 시도. 처음 성공한 결과와, 실패한 사이트 목록 */
export async function measureFingerprint(browser: CdpConnection, timeoutMs = 8000): Promise<{ fp?: Fingerprint; failed: string[] }> {
  const failed: string[] = [];
  for (const svc of SERVICES) {
    const fp = await readFrom(browser, svc, timeoutMs).catch(() => undefined);
    if (fp && (fp.ja4 || fp.ja3Hash)) return { fp, failed };
    failed.push(svc.name);
  }
  return { failed };
}

/** 진짜 Chrome HTTP/2 설정 (Chrome 데스크톱이 보내는 SETTINGS·WINDOW_UPDATE·의사 헤더 순서) */
const CHROME_H2 = /^1:65536;2:0;4:6291456;6:262144\|15663105\|0\|m,a,s,p$/;

/** 사람이 읽을 판단: 평범한 Chrome과 다른 점 */
export function fingerprintFindings(fp: Fingerprint, browserUa?: string): string[] {
  const out: string[] = [];
  if (fp.userAgent && /HeadlessChrome/i.test(fp.userAgent)) out.push('User-Agent says HeadlessChrome (a headless slot). Sites that check for bots will flag it; use a windowed slot for them.');
  if (fp.userAgent && !/Chrome\//.test(fp.userAgent)) out.push(`User-Agent is not Chrome: ${fp.userAgent}`);
  if (browserUa && fp.userAgent && browserUa !== fp.userAgent) out.push('User-Agent seen by the server differs from the one the browser reports (something in between rewrites it).');
  if (fp.ja4 && !/^t13d/.test(fp.ja4)) out.push(`TLS fingerprint is not a TLS 1.3 browser handshake (JA4 ${fp.ja4}).`);
  if (fp.http2 && !CHROME_H2.test(fp.http2)) out.push(`HTTP/2 fingerprint differs from desktop Chrome (${fp.http2}).`);
  if (fp.httpVersion && !/h2|h3/i.test(fp.httpVersion)) out.push(`Connection used ${fp.httpVersion}, not HTTP/2 (a proxy may be in between).`);
  return out;
}

export function fingerprintText(slot: number, r: { fp?: Fingerprint; failed: string[] }, browserUa?: string): string {
  if (!r.fp) return `Couldn't measure the fingerprint: ${r.failed.join(', ')} did not answer in time. Nothing else is affected; try again later.`;
  const fp = r.fp, f = fingerprintFindings(fp, browserUa);
  const lines = [
    `Slot ${slot} fingerprint as a server sees it (measured via ${fp.source}${r.failed.length ? `; ${r.failed.join(', ')} did not answer` : ''}):`,
    `  TLS: JA4 ${fp.ja4 ?? 'n/a'} · JA3 ${fp.ja3Hash ?? 'n/a'}${fp.peetprint ? ` · PeetPrint ${fp.peetprint}` : ''}${fp.tlsVersion ? ` · negotiated ${fp.tlsVersion}` : ''}`,
    `  HTTP/2 (Akamai format): ${fp.http2 ?? 'n/a'}${fp.http2Hash ? ` (${fp.http2Hash})` : ''}${fp.httpVersion ? ` · ${fp.httpVersion}` : ''}`,
    `  User-Agent: ${fp.userAgent ?? 'n/a'}`,
    f.length ? `Differences from regular Chrome:\n${f.map((x) => `  [warning] ${x}`).join('\n')}` : 'Verdict: looks like regular desktop Chrome (TLS 1.3 browser handshake, Chrome HTTP/2 settings, Chrome User-Agent).',
    'Note: JA3 changes between connections because Chrome shuffles extension order; JA4 and the HTTP/2 fingerprint are the stable ones. IP reputation and the site\'s own scoring are not visible here.',
  ];
  return lines.join('\n');
}
