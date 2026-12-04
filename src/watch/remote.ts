// 옵저버(내 쪽)에 다른 PC의 슬롯을 섞어 보여 준다.
// 원격 PC의 `cdpm serve`가 내보내는 옵저버 흐름(/observe/events)을 받아, 그 PC 슬롯에 이 옵저버 안에서만 쓰는 번호를 붙여 섞는다
// (office 5번 → 1005). 관제 화면 페이지는 그 번호로 다루고, 누른 것(탭 닫기 등)은 원래 번호로 바꿔 그 PC에 넘긴다.
import { findRemotes, hello, SERVE_HEADER, SERVE_PORT, type RemotePc } from '../remote/peers.js';

/** 원격 슬롯 번호 = PC 순번 × 1000 + 그 PC의 슬롯 번호 */
const STEP = 1000;

export interface RemoteSlotInfo {
  no: number;
  /** 어느 PC (Tailscale 기기 이름, 예: desktop-ab12cd3) */
  pc: string;
  /** 그 PC의 실제 이름 (화면 표시용, 예: DESKTOP-AB12CD3) */
  pcName: string;
  /** 그 PC에서의 슬롯 번호 */
  n: number;
  [k: string]: unknown;
}

interface Link {
  pc: RemotePc;
  index: number;
  ctrl?: AbortController;
  /** 원격 옵저버가 이 연결에 붙여 준 이름 (/api/view에 쓴다) */
  id?: string;
  slots: RemoteSlotInfo[];
  retryAt?: number;
  /** 연결 상태: 붙는 중, 됨, 안 됨, 그 PC CDPM이 옛 버전(옵저버 없음) */
  state: 'connecting' | 'ok' | 'unreachable' | 'old';
}

export interface ViewWish {
  focus?: string;
  idle: boolean;
  w?: number;
  bw?: number;
  every?: number;
  /** 숨은 탭도 간격마다 찍기 (관제 화면 하나라도 켜면) */
  bgAll?: boolean;
  skip: number[];
}

export function isRemoteNo(n: number): boolean {
  return Number.isInteger(n) && n >= STEP && n % STEP >= 1 && n % STEP <= 99;
}

/** SSE 흐름을 사건 단위로 나눈다 */
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7);
        else if (line.startsWith('data: ')) data.push(line.slice(6));
      }
      yield { event, data: data.join('\n') };
    }
  }
}

export function remoteObserver(hooks: { onChange: () => void; onFrame: (no: number, id: string, data: string) => void }) {
  const links = new Map<string, Link>();   // key: PC 주소
  const order = new Map<string, number>(); // PC 이름 → 순번 (이 옵저버가 켜져 있는 동안 고정)
  let active = false;
  let syncing = false;
  let lastWish: ViewWish | undefined;

  const indexOf = (name: string) => {
    if (!order.has(name)) order.set(name, order.size + 1);
    return order.get(name)!;
  };

  async function run(link: Link) {
    const ctrl = new AbortController();
    link.ctrl = ctrl;
    const setState = (st: Link['state']) => { if (link.state !== st) { link.state = st; hooks.onChange(); } };
    if (link.state !== 'ok') setState('connecting');
    // 그 PC가 갑자기 꺼지거나 네트워크가 끊기면 연결이 "끊겼다"는 신호 없이 조용해진다 (몇 분 동안 마지막 화면에 멈춰 있게 된다).
    // 8초 넘게 아무것도 안 오면 그 PC에 짧게 물어보고, 2.5초 안에 답이 없으면 끊고 '연결 안 됨'으로 바꾼다.
    let lastAt = Date.now(), probing = false, dead = false;
    const watchdog = setInterval(() => {
      if (probing || ctrl.signal.aborted || Date.now() - lastAt < 8000) return;
      probing = true;
      void hello(link.pc.ip, 2500).then((h) => {
        probing = false;
        if (h) lastAt = Date.now();
        else if (link.ctrl === ctrl) { dead = true; ctrl.abort(); }
      });
    }, 3000);
    watchdog.unref?.();
    try {
      const res = await fetch(`http://${link.pc.ip}:${SERVE_PORT}/observe/events`, { headers: { [SERVE_HEADER]: '1' }, signal: ctrl.signal });
      if (res.status === 404) { setState('old'); throw new Error('old'); }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      for await (const ev of sseEvents(res.body)) {
        lastAt = Date.now();
        if (ev.event === 'hello') {
          setState('ok');
          link.id = (JSON.parse(ev.data) as { id?: string }).id;
          if (lastWish) void sendView(link, lastWish);
        } else if (ev.event === 'state') {
          const list = JSON.parse(ev.data) as { no: number }[];
          link.slots = list.map((s) => ({ ...s, no: link.index * STEP + s.no, pc: link.pc.name, pcName: link.pc.hostName, n: s.no }));
          hooks.onChange();
        } else if (ev.event === 'frame') {
          const f = JSON.parse(ev.data) as { slot: number; id: string; data: string };
          hooks.onFrame(link.index * STEP + f.slot, f.id, f.data);
        }
      }
    } catch {
      // 끊김: 아래에서 정리하고 잠시 뒤 다시 붙는다
    }
    clearInterval(watchdog);
    if (link.ctrl === ctrl) {
      link.ctrl = undefined;
      link.id = undefined;
      link.retryAt = Date.now() + 3000;
      if ((dead || !ctrl.signal.aborted) && link.state !== 'old') setState('unreachable');
      if (link.slots.length) {
        link.slots = [];
        hooks.onChange();
      }
    }
  }

  /** 관제 화면이 고른 PC(기기 이름)에만 붙고, 아무도 안 고른 PC는 끊는다. 훑을 때마다 부른다 (PC 찾기는 30초 기억). */
  async function sync(wanted: Set<string>) {
    active = wanted.size > 0;
    for (const l of links.values()) {
      if (wanted.has(l.pc.name)) continue;
      l.ctrl?.abort();
      l.ctrl = undefined;
      l.id = undefined;
      if (l.slots.length) { l.slots = []; hooks.onChange(); }
    }
    if (!active) return;
    if (syncing) return;
    syncing = true;
    try {
      const pcs = await findRemotes();
      const seen = new Set<string>();
      for (const pc of pcs) {
        seen.add(pc.ip);
        let l = links.get(pc.ip);
        if (!l) links.set(pc.ip, (l = { pc, index: indexOf(pc.name), slots: [], state: 'connecting' }));
        l.pc = pc;
        if (wanted.has(pc.name) && !l.ctrl && Date.now() >= (l.retryAt ?? 0)) void run(l);
      }
      for (const [ip, l] of links) {
        if (seen.has(ip)) continue;
        l.ctrl?.abort();
        links.delete(ip);
        if (l.slots.length) hooks.onChange();
      }
    } finally {
      syncing = false;
    }
  }

  function linkOf(no: number): { link: Link; n: number } | null {
    const index = Math.floor(no / STEP);
    for (const l of links.values()) if (l.index === index) return { link: l, n: no % STEP };
    return null;
  }

  async function post(link: Link, path: string, body: unknown): Promise<any> {
    const res = await fetch(`http://${link.pc.ip}:${SERVE_PORT}/observe${path}`, {
      method: 'POST',
      headers: { [SERVE_HEADER]: '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return res.json().catch(() => ({ ok: false, message: `The remote PC answered ${res.status}.` }));
  }

  function sendView(link: Link, w: ViewWish) {
    if (!link.id) return;
    const mine = (no: number) => Math.floor(no / STEP) === link.index;
    const focus = w.focus && mine(Number(w.focus.split(':')[0])) ? `${Number(w.focus.split(':')[0]) % STEP}${w.focus.slice(w.focus.indexOf(':'))}` : undefined;
    return post(link, '/api/view', { id: link.id, slots: [], focus, idle: w.idle, w: w.w, bw: w.bw, every: w.every, bgAll: w.bgAll, skip: w.skip.filter(mine).map((n) => n % STEP) }).catch(() => undefined);
  }

  return {
    sync,
    /** 그 PC(기기 이름)와의 연결 상태. 목록에 없으면(꺼짐·cdpm serve 꺼짐) 'missing' */
    stateOf(name: string): Link['state'] | 'missing' {
      for (const l of links.values()) if (l.pc.name === name) return l.state;
      return 'missing';
    },
    /** 이 번호가 어느 PC 슬롯인지 (기기 이름) */
    pcOf(no: number): string | undefined {
      return linkOf(no)?.link.pc.name;
    },
    /** 원격 PC들의 슬롯 (번호는 이 옵저버 안의 번호) */
    slots: (): RemoteSlotInfo[] => [...links.values()].flatMap((l) => l.slots),
    /** 보는 방식(크게 볼 탭·간격·폭·가림·접은 슬롯)을 원격 PC들에 알린다 */
    view(w: ViewWish) {
      lastWish = w;
      for (const l of links.values()) void sendView(l, w);
    },
    /** 관제 화면에서 누른 것을 그 PC로 넘긴다 */
    async api(path: string, body: Record<string, unknown>): Promise<any> {
      const nums = (['slot', 'from', 'to'] as const).filter((k) => k in body).map((k) => Number(body[k]));
      const owners = nums.map((n) => (isRemoteNo(n) ? linkOf(n) : null));
      if (owners.some((o) => !o)) {
        return { ok: false, status: 'failed', message: nums.some((n) => !isRemoteNo(n)) ? 'Tabs can\'t move between PCs yet.' : 'That PC is no longer connected.', notes: [] };
      }
      if (new Set(owners.map((o) => o!.link.index)).size > 1) return { ok: false, status: 'failed', message: 'Tabs can\'t move between PCs yet.', notes: [] };
      const out: Record<string, unknown> = { ...body };
      for (const k of ['slot', 'from', 'to'] as const) if (k in body) out[k] = Number(body[k]) % STEP;
      return post(owners[0]!.link, path, out);
    },
    close() {
      for (const l of links.values()) l.ctrl?.abort();
      links.clear();
    },
  };
}
