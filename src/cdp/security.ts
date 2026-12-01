// TLS·인증서 정보 (크롬 개발자 도구 보안 탭과 같은 내용).
// 응답마다 CDP가 실어 주는 securityDetails를 기록해 두었다가 AI가 읽을 수 있게 정리한다.
// 페이지 안에서 읽는 것이 아니라 브라우저가 알려 주는 것이라 사이트는 알 수 없다 (Runtime.enable 같은 탐지 흔적 없음).
import type { NetEntry } from './network.js';

export interface TlsInfo {
  /** TLS 1.3 등 */
  protocol: string;
  keyExchange?: string;
  keyExchangeGroup?: string;
  cipher: string;
  mac?: string;
  subject: string;
  san: string[];
  issuer: string;
  /** ms (epoch) */
  validFrom: number;
  validTo: number;
  /** compliant / not-compliant / unknown */
  ct?: string;
  sctCount?: number;
  serverSignature?: string;
  ech?: boolean;
}

/** CDP Network.Response에서 뽑는다. https가 아니면 undefined. */
export function tlsFromResponse(r: { securityDetails?: Record<string, unknown> }): TlsInfo | undefined {
  const d = r.securityDetails as Record<string, any> | undefined;
  if (!d) return undefined;
  return {
    protocol: String(d.protocol ?? ''),
    keyExchange: d.keyExchange || undefined,
    keyExchangeGroup: d.keyExchangeGroup || undefined,
    cipher: String(d.cipher ?? ''),
    mac: d.mac || undefined,
    subject: String(d.subjectName ?? ''),
    san: Array.isArray(d.sanList) ? d.sanList.map(String) : [],
    issuer: String(d.issuer ?? ''),
    validFrom: Number(d.validFrom ?? 0) * 1000,
    validTo: Number(d.validTo ?? 0) * 1000,
    ct: d.certificateTransparencyCompliance || undefined,
    sctCount: Array.isArray(d.signedCertificateTimestampList) ? d.signedCertificateTimestampList.length : undefined,
    serverSignature: typeof d.serverSignatureAlgorithm === 'number' ? sigName(d.serverSignatureAlgorithm) : undefined,
    ech: typeof d.encryptedClientHello === 'boolean' ? d.encryptedClientHello : undefined,
  };
}

// TLS SignatureScheme 번호 → 이름 (흔한 것만)
function sigName(n: number): string {
  const m: Record<number, string> = { 0x0401: 'RSA-PKCS1-SHA256', 0x0501: 'RSA-PKCS1-SHA384', 0x0601: 'RSA-PKCS1-SHA512', 0x0403: 'ECDSA-P256-SHA256', 0x0503: 'ECDSA-P384-SHA384', 0x0603: 'ECDSA-P521-SHA512', 0x0804: 'RSA-PSS-SHA256', 0x0805: 'RSA-PSS-SHA384', 0x0806: 'RSA-PSS-SHA512', 0x0807: 'Ed25519', 0x0201: 'RSA-PKCS1-SHA1', 0x0203: 'ECDSA-SHA1' };
  return m[n] ?? `0x${n.toString(16).padStart(4, '0')}`;
}

const day = 86_400_000;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** 이 연결의 문제 (없으면 빈 목록) */
export function tlsProblems(t: TlsInfo, now = Date.now()): string[] {
  const out: string[] = [];
  if (/^(SSL|TLS 1\.0|TLS 1\.1)$/i.test(t.protocol)) out.push(`obsolete protocol ${t.protocol}`);
  if (/CBC|3DES|RC4|NULL/i.test(t.cipher)) out.push(`weak cipher ${t.cipher}`);
  if (t.keyExchange && /^RSA$/i.test(t.keyExchange)) out.push('no forward secrecy (RSA key exchange)');
  if (t.validTo && t.validTo < now) out.push(`certificate expired ${date(t.validTo)}`);
  else if (t.validTo && t.validTo - now < 14 * day) out.push(`certificate expires in ${Math.ceil((t.validTo - now) / day)} days (${date(t.validTo)})`);
  if (t.validFrom && t.validFrom > now) out.push(`certificate not valid until ${date(t.validFrom)}`);
  if (t.ct === 'not-compliant') out.push('not Certificate Transparency compliant');
  if (t.serverSignature && /SHA1/.test(t.serverSignature)) out.push(`SHA-1 signature (${t.serverSignature})`);
  return out;
}

/** browser_network_detail의 [Security] 칸 */
export function tlsDetailText(e: NetEntry): string {
  if (!e.url.startsWith('https:') && !e.url.startsWith('wss:')) return `  Not encrypted (${e.url.split(':')[0]}).`;
  const t = e.tls;
  if (!t) return e.failed ? `  Connection failed: ${e.failed}${/CERT|SSL|TLS|CIPHER/i.test(e.failed) ? ' (TLS/certificate problem)' : ''}` : e.fromCache ? '  Served from cache: no connection details.' : '  No TLS details (request not finished, or none reported).';
  const ke = [t.keyExchange, t.keyExchangeGroup].filter(Boolean).join(' / ');
  const lines = [
    `  Connection: ${t.protocol}${e.httpVersion ? ` · ${e.httpVersion}` : ''} · ${ke || 'key exchange n/a'} · ${t.cipher}${t.mac ? ` with ${t.mac}` : ''}${t.serverSignature ? ` · server signature ${t.serverSignature}` : ''}${t.ech !== undefined ? ` · ECH ${t.ech ? 'yes' : 'no'}` : ''}`,
    `  Certificate: ${t.subject} · issued by ${t.issuer} · valid ${date(t.validFrom)} to ${date(t.validTo)}`,
    `  Names: ${t.san.length ? t.san.slice(0, 12).join(', ') + (t.san.length > 12 ? ` (+${t.san.length - 12} more)` : '') : '(none listed)'}`,
    `  Certificate Transparency: ${t.ct ?? 'unknown'}${t.sctCount !== undefined ? ` (${t.sctCount} SCT)` : ''}`,
  ];
  if (e.remoteIp) lines.push(`  Server: ${e.remoteIp}`);
  const p = tlsProblems(t);
  lines.push(p.length ? `  [warning] ${p.join('; ')}` : '  No problems found.');
  return lines.join('\n');
}

/** browser_network security: true — 보안 탭처럼 탭 전체 요약 */
export function securityReport(all: NetEntry[]): string {
  const out: string[] = [];
  // 지금 열려 있는 페이지(마지막 맨 위 문서 이동) 이후 요청만 본다. 맨 위 문서를 모르면 마지막 문서
  let start = -1;
  for (let i = all.length - 1; i >= 0; i--) if (all[i].top) { start = i; break; }
  if (start < 0) for (let i = all.length - 1; i >= 0; i--) if (all[i].type === 'Document') { start = i; break; }
  // 리다이렉트로 이어진 맨 위 문서들은 한 번의 이동으로 본다
  while (start > 0 && all[start - 1].top && all[start - 1].status && all[start - 1].status! >= 300 && all[start - 1].status! < 400) start--;
  const entries = start >= 0 ? all.slice(start) : all;
  const lastTop = [...entries].reverse().find((e) => e.top) ?? entries.find((e) => e.type === 'Document');
  const top = lastTop?.url;
  const topHttps = !!top?.startsWith('https:');
  const topDoc = lastTop?.tls ? lastTop : undefined;
  // 문제를 먼저 모은다
  const problems: string[] = [];
  const mixed = topHttps ? entries.filter((e) => e.url.startsWith('http:') || e.url.startsWith('ws:')) : [];
  if (!topHttps && top) problems.push(`The page itself is not encrypted (${top.split('/').slice(0, 3).join('/')}).`);
  if (mixed.length) problems.push(`Mixed content: ${mixed.length} request(s) over plain http on an https page, e.g. ${mixed.slice(0, 3).map((e) => `[${'n' + e.no}] ${e.url.slice(0, 80)}`).join(', ')}`);
  // 사이트(호스트)별로 한 줄
  const byHost = new Map<string, NetEntry>();
  for (const e of entries) {
    if (!e.tls) continue;
    let host = ''; try { host = new URL(e.url).host; } catch { continue; }
    byHost.set(host, e);
  }
  for (const [host, e] of byHost) for (const p of tlsProblems(e.tls!)) problems.push(`${host}: ${p}`);
  if (lastTop?.failed && !/CERT|SSL|TLS|CIPHER/i.test(lastTop.failed)) problems.push(`The page did not load (${lastTop.failed}); no secure connection was made.`);
  const failedTls = entries.filter((e) => e.failed && /CERT|SSL|TLS|CIPHER/i.test(e.failed));
  for (const e of failedTls.slice(0, 5)) problems.push(`[n${e.no}] ${e.url.slice(0, 80)} failed: ${e.failed}`);

  out.push(problems.length ? `Security: ${problems.length} issue(s)` : topHttps ? 'Security: secure (valid certificate, secure connection, no mixed content seen)' : 'Security: no https page seen yet');
  for (const p of problems) out.push(`  [warning] ${p}`);
  if (lastTop && !topDoc && lastTop.failed) out.push('', `Main page [n${lastTop.no}] ${lastTop.url.slice(0, 80)}`, tlsDetailText(lastTop));
  if (topDoc?.tls) {
    let host = ''; try { host = new URL(topDoc.url).host; } catch { /* 그대로 */ }
    out.push('', `Main page (${host}) [n${topDoc.no}]`, tlsDetailText(topDoc));
  }
  if (byHost.size) {
    out.push('', `Origins over TLS (${byHost.size}):`);
    const rows = [...byHost].map(([host, e]) => `  ${host} — ${e.tls!.protocol}, ${e.tls!.cipher}, cert ${e.tls!.subject} by ${e.tls!.issuer.replace(/^CN=/, '')}, to ${date(e.tls!.validTo)}`);
    out.push(...rows.slice(0, 40));
    if (rows.length > 40) out.push(`  … ${rows.length - 40} more`);
  }
  const plain = [...new Set(entries.filter((e) => e.url.startsWith('http:')).map((e) => { try { return new URL(e.url).host; } catch { return ''; } }).filter(Boolean))];
  if (plain.length) out.push('', `Plain http origins: ${plain.slice(0, 15).join(', ')}`);
  out.push('', 'Per-request details: browser_network_detail id="n…" (Security section).');
  return out.join('\n');
}
