import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.js';
import { nowIso } from '../util.js';
import { readFileIfExists, withLock, writeFileAtomic } from './lock.js';
import { readRegistry } from './store.js';

export interface Message {
  seq: number;
  at: string;
  from: string;
  to: string | null;
  text: string;
}

const MAX_LINES = 1000;
const KEEP_LINES = 500;
const FIRST_VISIT_BACKLOG = 20;

/** 파일이 그대로면 다시 읽지 않는다 (기다리는 도중 자주 확인해도 파일 정보만 본다). 키: 파일 경로 */
const cache = new Map<string, { sig: string; msgs: Message[] }>();

function signature(file: string): string | undefined {
  try {
    const st = fs.statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** forWrite: 고쳐 쓸 쪽이면 잠깐 못 읽었을 때 던진다 (빈 목록으로 여기면 seq가 1부터 다시 매겨짐). */
function readAll(slot: number, forWrite = false): Message[] {
  const file = paths.messages(slot);
  const sig = signature(file);
  const hit = sig !== undefined ? cache.get(file) : undefined;
  if (hit && hit.sig === sig) return hit.msgs;
  let raw: string | undefined;
  try {
    raw = readFileIfExists(file);
  } catch (e) {
    if (forWrite) throw e;
  }
  if (raw === undefined) return [];
  const out: Message[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Message);
    } catch {
      // 깨진 줄은 건너뜀
    }
  }
  // 읽는 사이에 파일이 바뀌었을 수 있으니 읽기 전에 본 정보와 같을 때만 기억한다 (다르면 다음에 다시 읽음)
  if (sig !== undefined && signature(file) === sig) cache.set(file, { sig, msgs: out });
  return out;
}

/** forWrite: 고쳐 쓸 쪽이면 잠깐 못 읽었을 때 던진다 (빈 커서로 덮어쓰면 모두가 메시지를 다시 받음). */
function readCursors(slot: number, forWrite = false): Record<string, number> {
  let raw: string | undefined;
  try {
    raw = readFileIfExists(paths.cursors(slot));
  } catch (e) {
    if (forWrite) throw e;
  }
  if (raw === undefined) return {};
  try {
    return JSON.parse(raw) as Record<string, number>;
  } catch {
    return {};
  }
}

export async function sendMessage(slot: number, from: string, text: string, to: string | null): Promise<Message> {
  return withLock(async () => {
    const all = readAll(slot, true);
    const msg: Message = { seq: (all.at(-1)?.seq ?? 0) + 1, at: nowIso(), from, to, text };
    const file = paths.messages(slot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (all.length + 1 > MAX_LINES) {
      const kept = [...all.slice(-(KEEP_LINES - 1)), msg];
      await writeFileAtomic(file, kept.map((m) => JSON.stringify(m)).join('\n') + '\n');
    } else {
      fs.appendFileSync(file, JSON.stringify(msg) + '\n');
    }
    return msg;
  });
}

function visibleTo(agent: string, m: Message) {
  return m.from !== agent && (m.to === null || m.to === agent);
}

/** 안 읽은 메시지를 가져오고 읽음 처리한다. */
export async function takeUnread(slot: number, agent: string): Promise<Message[]> {
  const all = readAll(slot);
  const cursors = readCursors(slot);
  const lastSeq = all.at(-1)?.seq ?? 0;
  const cursor = cursors[agent];
  let unread: Message[];
  if (cursor === undefined) {
    // 처음 온 에이전트에게는 먼저 오간 메시지를 보여 주되, 이 슬롯을 지금 켠 뒤의 것만 (메시지 파일은 슬롯을 꺼도 남으므로
    // 그러지 않으면 지난 작업의 지시·멈춤 안내가 새 메시지처럼 전달된다)
    const since = Date.parse(readRegistry().slots[String(slot)]?.launchedAt ?? '') || 0;
    unread = all.filter((m) => visibleTo(agent, m) && Date.parse(m.at) >= since).slice(-FIRST_VISIT_BACKLOG);
  } else {
    unread = all.filter((m) => m.seq > cursor && visibleTo(agent, m));
  }
  if (cursor !== lastSeq) {
    await withLock(async () => {
      const c = readCursors(slot, true);
      c[agent] = Math.max(c[agent] ?? 0, lastSeq);
      // 에이전트 이름이 계속 늘어나도 파일이 커지지 않게, 가장 오래 안 읽은 이름부터 지운다.
      const names = Object.keys(c);
      if (names.length > 200) names.sort((a, b) => c[a] - c[b]).slice(0, names.length - 200).forEach((n) => delete c[n]);
      await writeFileAtomic(paths.cursors(slot), JSON.stringify(c, null, 2));
    });
  }
  return unread;
}

/** 읽음 처리하지 않고, 이 에이전트에게 새 메시지가 왔는지만 본다 (기다리는 도중 바로 멈추기 위해). */
export function hasUnread(slot: number, agent: string): boolean {
  const cursor = readCursors(slot)[agent];
  const since = Date.now() - 60_000;
  return readAll(slot).some((m) => visibleTo(agent, m) && (cursor === undefined ? Date.parse(m.at) >= since : m.seq > cursor));
}

/** 메시지 파일이 바뀌면 깨운다. 감시를 못 하는 환경(일부 네트워크 폴더 등)이면 undefined → 짧은 간격으로 확인. */
function watchMessages(slot: number, onChange: () => void): fs.FSWatcher | undefined {
  const file = paths.messages(slot);
  const name = path.basename(file);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const w = fs.watch(path.dirname(file), { persistent: false }, (_ev, f) => {
      if (!f || f.toString() === name) onChange();
    });
    w.on('error', () => undefined);
    return w;
  } catch {
    return undefined;
  }
}

/** 감시가 이벤트를 놓쳐도 이 간격 안에는 알아챈다 */
const WATCH_FALLBACK_MS = 1000;
/** 감시를 못 할 때 확인 간격 (예전 방식) */
const POLL_MS = 100;

/** 안 읽은 메시지가 생길 때까지 최대 waitSec초 기다린다. 메시지 파일이 바뀔 때만 다시 읽으므로 기다리는 동안 거의 일하지 않는다. */
export async function waitUnread(slot: number, agent: string, waitSec: number): Promise<Message[]> {
  const deadline = Date.now() + waitSec * 1000;
  let wake: (() => void) | undefined;
  let changed = false;
  const watcher = watchMessages(slot, () => { changed = true; wake?.(); });
  try {
    for (;;) {
      changed = false;
      const got = await takeUnread(slot, agent);
      if (got.length || Date.now() >= deadline) return got;
      if (changed) continue; // 읽는 사이에 바뀜
      const ms = Math.min(watcher ? WATCH_FALLBACK_MS : POLL_MS, Math.max(0, deadline - Date.now()));
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        wake = () => { clearTimeout(t); resolve(); };
      });
      wake = undefined;
    }
  } finally {
    watcher?.close();
  }
}

/** 이미 읽음 처리된(머리말로 전달된) 최근 메시지. inbox에 새 메시지가 없을 때 참고로 보여준다. */
export function recentDelivered(slot: number, agent: string, max = 5, withinSec = 600): Message[] {
  const cursor = readCursors(slot)[agent] ?? 0;
  const since = Date.now() - withinSec * 1000;
  return readAll(slot)
    .filter((m) => m.seq <= cursor && visibleTo(agent, m) && Date.parse(m.at) >= since)
    .slice(-max);
}
