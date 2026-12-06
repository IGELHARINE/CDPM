// 새 CDPM 버전이 나왔는지 가끔 확인해서, 있으면 에이전트가 사용자에게 한 줄로 알리게 한다.
// - npm 레지스트리에서 최신 버전 번호만 받는다 (보내는 것은 없다: 사용자·슬롯 정보 없이 패키지 이름만 묻는다).
// - 확인은 하루에 한 번 (Claude Code 창이 여러 개여도 결과를 파일로 나눠 쓴다). 못 받으면 조용히 넘어간다.
// - 알림은 같은 버전이면 하루에 한 번까지만 (창 여러 개·세션 여러 번이어도).
// - 끄기: config.json의 updateCheck: false 또는 환경 변수 CDPM_NO_UPDATE_CHECK=1.
import fs from 'node:fs';
import path from 'node:path';
import { cdpmHome, readConfig } from './paths.js';
import { isOutdated, VERSION } from './version.js';

const LATEST_URL = 'https://registry.npmjs.org/cdpm-mcp/latest';
const CHECK_EVERY_MS = 24 * 3600_000;
const TELL_EVERY_MS = 24 * 3600_000;

interface UpdateState { checkedAt?: number; latest?: string; toldAt?: number; toldVersion?: string }

const stateFile = () => path.join(cdpmHome(), 'update.json');
function readState(): UpdateState {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as UpdateState; } catch { return {}; }
}
function writeState(s: UpdateState) {
  try { fs.mkdirSync(cdpmHome(), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* 못 쓰면 다음에 다시 */ }
}

export function updateCheckEnabled(): boolean {
  if (process.env.CDPM_NO_UPDATE_CHECK === '1') return false;
  // 시험 중에는 바깥으로 묻지 않는다
  if (process.env.CDPM_TEST_PORT_BASE) return false;
  return readConfig().updateCheck !== false;
}

/** a가 b보다 새 버전인지 (1.2.10 > 1.2.9). 숫자가 아닌 꼬리(-beta 등)가 붙은 버전은 새 버전으로 보지 않는다. */
export function isNewer(a: string, b: string): boolean {
  if (!/^\d+(\.\d+)*$/.test(a) || !/^\d+(\.\d+)*$/.test(b)) return false;
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

async function check(now = Date.now(), force = false) {
  const s = readState();
  if (!force && s.checkedAt && now - s.checkedAt < CHECK_EVERY_MS) return;
  try {
    const r = await fetch(LATEST_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) return;
    const v = ((await r.json()) as { version?: unknown }).version;
    if (typeof v === 'string') writeState({ ...readState(), checkedAt: now, latest: v });
  } catch { /* 오프라인 등: 다음에 다시 */ }
}

/** MCP 서버가 켜질 때 부른다: 바로 한 번(하루 안에 확인했으면 건너뜀), 그 뒤 6시간마다 다시 본다. */
export function startUpdateCheck() {
  if (!updateCheckEnabled()) return;
  void check();
  setInterval(() => void check(), 6 * 3600_000).unref();
}

let toldHere = false;

/**
 * 새 버전이 있으면 에이전트에게 줄 한 줄 (알릴 때가 아니면 undefined). 한 번 돌려주면 알린 것으로 적는다.
 * 이미 새 버전이 깔렸는데 이 세션만 옛 코드로 도는 경우는 따로 알리므로(다시 연결 안내) 여기서는 말하지 않는다.
 */
export function updateNote(now = Date.now()): string | undefined {
  if (toldHere || !updateCheckEnabled() || isOutdated()) return undefined;
  const s = readState();
  if (!s.latest || !isNewer(s.latest, VERSION)) return undefined;
  if (s.toldVersion === s.latest && s.toldAt && now - s.toldAt < TELL_EVERY_MS) return undefined;
  toldHere = true;
  writeState({ ...s, toldAt: now, toldVersion: s.latest });
  return `[Update] CDPM ${s.latest} is available (this is ${VERSION}). Ask the user once, in one short line in their language, whether to update now. Only if they agree, run \`cdpm update\` in a shell: it installs and checks the new version; cdpm serve and the observer (phone page too) switch to it by themselves within a minute, slots keep running, and each open Claude Code window then needs /mcp → reconnect (Codex: restart) to load it. Other PCs with remote slots need \`cdpm update\` there too.`;
}

/** 사람이 보는 한 줄 (cdpm status 등). 알림 기록은 건드리지 않는다. */
export function updateLineForHuman(): string | undefined {
  if (!updateCheckEnabled()) return undefined;
  const s = readState();
  if (!s.latest || !isNewer(s.latest, VERSION)) return undefined;
  return `새 버전 ${s.latest}이 나왔어요 (지금 ${VERSION}). 업데이트: npm install -g cdpm-mcp@latest`;
}

/** CLI에서: 하루 안에 확인한 적이 없으면(force면 늘) 잠깐 확인해 본다. */
export async function checkNowForCli(force = false) {
  if (!force && !updateCheckEnabled()) return;
  await Promise.race([check(Date.now(), force), new Promise((r) => setTimeout(r, force ? 6000 : 2000).unref())]);
}

/** 마지막으로 확인한 npm 최신 버전 */
export function latestKnown(): string | undefined {
  return readState().latest;
}
