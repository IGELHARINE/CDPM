// 휴먼 입력 (슬롯을 human: true로 켰을 때만): 사람이 트랙패드·마우스·키보드를 쓸 때 나오는 신호를 흉내 낸다.
// 실제 사람 기록(맥 트랙패드)과 비교해 맞춘 값: 이동 이벤트 약 8ms 간격, 짧고 빠른 밀기 + 마지막 천천히 맞추기,
// 가장 빠른 지점이 앞쪽(20~40%), 같은 자리 이벤트 섞임, 클릭 전 0.2~1.5초 멈칫, 탭(0~15ms)·꾹 누르기(약 0.2초),
// 휠은 작은 값이 8ms마다 오다 관성으로 1까지 줄고 0으로 끝남, 가끔 가로값.
// 값은 매번 무작위. 대신 동작마다 느려진다.
import type { PageSession } from '../cdp/sessions.js';

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;
export type Point = { x: number; y: number };

export const rand = (a: number, b: number) => a + Math.random() * (b - a);
/** 표준 정규분포 */
export function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
/** 로그정규 (가운데값 median, 퍼짐 sigma), lo~hi로 자름 */
export const lognormal = (median: number, sigma: number, lo: number, hi: number) => clamp(Math.exp(Math.log(median) + gauss() * sigma), lo, hi);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
export const humanSleep = (a: number, b: number) => wait(rand(a, b));
const MAC = process.platform === 'darwin';

/** 정해 둔 시각표대로 이벤트를 보내는 시계 (보내는 데 걸린 시간만큼 다음 대기를 줄인다) */
export { setMouse };
/** 이 슬롯 마우스가 지금 있는 자리 (모르면 undefined) */
export const mouseAt = (s: PageSession): Point | undefined => mouseOf(s);
/** 슬롯 단위 상태 (다른 Claude 세션과 이어 쓰기 위해 파일로 옮길 때) */
export const slotHumanMouse = { get: (slot: number) => slotMouse.get(slot), set: (slot: number, p: Point) => { slotMouse.set(slot, p); } };
export const slotHumanPress = { get: (slot: number) => slotPress.get(slot), set: (slot: number, v: 'tap' | 'click') => { slotPress.set(slot, v); } };
export function clock() {
  let start = Date.now();
  return {
    at: (ms: number) => wait(start + ms - Date.now()),
    now: () => Date.now() - start,
    /** 일정이 밀렸으면 그만큼 뒤로 미룬다 (밀린 이벤트를 한꺼번에 몰아 보내지 않게) */
    slip: (ms: number) => { start += ms; },
    /** 시각 t에 보낼 이벤트를 보낸 뒤 부른다: 보내기가 밀렸으면 남은 일정을 그만큼 미뤄 뒤 이벤트 간격을 지킨다 (몰아 보내지 않게) */
    catchUp: (t: number, slack = 4) => { const lag = Date.now() - start - t; if (lag > slack) start += lag; },
  };
}

/** 요소(사각형 네 꼭짓점) 안의 누를 자리: 가운데 근처 아무 데나 (정가운데·소수점 좌표는 사람 손에서 잘 안 나온다) */
export function pointInQuad(q: number[]): Point {
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
  const w = r - l, h = b - t, cx = (l + r) / 2, cy = (t + b) / 2;
  const x = cx + clamp(gauss() * w / 7, -w / 3, w / 3);
  const y = cy + clamp(gauss() * h / 7, -h / 3, h / 3);
  return { x: Math.round(clamp(x, l + 1, r - 1)), y: Math.round(clamp(y, t + 1, b - 1)) };
}

/**
 * 마우스는 탭마다가 아니라 슬롯(창)에 하나다: 다른 탭으로 넘어가도 마지막 자리에서 이어진다.
 * 탭을 앞으로 가져오면 사람은 위쪽 탭 줄을 눌렀으므로 마우스가 페이지 맨 위 가장자리에서 들어온다.
 */
const slotMouse = new Map<number, Point>();
const mouseOf = (s: PageSession) => slotMouse.get(s.slot) ?? s.mouse;
const setMouse = (s: PageSession, p: Point) => { s.mouse = p; slotMouse.set(s.slot, p); };
export function mouseFromTabStrip(s: PageSession, width: number) {
  const last = slotMouse.get(s.slot);
  setMouse(s, { x: Math.round(clamp(last?.x ?? rand(width * 0.2, width * 0.6), 5, width - 5)), y: 0 });
}

/** 이 슬롯에서 마우스가 처음 움직일 때: 방금 주소창·탭 줄을 쓴 것처럼 페이지 위쪽 가장자리에서 들어온다 (화면 가운데서 갑자기 나타나지 않게) */
async function pageView(s: PageSession): Promise<{ w: number; h: number } | undefined> {
  const v = (await s.evaluate<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
  return v && typeof v.w === 'number' && typeof v.h === 'number' && v.w > 0 && v.h > 0 ? v : undefined;
}
function startPoint(v: { w: number; h: number } | undefined, to: Point): Point {
  const w = v?.w ?? 1280;
  return { x: Math.round(clamp(to.x + rand(-250, 250), 5, w - 5)), y: 0 };
}

/** 베타 분포 모양 속도(앞쪽이 가장 빠름)의 누적: 0→1. 가장 빠른 곳은 (a-1)/(a+b-2) */
function betaProgress(n: number, a: number, b: number): number[] {
  const v = Array.from({ length: n }, (_, i) => { const u = (i + 0.5) / n; return u ** (a - 1) * (1 - u) ** (b - 1); });
  const sum = v.reduce((x, y) => x + y, 0);
  let acc = 0;
  return v.map((x) => (acc += x / sum));
}

/**
 * 이동 이벤트 간격 = 화면 한 프레임 (Chrome은 마우스 이동을 화면 그리기에 맞춰 보낸다: 맥 120Hz 화면 약 8.3ms, 윈도우 60Hz 화면 약 16.7ms, 실측).
 * 슬롯마다 한 번 CDPM 전용 공간에서 프레임 간격을 잰다 (페이지는 모름). 못 재면(뒤에 숨은 탭 등) 맥 8.3, 그 밖 16.7.
 */
const slotFrame = new Map<number, number>();
async function frameMs(s: PageSession): Promise<number> {
  const known = slotFrame.get(s.slot);
  if (known) return known;
  const v = (await s.evaluate<number>('new Promise((r) => { const ts = []; const f = (t) => { ts.push(t); if (ts.length < 8) requestAnimationFrame(f); else { const d = ts.slice(1).map((x, i) => x - ts[i]).sort((a, b) => a - b); r(d[3]); } }; requestAnimationFrame(f); })', { awaitPromise: true, timeoutMs: 1500 }).catch(() => undefined))?.value;
  if (typeof v === 'number' && v >= 4 && v <= 40) { slotFrame.set(s.slot, v); return v; }
  return MAC ? 8.3 : 16.7;
}
const stepMs = (frame: number) => clamp(frame + gauss() * frame * 0.14, frame * 0.75, frame * 1.35);
/** 같은 자리 이벤트(움직임 0)가 섞이는 비율: 맥 트랙패드는 가끔(실측 9%), 윈도우 마우스는 거의 없음(실측 1%) */
const SAME_FAST = MAC ? 0.06 : 0.01, SAME_SLOW = MAC ? 0.15 : 0.02;

/**
 * 직선에서 벗어나는 모양 (u: 0→1, 양끝 0). 매번 다른 모양: 휘는 곳(앞·가운데·뒤), 양(거리의 0.5~20%, 보통 4~5%),
 * 가끔 반대로 한 번 더 휘는 S자. 정해진 활 모양(4u(1-u)) 하나로 그리면 실제 기록과 달리 매번 같은 모양이 된다 (실측 비교).
 */
function bendShape(d: number): (u: number) => number {
  const bump = () => {
    const p = rand(1.2, 3.5), q = rand(1.2, 3.5), top = (p / (p + q)) ** p * (q / (p + q)) ** q;
    return (u: number) => (u ** p * (1 - u) ** q) / top;
  };
  const a1 = (Math.random() < 0.5 ? -1 : 1) * d * lognormal(0.055, 0.75, 0.004, 0.22), b1 = bump();
  const sShape = Math.random() < 0.4;
  const a2 = (sShape ? -a1 * rand(0.5, 1.1) : a1 * rand(-0.35, 0.35)), b2 = bump();
  return (u) => a1 * b1(u) + a2 * b2(u);
}

/**
 * 지금 마우스 자리에서 목표까지 움직인다: 짧고 빠른 밀기 1~3번(밀기 사이에는 손가락을 떼는 틈) 뒤,
 * 목표 몇 px 앞에서 천천히 여러 번 나눠 맞춘다. 거의 직선이고 살짝 휜다. 좌표는 정수, 가끔 같은 자리 이벤트.
 * stop()이 true를 돌려주면 그 자리에서 멈춘다 (끌기에서 HTML 드래그가 잡혔을 때 등).
 */
export async function humanMove(s: PageSession, send: Send, to: Point, opts: { buttons?: number; stop?: () => boolean } = {}) {
  const buttons = opts.buttons ?? 0;
  to = { x: Math.round(to.x), y: Math.round(to.y) }; // 마우스 좌표는 정수 (소수점 좌표는 사람 손에서 안 나온다)
  const view = await pageView(s);
  let cur = mouseOf(s) ?? startPoint(view, to);
  const emit = async (p: Point) => {
    cur = p;
    setMouse(s, p);
    // 휘거나 지나치는 길이 화면 밖(탭 줄·창 가장자리)을 지나면 그동안 페이지는 이동을 받지 않는다 (버튼을 누른 끌기는 계속 받는다)
    if (!buttons && view && (p.x < 0 || p.y < 0 || p.x >= view.w || p.y >= view.h)) return;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: buttons ? 'left' : 'none', buttons });
  };
  const total = Math.hypot(to.x - cur.x, to.y - cur.y);
  if (total < 1) return;
  const frame = await frameMs(s);
  // 빠른 밀기로 갈 곳: 목표 몇 px 앞(조금 못 미치거나 살짝 지나침)
  const residual = total > 40 && (MAC || Math.random() < 0.3) ? rand(3, 14) : 0;
  const ang = Math.atan2(to.y - cur.y, to.x - cur.x) + gauss() * 0.25;
  const over = Math.random() < 0.25 ? -1 : 1; // 대개 조금 못 미치고, 가끔 같은 방향으로 살짝 지나친다 (두 축을 따로 뒤집으면 옆으로 빗나간다)
  const aim = residual ? { x: Math.round(to.x - Math.cos(ang) * residual * over), y: Math.round(to.y - Math.sin(ang) * residual * over) } : to;
  // 맥 트랙패드는 손가락을 떼었다 다시 미는 짧은 밀기 여러 번, 윈도우 마우스는 대개 한 번에 길게 (실측)
  const strokes = MAC ? (total > 650 ? Math.round(rand(2, 3.4)) : total > 300 && Math.random() < 0.45 ? 2 : 1) : (total > 400 && Math.random() < 0.35 ? 2 : 1);
  const start = cur;
  for (let k = 1; k <= strokes; k++) {
    if (opts.stop?.()) return;
    const from = cur;
    const frac = k === strokes ? 1 : (k / strokes) * rand(0.85, 1.1);
    const target = { x: start.x + (aim.x - start.x) * frac, y: start.y + (aim.y - start.y) * frac };
    const d = Math.hypot(target.x - from.x, target.y - from.y);
    if (d >= 1) {
      // 걸리는 시간: 트랙패드 밀기는 짧고 빠르게, 마우스는 거리에 따라 길게 (실측: 80~760px에 0.1~0.9초)
      // (윈도우 실측: 한 프레임 최대 약 75px, 760px에 약 0.9초 → 먼 거리는 거리에 비례해 길게)
      const dur = MAC ? clamp(rand(105, 180) + d * 0.06, 90, 320) : clamp(rand(110, 280) + d * rand(0.3, 0.7), 100, 1400);
      const n = Math.max(4, Math.round(dur / frame));
      const prog = betaProgress(n, rand(2.2, 3.4), rand(3.6, 5.8)); // 천천히 출발 → 앞쪽에서 가장 빠름 → 길게 줄어듦
      const nx = -(target.y - from.y) / d, ny = (target.x - from.x) / d, bend = bendShape(d);
      // 손 떨림: 프레임마다 따로 튀는 잡음이 아니라 앞 값에 이어지는 느린 흔들림
      let wob = 0;
      const c = clock();
      let t = 0;
      for (let i = 0; i < n; i++) {
        if (opts.stop?.()) return;
        const u = prog[i];
        wob = wob * 0.7 + gauss() * (MAC ? 0.6 : 0.8);
        const off = bend(u) + wob * Math.min(1, 6 * u * (1 - u) + 0.2);
        const p = i === n - 1 ? { x: Math.round(target.x), y: Math.round(target.y) } : {
          x: Math.round(from.x + (target.x - from.x) * u + nx * off),
          y: Math.round(from.y + (target.y - from.y) * u + ny * off),
        };
        if (p.x !== cur.x || p.y !== cur.y || Math.random() < SAME_FAST) await emit(p);
        // 보내기가 밀려 한 프레임 넘게 늦었으면 남은 일정을 그만큼 미룬다 (밀린 점을 한꺼번에 보내면 순간적으로 튄다)
        const behind = c.now() - t - frame;
        if (behind > 0) c.slip(behind);
        await c.at((t += stepMs(frame)));
      }
    }
    if (k < strokes) await humanSleep(60, 200); // 손가락을 떼었다 다시 미는 틈 (이벤트 없음)
  }
  // 마지막 천천히 맞추기: 남은 몇 px을 작은 움직임 여러 번으로
  if (cur.x !== to.x || cur.y !== to.y) {
    // 빠른 밀기와 맞추기 사이 틈: 트랙패드는 손가락을 뗐다 다시 대고, 마우스는 거의 이어서 맞춘다 (실측)
    await (MAC ? humanSleep(50, 200) : humanSleep(15, 50));
    const subs = MAC ? Math.round(rand(1, 3.6)) : 1;
    for (let k = 1; k <= subs; k++) {
      if (opts.stop?.()) return;
      const from = cur;
      const target = k === subs ? to : { x: Math.round(from.x + (to.x - from.x) * rand(0.4, 0.8)), y: Math.round(from.y + (to.y - from.y) * rand(0.4, 0.8)) };
      // 맥 트랙패드는 천천히 여러 번, 윈도우 마우스는 몇 프레임 만에 (실측). 1px씩 앞뒤로 오가는 떨림은 넣지 않는다 (사람 기록에 없는 지그재그)
      const n = MAC ? Math.max(2, Math.round(rand(5, 16))) : Math.max(2, Math.round(rand(2, 5)));
      const c = clock();
      let t = 0;
      for (let i = 1; i <= n; i++) {
        if (opts.stop?.()) return;
        const u = i / n;
        const p = i === n ? target : { x: Math.round(from.x + (target.x - from.x) * u), y: Math.round(from.y + (target.y - from.y) * u) };
        if (p.x !== cur.x || p.y !== cur.y || Math.random() < SAME_SLOW) await emit(p);
        const behind = c.now() - t - frame;
        if (behind > 0) c.slip(behind);
        await c.at((t += stepMs(frame)));
      }
      if (k < subs) await humanSleep(15, 70);
    }
  }
  setMouse(s, to);
}

/** 손을 얹고 있는 동안의 아주 작은 흔들림 (0~1px, 같은 자리 포함). 대부분은 아무 이벤트 없이 지나간다. */
async function restJitter(s: PageSession, send: Send, ms: number) {
  const c = clock();
  const home = mouseOf(s);
  if (!home || Math.random() < (MAC ? 0.7 : 0.92)) return c.at(ms); // 마우스는 손을 얹고만 있으면 거의 안 움직인다
  const frame = await frameMs(s);
  let t = rand(30, ms * 0.6);
  while (t < ms - 20) {
    await c.at(t);
    const n = Math.round(rand(1, 6));
    for (let i = 0; i < n && c.now() < ms - 10; i++) {
      const p = { x: home.x + Math.round(gauss() * 0.4), y: home.y + Math.round(gauss() * 0.4) };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' });
      await wait(stepMs(frame));
    }
    // 흔들린 뒤 원래 자리로 (누를 자리는 바뀌지 않게)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: home.x, y: home.y, button: 'none' });
    t = c.now() + rand(300, 900);
  }
  await c.at(ms);
}

const slotPress = new Map<number, 'tap' | 'click'>();
/** 이 탭에서 누르는 버릇: 트랙패드 탭(아주 짧게) 또는 꾹 누르기 (탭마다 처음 한 번 정함) */
function pressHold(s: PageSession): number {
  if (!MAC) return lognormal(100, 0.18, 65, 160); // 마우스 버튼: 누르고 있는 시간 약 0.08~0.12초 (실측)
  s.pressStyle ??= slotPress.get(s.slot) ?? (Math.random() < 0.5 ? 'tap' : 'click'); // 누르는 버릇은 사람(슬롯) 하나의 것
  slotPress.set(s.slot, s.pressStyle);
  return s.pressStyle === 'tap' ? rand(0, 15) : lognormal(190, 0.18, 120, 280);
}

/** 누르기: 도착 후 0.2~1.5초 멈칫(가끔 미세하게 흔들림) → 누르고 있다가 → 떼기. 두 번 누르기면 사이를 사람 박자로. */
export async function humanPress(s: PageSession, send: Send, at: Point, clickCount: number, check?: () => Promise<Point>): Promise<true | Point> {
  await restJitter(s, send, lognormal(480, 0.5, 180, 1500));
  // 멈칫하는 사이 대상이 움직였으면(창 크기 변경·화면 밀림) 누르지 않고 새 자리를 돌려준다
  if (check) {
    const p = await check();
    if (Math.hypot(p.x - at.x, p.y - at.y) > 2) return p;
  }
  for (let c = 1; c <= clickCount; c++) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: c });
    try {
      await wait(c > 1 ? rand(10, 80) : pressHold(s));
    } finally {
      // 누른 채 멈추는 일이 없게 (떼기는 일시정지 중에도 나간다)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: c });
    }
    if (c < clickCount) await humanSleep(80, 150);
  }
  setMouse(s, at);
  return true;
}

/**
 * 트랙패드 한 번 쓸기의 세로값들: 몇 번에 걸쳐 올라갔다가 관성으로 천천히 1까지 줄고 0으로 끝난다.
 * 합이 want 근처(한 번 값은 최대 40). 돌려준 합만큼만 움직인다.
 */
export function swipeDeltas(want: number): number[] {
  const r = rand(0.935, 0.97);
  const ramp = Math.round(rand(4, 10));
  const raw: number[] = [];
  for (let i = 1; i <= ramp; i++) raw.push((i / ramp) ** rand(0.8, 1.4) * rand(0.8, 1.15));
  for (let v = 1; v > 0.02; v *= r) raw.push(v * rand(0.85, 1.15));
  const sum = raw.reduce((a, b) => a + b, 0);
  const peak = Math.max(...raw);
  const scale = Math.min(want / sum, rand(28, 40) / peak);
  const out = raw.map((v) => Math.max(1, Math.round(v * scale)));
  for (let i = Math.round(rand(2, 7)); i > 0; i--) out.push(1);
  out.push(0);
  return out;
}

/**
 * 휠로 스크롤: 마우스를 at 자리(스크롤할 곳 위)로 옮긴 뒤 굴린다.
 * 맥은 트랙패드처럼 쓸기(8ms마다 작은 값, 관성 꼬리, 가끔 가로값 ±1), 그 밖은 마우스 휠 한 칸(100px)씩.
 * moved()는 지금 위치를 돌려준다 (끝에 닿아 더 안 움직이면 멈춘다).
 */
/**
 * 쓸기 전 자리 고르기: CDP 휠은 한 번마다 새 스크롤로 다뤄져 그때마다 커서 밑을 대상으로 다시 고른다 (Chrome이 phase Began을 붙임).
 * 그래서 쓸기 도중 iframe·안쪽 스크롤 칸이 커서 밑으로 들어오면 휠은 그쪽으로, 스크롤은 바깥에서 일어나 '휠 없는 스크롤'이 찍힌다 (사람은 한 쓸기 동안 대상이 고정).
 * adjust는 이번 쓸기 동안 커서 밑을 지나갈 것을 피한 자리(at)와 굴려도 되는 최대 양(max)을 돌려준다.
 */
export type WheelAdjust = (at: Point, sign: number, want: number) => Promise<{ at: Point; max: number }>;

/** 윈도우: 실제 휠 메시지로 한 칸 굴리기 (못 하면 false → CDP 휠) */
export type OsWheel = (at: Point, notches: number) => Promise<boolean>;

export async function humanWheel(s: PageSession, send: Send, at: Point, total: number, moved: () => Promise<number>, opts: { path?: boolean; adjust?: WheelAdjust; osWheel?: OsWheel } = {}) {
  // 마우스를 굴릴 자리로 옮긴다. 뒤에 숨은 탭은 이동 하나가 수 초씩 걸려 경로 없이 그 자리로만
  if (opts.path === false) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' }); setMouse(s, at); }
  else await humanMove(s, send, at);
  await humanSleep(120, 400);
  const sign = Math.sign(total);
  // 마우스 휠(맥 아님)은 한 칸 100 단위로만 굴린다 (사람 휠에서 50 같은 값은 안 나온다)
  let left = MAC ? Math.abs(total) : Math.max(100, Math.round(Math.abs(total) / 100) * 100);
  let stuck = 0;
  const frame = !MAC ? 0 : opts.path === false ? 8.3 : await frameMs(s); // 뒤에 숨은 탭은 화면을 그리지 않아 못 잰다
  while (left > 2 && stuck < 2) {
    const before = await moved();
    // 이번 쓸기 동안 커서 밑을 지나갈 iframe·안쪽 칸을 피한다 (자리를 옮기거나, 닿기 전까지만 굴림)
    let budget = left;
    if (opts.adjust) {
      const a = await opts.adjust(at, sign, left);
      if (a.at.x !== at.x || a.at.y !== at.y) { await humanMove(s, send, a.at); at = a.at; await humanSleep(80, 220); }
      budget = Math.max(0, Math.min(left, a.max));
      if (!MAC) budget = Math.floor(budget / 100) * 100;
      if (budget < 3) break; // 더 굴리면 대상이 바뀐다 → 여기서 멈춘다 (부른 쪽이 결과 위치를 알린다)
    }
    const c = clock();
    let t = 0;
    const stopAt = left - budget;
    if (MAC) {
      const side = Math.random() < 0.5 ? -1 : 1; // 손가락이 살짝 비스듬히 지나가는 쪽 (한 쓸기 안에서는 한쪽으로만)
      for (const d of swipeDeltas(budget)) {
        if (left <= stopAt && d > 0) continue; // 이번 쓸기 몫을 다 갔으면 꼬리는 줄이고 끝(0)만 보낸다
        const dx = d > 0 && Math.random() < 0.28 ? side * (Math.random() < 0.1 ? 2 : 1) : 0; // 끝 이벤트(0)는 가로도 0
        const step = Math.min(d, left - stopAt);
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: dx, deltaY: sign * step });
        left -= step;
        c.catchUp(t);
        await c.at((t += clamp(frame + gauss() * frame * 0.05, frame * 0.9, frame * 1.15))); // 화면 한 프레임마다 (마우스 이동과 같은 간격)
      }
    } else {
      // 마우스 휠: 한 칸 100px. 손가락 한 번에 2~3칸(칸 사이 15~50ms)을 굴리고 0.2~0.35초 쉬었다 다시 (실측). 멀리 갈 때는 한 번에 더 많이
      const notches = left > 1200 ? Math.round(rand(3, 6)) : Math.random() < 0.15 ? 1 : Math.random() < 0.45 ? 2 : 3;
      for (let k = 0; k < notches && left - stopAt >= 100; k++) {
        const d = 100;
        // 크롬 창에 실제 휠 메시지를 넣으면 사람 휠처럼 부드럽게 스크롤된다 (CDP 휠은 한 번에 이동). 안 되면 CDP 휠
        if (!(opts.osWheel && (await opts.osWheel(at, sign)))) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: sign * d });
        left -= d;
        c.catchUp(t);
        await c.at((t += lognormal(24, 0.38, 12, 60)));
      }
    }
    await (MAC ? humanSleep(120, 380) : humanSleep(190, 360)); // 다음 쓸기·굴리기 전 틈
    stuck = (await moved()) === before ? stuck + 1 : 0;
  }
}
