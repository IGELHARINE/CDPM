// 비밀 입력: 비밀번호처럼 대화·화면에 드러내면 안 되는 값을 사용자가 CDPM에 맡기고, Claude는 이름만 넘겨 치게 한다.
// - 저장은 사용자가 터미널에서 `cdpm secret set 이름` (값은 화면에 안 보이게 받음). Claude는 값을 모른다.
// - 맥은 키체인, 윈도우는 그 사용자 계정으로만 풀리는 암호화(DPAPI), 그 밖은 본인만 읽는 파일(0600).
// - 사이트에 묶을 수 있다(--site). 묶지 않은 비밀은 비밀번호 칸에만 넣는다 (다른 사이트 글에 속아 엉뚱한 칸에 넣지 않게).
// - 한 번 쓴 값은 이 프로세스가 돌려주는 모든 결과에서 가린다(redact).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cdpmHome } from './paths.js';

export interface SecretInfo { site?: string; at: string; store: 'keychain' | 'dpapi' | 'file'; data?: string }
const SERVICE = 'cdpm-secret';
const indexFile = () => path.join(cdpmHome(), 'secrets.json');
export const validSecretName = (n: string) => /^[A-Za-z0-9._-]{1,40}$/.test(n);

function readIndex(): Record<string, SecretInfo> {
  try { return JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as Record<string, SecretInfo>; } catch { return {}; }
}
function writeIndex(idx: Record<string, SecretInfo>) {
  fs.mkdirSync(path.dirname(indexFile()), { recursive: true });
  const tmp = `${indexFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(idx, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, indexFile());
}
const run = (cmd: string, args: string[], input?: string) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  const p = execFile(cmd, args, { timeout: 15000, windowsHide: true }, (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) }));
  if (input !== undefined) { p.stdin?.end(input); }
});

export async function setSecret(name: string, value: string, site?: string): Promise<void> {
  if (!validSecretName(name)) throw new Error('이름은 영문·숫자·._- 로 40자까지예요.');
  if (!value) throw new Error('값이 비어 있어요.');
  const idx = readIndex();
  const info: SecretInfo = { at: new Date().toISOString(), store: 'file', ...(site ? { site: site.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') } : {}) };
  if (process.platform === 'darwin') {
    // 값은 명령줄(다른 프로그램이 볼 수 있음)이 아니라 표준 입력으로 넘긴다
    const q = (v: string) => '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    const r = await run('security', ['-i'], `add-generic-password -U -a ${q(name)} -s ${SERVICE} -w ${q(value)}\n`);
    if (r.code !== 0) throw new Error(`키체인에 넣지 못했어요: ${r.err.trim()}`);
    info.store = 'keychain';
  } else if (process.platform === 'win32') {
    const r = await run('powershell.exe', ['-NoProfile', '-Command', '$v=[Console]::In.ReadToEnd(); ConvertFrom-SecureString (ConvertTo-SecureString $v -AsPlainText -Force)'], value);
    if (r.code !== 0 || !r.out.trim()) throw new Error(`암호화하지 못했어요: ${r.err.trim()}`);
    info.store = 'dpapi'; info.data = r.out.trim();
  } else {
    info.data = Buffer.from(value, 'utf8').toString('base64');
  }
  idx[name] = info;
  writeIndex(idx);
}

export async function getSecret(name: string): Promise<{ value: string; site?: string } | undefined> {
  const info = readIndex()[name];
  if (!info) return undefined;
  let value = '';
  if (info.store === 'keychain') {
    const r = await run('security', ['find-generic-password', '-a', name, '-s', SERVICE, '-w']);
    if (r.code !== 0) return undefined;
    value = r.out.replace(/\n$/, '');
  } else if (info.store === 'dpapi' && info.data) {
    const r = await run('powershell.exe', ['-NoProfile', '-Command', '$s=ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))'], info.data);
    if (r.code !== 0) return undefined;
    value = r.out.replace(/\r?\n$/, '');
  } else if (info.data) value = Buffer.from(info.data, 'base64').toString('utf8');
  if (!value) return undefined;
  usedValues.add(value);
  return { value, ...(info.site ? { site: info.site } : {}) };
}

export function listSecrets(): { name: string; site?: string; at: string }[] {
  return Object.entries(readIndex()).map(([name, i]) => ({ name, at: i.at, ...(i.site ? { site: i.site } : {}) }));
}

export async function removeSecret(name: string): Promise<boolean> {
  const idx = readIndex();
  const info = idx[name];
  if (!info) return false;
  if (info.store === 'keychain') await run('security', ['delete-generic-password', '-a', name, '-s', SERVICE]);
  delete idx[name];
  writeIndex(idx);
  return true;
}

/** 이 사이트에서 써도 되는 비밀인지 (묶인 사이트와 그 하위 주소만) */
export function siteAllows(site: string | undefined, url: string): boolean {
  if (!site) return true;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return host === site || host.endsWith('.' + site);
}

/** 한 번 꺼내 쓴 비밀 값은 결과 글 어디에 나와도 가린다 */
const usedValues = new Set<string>();
export function redact(text: string): string {
  let out = text;
  for (const v of usedValues) {
    if (v.length < 3) continue;
    // 그대로, 그리고 JSON 글 안에 들어간 모양(따옴표·역슬래시가 이스케이프된 것)까지
    for (const form of new Set([v, JSON.stringify(v).slice(1, -1)])) if (out.includes(form)) out = out.split(form).join('••••');
  }
  return out;
}
