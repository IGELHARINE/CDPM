// 사용자 차례: 에이전트가 browser_wait(user: 할 일)로 사용자가 직접 해야 하는 일(캡차·로그인·본인 확인 등)을 기다리는 동안
// - 바로 운영체제 알림으로 어느 슬롯·탭에서 무엇을 해야 하는지 알리고
// - 기록부에 남겨, 다른 에이전트(메인 등)의 도구 결과 머리말에도 한 번씩 알린다.
// 기다리는 사람이 아무도 모르는 채 몇 분씩 지나가는 일을 막으려는 것.
import { osNotify } from './notify.js';
import { readRegistry, updateRegistry } from './registry/store.js';
import { ago, secondsSince } from './util.js';

export interface UserWait { agent: string; tab: string; tabNo: number; targetId: string; what: string; at: string }

/** 운영체제 알림 글: 영어 고정 (에이전트가 쓴 할 일 문장은 넣지 않는다. 그건 메인 에이전트가 사용자에게 말로 전한다) */
const notifyTitle = (slot: number | string) => `CDPM · Slot ${slot}: user action needed`;
const notifyBody = (tab: string, agent: string) => `${tab ? tab + ' · ' : ''}${agent} is waiting for you.`;

/** 이보다 오래된 기록은 무시한다 (browser_wait는 최대 10분: 서버가 도중에 꺼져 못 지운 기록) */
const STALE_SEC = 15 * 60;

/**
 * 같은 탭을 기다리는 중이거나 방금(이 시간 안) 그 탭 기다리기가 끝났으면 알림을 또 띄우지 않는다.
 * 기다리기는 메시지가 오거나 시간이 다 되면 끝나고 에이전트가 곧바로 다시 기다린다: 사용자에게는 같은 일인데 알림이 두 번 뜨던 것.
 */
const RENOTIFY_GAP_SEC = 90;

export async function startUserWait(slot: number, w: UserWait) {
  const notify = await updateRegistry((r) => {
    const rec = r.slots[String(slot)];
    if (!rec) return true;
    const waiting = rec.userWait && rec.userWait.targetId === w.targetId && secondsSince(rec.userWait.at) < STALE_SEC;
    const justEnded = rec.lastUserWait?.targetId === w.targetId && secondsSince(rec.lastUserWait.endedAt) < RENOTIFY_GAP_SEC;
    rec.userWait = w;
    return !waiting && !justEnded;
  }).catch(() => true);
  if (notify) osNotify(notifyTitle(slot), notifyBody(`Tab ${w.tabNo} [${w.tab}]`, w.agent));
}

export async function endUserWait(slot: number, at: string) {
  await updateRegistry((r) => {
    const rec = r.slots[String(slot)];
    if (rec?.userWait?.at !== at) return;
    rec.lastUserWait = { targetId: rec.userWait.targetId, endedAt: new Date().toISOString() };
    delete rec.userWait;
  }).catch(() => undefined);
}

/** 지금 사용자를 기다리는 슬롯들 (오래된 기록은 뺀다). 원격 슬롯("office:3")은 이 서버(같은 세션의 메인·서브에이전트)가 넘긴 것만 */
export function userWaits(): { slot: number | string; w: UserWait }[] {
  const local = Object.entries(readRegistry().slots)
    .filter(([, rec]) => rec.userWait && secondsSince(rec.userWait.at) < STALE_SEC)
    .map(([k, rec]) => ({ slot: Number(k) as number | string, w: rec.userWait! }));
  return [...local, ...[...remoteWaits.values()].filter((x) => secondsSince(x.w.at) < STALE_SEC)];
}

/** 원격 슬롯을 기다리는 중 (그 PC의 serve가 그 PC에서 알리지만, 사용자는 이 PC 앞에 있을 수 있다: 여기서도 알린다) */
const remoteWaits = new Map<string, { slot: string; tabArg: string; w: UserWait }>();
export function startRemoteUserWait(slot: string, agent: string, tab: string | number | undefined, what: string): () => void {
  const at = new Date().toISOString();
  const tabLabel = tab === undefined ? '' : typeof tab === 'number' || /^\d+$/.test(tab) ? `tab ${tab}` : `tab [${tab}]`;
  const key = `${slot}|${agent}|${at}`;
  const same = `${slot}|${tab ?? ''}`;
  const waiting = [...remoteWaits.values()].some((x) => `${x.slot}|${x.tabArg}` === same);
  const ended = remoteEnded.get(same);
  remoteWaits.set(key, { slot, tabArg: String(tab ?? ''), w: { agent, tab: typeof tab === 'string' && !/^\d+$/.test(tab) ? tab : '', tabNo: Number(tab) || 0, targetId: '', what, at } });
  if (!waiting && !(ended && Date.now() - ended < RENOTIFY_GAP_SEC * 1000)) osNotify(notifyTitle(slot), notifyBody(tabLabel.replace(/^tab/, 'Tab'), agent));
  return () => {
    remoteWaits.delete(key);
    if (remoteEnded.size > 200) remoteEnded.clear();
    remoteEnded.set(same, Date.now());
  };
}
const remoteEnded = new Map<string, number>();

const told = new Set<string>();
/** 다른 에이전트가 사용자를 기다리고 있으면 머리말 경고 줄 (에이전트마다 기다림 하나에 한 번) */
export function userWaitLines(agent: string): string[] {
  const out: string[] = [];
  for (const { slot, w } of userWaits()) {
    if (w.agent === agent) continue;
    const k = `${agent}|${slot}|${w.at}`;
    if (told.has(k)) continue;
    if (told.size > 500) told.clear();
    told.add(k);
    const where = w.tabNo ? `tab ${w.tabNo}${w.tab ? ` [${w.tab}]` : ''}` : w.tab ? `tab [${w.tab}]` : 'its tab';
    out.push(`[user needed] Slot ${slot}, ${where}: ${w.what} (${w.agent} is waiting for the user, since ${ago(w.at)}; CDPM showed the user a desktop notification naming the slot and tab). If you talk to the user and haven't told them yet, tell them now in one line (slot, tab, what to do).`);
  }
  return out;
}
