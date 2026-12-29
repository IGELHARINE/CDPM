// 관제 화면(옵저버) 서버 (`cdpm observe`). MCP 서버와 따로 도는 작은 웹 서버다.
//  - 슬롯 Chrome의 디버깅 포트에 직접 붙어 탭 화면을 받아, 보는 페이지에 한 줄 연결(SSE)로 흘려보낸다.
//  - 관제 화면에서 누른 것(탭 닫기·넘기기·슬롯 멈추기 등)은 AI를 거치지 않고 여기서 Chrome에 바로 시킨다.
//    에이전트에게는 슬롯 메시지로 "사용자가 이렇게 했다"고만 알린다.
//  - 이 PC 안에서만 열리고(127.0.0.1), 요청마다 이 서버가 만든 표(token)를 확인한다:
//    화면에 로그인된 내용이 그대로 나오고 탭을 닫을 수도 있으므로, 다른 웹 페이지가 이 주소를 부르지 못하게 한다.
import { markSelfCdpm } from '../chrome/foreign.js';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import qrcode from 'qrcode-generator';
import { CdpConnection } from '../cdp/client.js';
import { listPages, listPagesAndPrints, probe, type PageTarget, waitTabSettled } from '../cdp/targets.js';
import { bubbleDetail, hostsOf, permissionBubbles, type BubbleDetail } from '../chrome/bubbles.js';
import { macPermissionBubbles, macTabStrip, stopMacBubbles, type StripTab } from '../chrome/mac-bubbles.js';
import { stopWinTabs, winTabStrip } from '../chrome/win-tabs.js';
import { cdpmHome } from '../paths.js';
import { pauseSlots, resumeSlots } from '../pause.js';
import { sendMessage } from '../registry/messages.js';
import { withSlotLock } from '../registry/lock.js';
import { readRegistry } from '../registry/store.js';
import { forgetSlot, humanOn } from '../service.js';
import { sweepForeign } from '../chrome/foreign.js';
import { pidAlive, secondsSince, sleep } from '../util.js';
import { colorOf, isValidSlot, portOf } from '../slots.js';
import { installedVersion, VERSION } from '../version.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { moveTab, WATCH_AGENT, type MoveRequest } from './move.js';
import { watchPage } from './page.js';
import { isRemoteNo, remoteObserver, type ViewWish } from './remote.js';

export const WATCH_PORT = 14900;
const SCAN_MS = 1000;       // 탭 목록·기록부를 다시 보는 간격
const FAST_MS = 1000;       // 화면이 바뀌고 있는 탭을 찍는 간격 (기본값. 관제 화면에서 1·2·5·10·30초로 고른다)
const SLOW_MS = 3000;       // 알림창이 떠 있는 탭을 다시 볼 때까지 기다리는 시간
/** 관제 화면에서 고를 수 있는 화면 받는 간격 */
export const EVERY_CHOICES = [250, 500, 1000, 2000, 5000, 10_000, 30_000];
/** 관제 화면 배경 (page.ts의 BGS와 같은 이름) */
export const BG_KINDS = ['none', 'dots', 'wide', 'grid', 'fine', 'cross', 'diag', 'blue', 'glow', 'grain'];
const SMALL_W = 640, BIG_W = 1600;
// 녹화 스트림의 폭은 관제 화면에서 칸이 실제로 그려지는 크기에 맞춘다 (작게 받아 크게 늘리면 글자가 뭉개진다).
// 자주 다시 시작하지 않게 몇 단계로만 나눈다.
const WIDTHS = [640, 960, 1280, 1600, 2000, 2560];
const fitWidth = (px: number) => WIDTHS.find((w) => w >= px) ?? WIDTHS[WIDTHS.length - 1];
const IDLE_EXIT_MS = 10 * 60_000;

export const watchInfoFile = () => path.join(cdpmHome(), 'watch.json');

interface TabState {
  targetId: string;
  /** 마지막으로 관제 화면에 보낸 시각, 간격이 안 돼서 미뤄 둔 전송 */
  sentAt?: number;
  flush?: ReturnType<typeof setTimeout>;
  conn?: CdpConnection;
  watching: boolean;
  hidden?: boolean;
  casting?: number;       // 지금 받고 있는 녹화 스트림의 폭
  last?: string;
  lastHash: string;
  same: number;
  /** 녹화 스트림에서 마지막으로 그림이 온 때, 직접 한 장 찍은 때 */
  castAt?: number;
  shotAt?: number;
  /** 탭 목록에서 본 주소·제목 (페이지를 건드리지 않고 바뀐 것을 안다) */
  seenUrl?: string;
  seenTitle?: string;
  /** 뒤에 숨은 탭: 주소·제목이 바뀌어 한 장 찍어야 함 / 자리 잡힌 뒤 한 번 더 찍을 시각 */
  dirty?: boolean;
  /** 바뀐 뒤 다시 찍을 때들 (뒤에 숨은 탭은 늦게 다 그려지므로 몇 번 나눠 찍는다) */
  settleAt?: number[];
  /** 기다리는 중인 이 탭의 확인 루프를 바로 깨운다 */
  wake?: () => void;
  /** 이 탭의 확인 루프가 지금 돌고 있는지 (같은 탭에 루프가 둘 생기지 않게) */
  running?: boolean;
  /** 제목만 바뀐 숨은 탭: 다시 찍을지 (제목이 계속 바뀌는 사이트에서 숨은 탭을 계속 그리게 하지 않도록 30초에 한 번까지) */
  titleDirty?: boolean;
  titleShotAt?: number;
  /** 숨은 탭 찍기가 실패한 때 (실패하면 잠시 쉬었다 다시 한다) */
  failAt?: number;
  /** 페이지가 띄운 알림창(alert·confirm·prompt·떠나기 확인). 떠 있는 동안 탭이 멈춰 화면을 찍을 수 없다 */
  dialog?: { type: string; message: string; defaultPrompt?: string };
  /** 붙을 때 탭이 답하지 않음 (이미 알림창이 떠 있거나 무거운 작업 중) */
  unresponsive?: boolean;
}

interface TabInfo {
  targetId: string;
  id: string;
  /** CDPM이 이 탭을 처음 본 순서 (탭 번호 t1, t2 …의 순서) */
  seq: number;
  title: string;
  url: string;
  hidden?: boolean;
  /** 그 슬롯 창에서 앞에 있는 탭 (보이는 탭. 창이 최소화·가려져 보이는 탭이 없으면 마지막으로 앞에 있던 탭) */
  front?: boolean;
  openedBy?: string;
  last?: { agent: string; action: string; at: string };
  summary?: string;
  /** 탭을 멈추게 하는 것: 알림창, 응답 없음. print는 이 칸이 인쇄 창이라는 뜻 */
  dialog?: { type: string; message: string; defaultPrompt?: string };
  print?: boolean;
  unresponsive?: boolean;
  /** 에이전트가 이 탭에서 사용자가 할 일(캡차·로그인 등)을 기다리는 중 (기다리기 시작한 시각) */
  userWait?: string;
}

interface SlotInfo {
  no: number;
  color: string;
  running: boolean;
  headless?: boolean;
  incognito?: boolean;
  paused?: { agent: string; at: string };
  proxy?: boolean;
  /** Chrome이 아닌 브라우저로 켠 슬롯이면 그 이름 (brave 등) */
  browser?: string;
  /** 휴먼 입력 슬롯 (슬롯 번호 아래 "human" 표시) */
  human?: boolean;
  /** CDPM이 아닌 자동화 프로그램이 이 슬롯에 붙은 기록 (다시 켤 때까지) */
  foreign?: { name: string; at: string }[];
  tabs: TabInfo[];
  /** 이 슬롯을 켠 그 한 번을 가리키는 값 (켠 시각). 다시 켜면 바뀐다: 관제 화면이 '옵저버 끔'을 이번 실행에만 묶는 데 쓴다 */
  run?: string;
  /** 그 슬롯 창에 떠 있는 Chrome 권한 요청 말풍선 (Windows 창 모드만). 어느 탭 것인지는 확실히 알 수 없어 슬롯에 따로 한 칸으로 보여 준다 */
  bubbles?: { key: string; title: string; texts?: string[]; buttons?: string[] }[];
}

interface Activity { at: string; slot: number; tab?: string; who: string; what: string; title?: string }

interface Client { res: http.ServerResponse; slots: Set<number> | 'all'; /** 보고 있는 PC: 'local'(이 PC) 또는 다른 PC의 Tailscale 기기 이름 */ pc?: string; /** 마지막으로 알린 그 PC와의 연결 상태 */ pcState?: string; focus?: string; /** 관제 화면이 다른 탭 뒤에 가려져 안 보이는 중 (그동안은 화면을 받지 않는다) */ idle?: boolean; /** 관제 화면에서 접어 둔 슬롯 (탭 목록은 주고 화면은 받지 않는다) */ skip?: Set<number>; /** 화면 받는 간격(ms). 이 관제 화면이 고른 값 */ every?: number; /** 숨은 탭도 간격마다 찍기 */ bgAll?: boolean; /** 칸 하나, 크게 본 칸이 화면에서 차지하는 폭 (실제 픽셀) */ w?: number; bw?: number }

/** embedded: cdpm serve 안에서 다른 PC에 화면을 내보내려고 띄운 옵저버 (watch.json을 쓰지 않고, 저절로 꺼지지 않고, 다른 PC 슬롯을 섞지 않는다) */
export async function startWatchServer(wantPort = WATCH_PORT, opts: { embedded?: boolean } = {}): Promise<{ port: number; token: string; close: (exit?: boolean) => void }> {
  markSelfCdpm(); // 다른 CDPM이 이 프로세스를 다른 자동화 프로그램으로 잘못 알지 않게
  /** 실제로 열린 포트 (0을 주면 빈 포트를 골라 준다: 시험용) */
  let port = wantPort;
  const token = randomBytes(18).toString('hex');
  /** Claude(`cdpm observe --device …`)가 열린 관제 화면을 바꿀 때 쓰는 표. watch.json(이 PC 사용자 폴더)에만 둔다 */
  const ctl = randomBytes(18).toString('hex');
  const clients = new Set<Client>();
  const tabs = new Map<string, TabState>();          // key: `${slot}:${targetId}`
  let slots: SlotInfo[] = [];
  let lastState = '';
  const activity: Activity[] = [];
  const seenAction = new Map<string, string>();      // 탭 → 마지막으로 본 조작 시각
  let known = new Set<string>();
  let idleSince = Date.now();

  const push = (event: string, data: unknown, only?: (c: Client) => boolean) => {
    const s = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) if (!only || only(c)) c.res.write(s);
  };
  // 관제 화면은 PC 하나씩 본다 (사이드바에서 고름). 슬롯 번호로 어느 PC 것인지 안다
  const pcOfNo = (slot: number) => (isRemoteNo(slot) ? remote?.pcOf(slot) : 'local');
  const wants = (c: Client, slot: number) => pcOfNo(slot) === (c.pc ?? 'local') && (c.slots === 'all' || c.slots.has(slot));
  // 켜진 슬롯만 보여 준다. 꺼진 슬롯은 번호를 직접 골라 연 경우(cdpm observe 1 2)에만 'Slot is off'로 보여 준다
  const slotsFor = (c: Client) => slots.filter((s) => wants(c, s.no) && (s.running || c.slots !== 'all'));
  // 보고 있는 사람이 있는 슬롯만 화면을 받는다 (관제 화면이 가려져 있으면 그 사람은 안 보는 것으로 친다)
  // 그 슬롯을 지금 실제로 보는 사람 (관제 화면이 가려져 있거나 그 슬롯을 접어 둔 사람은 빼고)
  const sees = (c: Client, slot: number) => !c.idle && wants(c, slot) && !c.skip?.has(slot);
  const anyWants = (slot: number) => [...clients].some((c) => sees(c, slot));
  // 활동 기록은 관제 화면에서 더 보여 주지 않는다 → 보내지 않고 최근 것만 조금 남긴다 (나중에 쓸 때를 위해)
  const note = (a: Activity) => { activity.push(a); if (activity.length > 200) activity.shift(); };
  // 다른 PC(cdpm serve)의 슬롯: 그 PC가 보내 주는 상태·화면을 그대로 섞는다 (번호는 이 옵저버 안의 번호, 예: office 5번 → 1005)
  const remoteLast = new Map<string, string>();   // `${번호}:${탭}` → 마지막 화면
  const remote = opts.embedded ? null : remoteObserver({
    onChange: () => { lastState = ''; soonScan(); },
    onFrame: (no, id, data) => { remoteLast.set(`${no}:${id}`, data); push('frame', { slot: no, id, data }, (c) => sees(c, no)); },
  });
  // 사이드바의 PC 고르기: Tailscale 로그인 상태와 내 기기 목록 (15초마다 다시 본다, 바뀌면 보낸다)
  let pcsJson = '', pcsAt = 0, pcsBusy = false;
  let overview: unknown, localName = '';
  const pcsFor = () => pcsJson;
  // 이 PC 슬롯 수: 다른 PC를 보는 동안에도 맞게 (그동안은 이 PC 슬롯을 훑지 않는다) 기록부의 살아 있는 프로세스로 센다
  const localCount = () => { try { return Object.values(readRegistry().slots).filter((r) => !!r.pid && pidAlive(r.pid)).length; } catch { return 0; } };
  /** 이 PC 이름 (맥은 시스템 설정의 컴퓨터 이름: "홍길동의 MacBook Pro"처럼 Tailscale에 나오는 이름과 같다) */
  async function thisPcName(): Promise<string> {
    if (localName) return localName;
    const { hostname } = await import('node:os');
    localName = hostname().replace(/\.local$/, '');
    if (process.platform === 'darwin') {
      const { execFile } = await import('node:child_process');
      localName = await new Promise<string>((r) => execFile('scutil', ['--get', 'ComputerName'], { timeout: 2000 }, (e, out) => r(!e && out.trim() ? out.trim() : localName)));
    }
    return localName;
  }
  async function pushPcs(force = false) {
    if (pcsBusy || !clients.size) return;
    pcsBusy = true;
    try {
      // Tailscale 상태·기기 목록은 15초마다 다시 묻고, 이 PC 슬롯 수는 훑을 때마다 새로 센다
      if (force || !overview || Date.now() - pcsAt > 15_000) {
        const { pcOverview } = await import('../remote/peers.js');
        overview = await pcOverview();
        pcsAt = Date.now();
      }
      const o = overview as { self?: { hostName?: string; name?: string } };
      // 폰에서 이 옵저버를 여는 주소 안내용: 이 PC의 Tailscale 이름과, cdpm serve가 켜져 있으면 그 포트
      let phone: number | null = null;
      try { const sv = JSON.parse(fs.readFileSync(path.join(cdpmHome(), 'serve.json'), 'utf8')) as { pid: number; observePort?: number | null }; if (pidAlive(sv.pid)) phone = sv.observePort ?? null; } catch { /* 꺼짐 */ }
      // 폰 카메라로 바로 찍어 여는 QR (그 주소를 담는다)
      let qr = '';
      if (phone && o.self?.name) { const q = qrcode(0, 'M'); q.addData(`http://${o.self.name}:${phone}`); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 1, scalable: true }); }
      const local = { name: 'local', node: o.self?.name || '', phone, qr, hostName: o.self?.hostName || (await thisPcName()), os: process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux', slots: localCount() };
      const json = JSON.stringify({ ...o, local });
      if (json !== pcsJson) { pcsJson = json; for (const c of clients) c.res.write(`event: pcs\ndata: ${json}\n\n`); }
    } catch { /* 다음에 */ } finally { pcsBusy = false; }
  }
  const validNo = (n: number) => isValidSlot(n) || (!!remote && isRemoteNo(n));
  /** 원격 PC들에 알릴 보는 방식 (여러 관제 화면이면 합친다: 가장 짧은 간격, 가장 큰 폭, 모두가 접은 슬롯만 접기) */
  const wish = (): ViewWish => {
    const cs = [...clients];
    const nums = (f: (c: Client) => number | undefined) => cs.map(f).filter((x): x is number => typeof x === 'number');
    const ws = nums((c) => c.w), bws = nums((c) => c.bw), evs = nums((c) => c.every);
    const skip = remote ? remote.slots().map((s) => s.no).filter((no) => cs.every((c) => c.idle || !wants(c, no) || c.skip?.has(no))) : [];
    return {
      focus: cs.map((c) => c.focus).find((f) => !!f && isRemoteNo(Number(f.split(':')[0]))),
      idle: !cs.length || cs.every((c) => c.idle),
      bgAll: cs.some((c) => !c.idle && c.bgAll),
      ...(ws.length ? { w: Math.max(...ws) } : {}), ...(bws.length ? { bw: Math.max(...bws) } : {}), ...(evs.length ? { every: Math.min(...evs) } : {}),
      skip,
    };
  };

  // ── 화면 받기 ──
  // 앞에 보이는 탭: 녹화 스트림 (Chrome이 이미 그리고 있는 화면을 줄여 보내 줄 뿐이라 창에 변화가 없다).
  // 뒤에 숨은 탭: 그 순간의 화면을 한 장 찍는다. 숨은 탭도 최신 화면이 찍히고, 페이지는 계속 숨은 상태로 남는다.
  //   (숨은 탭을 계속 그리게 하는 포커스 에뮬레이션은 쓰지 않는다: Chrome이 수십 %씩 바빠지고 페이지가 "보이는 중"으로 안다.
  //    크기를 줄여 찍는 옵션(clip·scale)도 쓰지 않는다: 찍는 순간 실제 창이 검게 깜빡인다.)
  const deliver = (slot: number, t: TabState, data: string) => {
    const hash = createHash('md5').update(data).digest('hex');
    if (hash === t.lastHash) { t.same++; return; }
    t.lastHash = hash; t.same = 0; t.last = data;
    // 고른 간격보다 자주 보내지 않는다 (녹화 스트림은 몇 장을 미리 보내 온다). 너무 이르면 가장 최근 것만 들고 있다가 때가 되면 보낸다.
    // 크게 본 칸도 같은 간격을 따른다.
    const wait = fastMs(slot) - (Date.now() - (t.sentAt ?? 0));
    if (wait <= 0) { t.sentAt = Date.now(); push('frame', { slot, id: t.targetId, data }, (c) => sees(c, slot)); return; }
    if (!t.flush) t.flush = setTimeout(() => { t.flush = undefined; if (!t.last || !t.watching) return; t.sentAt = Date.now(); push('frame', { slot, id: t.targetId, data: t.last }, (c) => sees(c, slot)); }, wait);
  };
  /** 슬롯 안에서 앞 탭이 바뀐 것 같을 때: 그 슬롯 탭들의 보임 상태를 바로 다시 보고, 상태를 곧 보낸다 */
  const wakeSlot = (slot: number) => {
    // 앞 탭이 바뀐 것 같으면 탭 줄(별표·순서)도 바로 다시 읽는다 (3초를 기다리지 않게)
    const st = strips.get(slot);
    if (st) st.at = 0;
    for (const [key, x] of tabs) if (key.startsWith(`${slot}:`)) x.wake?.();
    soonScan();
  };
  let soonTimer: NodeJS.Timeout | undefined;
  const soonScan = () => { if (!soonTimer) soonTimer = setTimeout(() => { soonTimer = undefined; void scan(); }, 120); };
  /** 슬롯마다 마지막으로 앞에 있던 탭 (창이 최소화·가려지면 이 탭에 별표를 둔다) */
  const lastFront = new Map<number, string>();
  /** CDPM이 번호를 아직 안 붙인 탭(사람이 직접 연 탭 등)을 관제가 처음 본 순서 → 칸 순서가 섞이지 않게 */
  const firstSeen = new Map<string, number>();
  let seenCounter = 0;
  /** macOS: 슬롯 Chrome의 탭 줄 순서 (접근성으로 읽음, 3초마다). CDP로는 탭 줄 순서를 알 수 없다 */
  const strips = new Map<number, { at: number; tabs: StripTab[]; reading?: boolean }>();
  /** 권한 요청 말풍선의 글·버튼 (말풍선마다 한 번만 읽는다) */
  const bubbleInfo = new Map<string, BubbleDetail>();
  const bubbleReading = new Set<string>();
  const focused = (slot: number, t: TabState) => [...clients].some((c) => c.focus === `${slot}:${t.targetId}`);
  // 화면 받는 간격: 그 슬롯을 보고 있는 관제 화면들이 고른 간격 중 가장 짧은 것 (아무도 안 고르면 1초)
  const fastMs = (slot: number) => { const v = [...clients].filter((c) => sees(c, slot)).map((c) => c.every ?? FAST_MS); return v.length ? Math.min(...v) : FAST_MS; };

  // 휴먼 입력 슬롯인지 (2초마다 슬롯 기록에서 다시 읽는다)
  const humanCache = new Map<number, { on: boolean; at: number }>();
  const humanSlot = (slot: number) => {
    const c = humanCache.get(slot);
    if (c && Date.now() - c.at < 2000) return c.on;
    const on = humanOn(readRegistry().slots[String(slot)]);
    humanCache.set(slot, { on, at: Date.now() });
    return on;
  };

  async function watchTab(slot: number, t: TabState, wsUrl: string) {
    try {
      await waitTabSettled(slot, t.targetId);   // 비발디: 자리 잡기 전에 붙으면 탭이 멈춘다
      t.conn = await CdpConnection.connect(wsUrl, 5000);
    } catch {
      t.watching = false;
      t.running = false;
      return;
    }
    const conn = t.conn;
    conn.on('Page.screencastFrame', (p: { data: string; sessionId: number }) => {
      // 받았다는 답을 늦추면 Chrome이 그만큼 다음 그림을 늦게 만든다
      setTimeout(() => void conn.send('Page.screencastFrameAck', { sessionId: p.sessionId }, 3000).catch(() => undefined), fastMs(slot));
      t.castAt = Date.now();
      if (t.watching) deliver(slot, t, p.data);
    });
    // 알림창: Page를 켜 둔 연결에만 알려 준다. 이미 떠 있을 때 붙으면 Page.enable이 알림창이 닫힐 때까지 답하지 않는다
    // → 잠깐 기다려 답이 없으면 "응답 없음"으로 표시하고, 나중에 답이 오면 푼다.
    const changed = () => { lastState = ''; soonScan(); };
    conn.on('Page.javascriptDialogOpening', (p: { type: string; message: string; defaultPrompt?: string }) => { t.dialog = { type: p.type, message: p.message, ...(p.defaultPrompt ? { defaultPrompt: p.defaultPrompt } : {}) }; t.unresponsive = false; changed(); });
    conn.on('Page.javascriptDialogClosed', () => { t.dialog = undefined; t.dirty = true; changed(); t.wake?.(); });
    const enabled = conn.send('Page.enable', {}, 600_000).then(() => { if (t.unresponsive) { t.unresponsive = false; t.dirty = true; changed(); } }, () => undefined);
    if (!(await Promise.race([enabled.then(() => true), sleep(1500).then(() => false)]))) { t.unresponsive = true; changed(); }
    // 녹화 중인(앞에 있던) 탭이 가려지거나 다시 보이면 Chrome이 바로 알려 준다 → 같은 슬롯의 다른 탭들도 곧바로 다시 본다
    conn.on('Page.screencastVisibilityChanged', () => wakeSlot(slot));
    const castOff = async () => { if (t.casting) { t.casting = undefined; await conn.send('Page.stopScreencast', {}, 3000).catch(() => undefined); } };
    // 탭이 보이는지는 격리된 세계에서 읽는다. 페이지 본래 세계에서 읽으면 사이트가 그 속성에 걸어 둔 함정(getter)에
    // 바깥에서 읽은 흔적이 남는다 (실측). 격리된 세계는 이동하면 없어지므로 못 읽으면 다시 만든다.
    let iso: number | undefined;
    const visibility = async (): Promise<string | undefined> => {
      for (let i = 0; i < 2; i++) {
        if (!iso) {
          const tree = await conn.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, 3000).catch(() => undefined);
          if (!tree) return undefined;
          iso = (await conn.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'cdpm-watch' }, 3000).catch(() => undefined))?.executionContextId;
          if (!iso) return undefined;
        }
        const r = await conn.send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression: 'document.visibilityState', contextId: iso, returnByValue: true }, 3000).catch(() => undefined);
        if (typeof r?.result?.value === 'string') return r.result.value;
        iso = undefined;
      }
      return undefined;
    };
    const shoot = async (big: boolean) => {
      t.shotAt = Date.now();
      // 화질: 작은 칸 90, 크게 볼 때 95 (예전 40/60은 줄인 화면의 글자가 뭉개졌다. 이 PC 안에서만 오가므로 크기는 부담이 적다)
      const shot = await conn.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: big ? 95 : 90 }, 5000).catch(() => undefined);
      if (shot?.data) { t.failAt = undefined; deliver(slot, t, shot.data); } else t.failAt = Date.now();
    };
    while (t.watching && !conn.closed) {
      const began = Date.now();
      // 알림창이 떠 있거나 탭이 답하지 않으면 찍기·보임 확인이 다 멈춰 기다리므로 건너뛴다 (닫히면 깨운다)
      if (t.dialog || t.unresponsive) {
        await new Promise<void>((r) => { const tm = setTimeout(r, SLOW_MS); t.wake = () => { clearTimeout(tm); r(); }; });
        t.wake = undefined;
        continue;
      }
      const big = focused(slot, t);
      const vis = await visibility();
      const hidden = vis === 'hidden';
      if (hidden !== t.hidden) { const was = t.hidden; t.hidden = hidden; lastState = ''; if (was !== undefined) wakeSlot(slot); }
      // 휴먼 슬롯은 보이는 게 확실할 때만 찍는다 (보임 상태를 못 읽었을 때 숨은 탭을 찍지 않게)
      if ((hidden || vis !== 'visible') && humanSlot(slot)) {
        // 휴먼 입력 슬롯: 숨은 탭은 찍지 않는다 (크게 열어 봐도). 찍으면 멈춰 있어야 할 화면이 그려져 사이트가 알 수 있다.
        // 칸에는 마지막으로 찍은 화면이 그대로 남고, 그 탭이 앞으로 나오면 다시 찍는다
        await castOff();
      } else if (hidden) {
        await castOff();
        // 뒤에 숨은 탭을 찍으면 그때마다 화면을 새로 그려서, 원래 멈춰 있어야 할 requestAnimationFrame이 돈다 (사이트가 셀 수 있다, 실측).
        // 그래서 계속 찍지 않고, 처음 볼 때·주소나 제목이 바뀌었을 때·에이전트가 조작했을 때(그리고 그 뒤 몇 번 더)만 찍는다.
        // 사용자가 크게 보고 있는 탭만 계속 찍는다 (그 탭은 사람이 직접 지켜보겠다고 고른 것).
        // 뒤에서 연 탭은 Chrome이 늦게 그리므로(다른 슬롯에서 옮겨 온 탭, 에이전트가 뒤에서 연 탭) 바뀐 뒤 3초·10초·30초에 한 장씩 더 찍는다.
        // 제목만 바뀐 것은 30초에 한 번까지만 찍는다 (시계·알림 수처럼 제목이 계속 바뀌는 사이트)
        if (t.titleDirty && Date.now() - (t.titleShotAt ?? 0) > 30_000) { t.titleDirty = false; t.titleShotAt = Date.now(); t.dirty = true; }
        // 처음 찍기가 실패했으면(창이 최소화되어 있는 등) 10초 쉬었다 다시 한다
        const firstDue = !t.last && Date.now() - (t.failAt ?? 0) > 10_000;
        // 관제 화면에서 '숨은 탭도 간격마다'를 켰으면 간격마다 찍는다 (휴먼 슬롯은 위에서 이미 빠졌다)
        const every = [...clients].some((c) => !c.idle && c.bgAll && sees(c, slot)) && Date.now() - (t.shotAt ?? 0) >= fastMs(slot);
        if (big || firstDue || t.dirty || every) {
          if (t.dirty || !t.last) t.settleAt = [3000, 10_000, 30_000].map((ms) => Date.now() + ms);
          t.dirty = false;
          await shoot(big);
        } else if (t.settleAt?.length && Date.now() >= t.settleAt[0]) {
          t.settleAt.shift();
          await shoot(false);
        }
      } else {
        const seen = [...clients].filter((c) => !c.idle && wants(c, slot));
        const width = big ? fitWidth(Math.max(BIG_W, ...seen.map((c) => c.bw ?? 0))) : fitWidth(Math.max(SMALL_W, ...seen.map((c) => c.w ?? 0)));
        if (t.casting !== width) {
          await castOff();
          t.casting = width;
          await conn.send('Page.startScreencast', { format: 'jpeg', quality: big ? 95 : 90, maxWidth: width, maxHeight: width, everyNthFrame: 1 }, 3000).catch(() => undefined);
          // 크기가 바뀐 직후(처음 볼 때·크게 볼 때·칸 수를 바꿀 때) 바로 한 장 찍는다. 녹화 스트림은 화면이 바뀔 때만 그림을 줘서,
          // 가만히 있는 페이지는 몇 초 동안 예전 작은 그림이 늘어나 흐리게 보였다
          await shoot(big);
        }
        // 녹화 스트림은 화면이 바뀔 때만 그림을 준다. 가만히 있는 페이지, 다른 창에 가려진 창, 창 없이 켠 슬롯은
        // 한 장도 안 올 수 있어서(칸이 검게 남는다), 스트림이 조용하면 가끔 직접 한 장 찍는다. 같은 그림이면 보내지 않는다.
        const now = Date.now();
        // 같은 그림이 계속 나오면(가만히 있는 페이지) 6초에 한 번으로 늦춘다
        // 가만히 있는 탭도, 크게 본 칸도 모두 고른 간격 그대로
        const slow = fastMs(slot);
        if (now - (t.castAt ?? 0) > slow && now - (t.shotAt ?? 0) > (t.last ? slow : 0)) {
          t.shotAt = now;
          const shot = await conn.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: big ? 95 : 90 }, 5000).catch(() => undefined);
          if (shot?.data && Date.now() - (t.castAt ?? 0) > slow) deliver(slot, t, shot.data);
        }
      }
      // 숨은 탭은 느리게 보되, 슬롯에 보이는 탭이 하나도 없으면(창이 최소화·가려짐) 다시 나타나는 순간을 빨리 알도록 1초마다
      const slotVisible = [...tabs].some(([key, x]) => key.startsWith(`${slot}:`) && x.hidden === false);
      const gap = fastMs(slot);
      await new Promise<void>((r) => { const tm = setTimeout(r, Math.max(50, gap - (Date.now() - began))); t.wake = () => { clearTimeout(tm); r(); }; });
      t.wake = undefined;
    }
    await castOff();
    conn.close();
    if (t.conn === conn) t.conn = undefined;
    // 연결이 끊겨 끝났으면 다음 훑기에서 다시 붙도록 표시를 푼다
    t.watching = false;
    t.running = false;
  }

  // ── 슬롯·탭 목록, 활동, 메시지 ──
  // 훑기가 겹치지 않게: 도는 중에 또 부르면 끝난 뒤 한 번 더 돈다
  let scanning = false, again = false;
  async function scan(): Promise<void> {
    if (scanning) { again = true; return; }
    scanning = true;
    try { await scanOnce(); } finally { scanning = false; if (again) { again = false; void scan(); } }
  }
  async function scanOnce() {
    const reg = readRegistry();
    const asked = new Set<number>();
    let all = false;
    for (const c of clients) { if ((c.pc ?? 'local') !== 'local') continue; if (c.slots === 'all') all = true; else for (const s of c.slots) asked.add(s); }
    const nums = new Set<number>([...asked, ...(all ? Object.keys(reg.slots).map(Number).filter(isValidSlot) : [])].filter((n) => isValidSlot(n)));
    const out: SlotInfo[] = [];
    const live = new Set<string>();
    await Promise.all([...nums].sort((a, b) => a - b).map(async (no) => {
      const rec = reg.slots[String(no)];
      let pages: PageTarget[] | undefined, prints: PageTarget[] = [];
      try {
        ({ pages, prints } = await listPagesAndPrints(no, 2500));
      } catch {
        pages = undefined;
      }
      const info: SlotInfo = { no, color: colorOf(no), running: !!pages, ...(rec?.launchedAt ? { run: rec.launchedAt } : {}), headless: rec?.headless, incognito: rec?.incognito, paused: rec?.paused, proxy: !!rec?.proxy, ...(rec?.browser ? { browser: rec.browser } : {}), ...(humanOn(rec) ? { human: true } : {}), ...(rec?.foreign?.length ? { foreign: rec.foreign.map((f) => ({ name: f.name, at: f.at })) } : {}), tabs: [] };
      // 인쇄 창은 탭이 아니라 따로 잡히는 대상이다 (어느 탭 것인지 Chrome이 알려 주지 않는다). 따로 한 칸으로 보여 준다
      const printIds = new Set(prints.map((x) => x.id));
      for (const p of [...(pages ?? []), ...(pages ? prints : [])]) {
        if (new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}(/|$)`).test(p.url)) continue; // 관제 화면 자신 (어느 슬롯에 띄워도 자기 자신은 관제에서 뺀다)
        const key = `${no}:${p.id}`;
        live.add(key);
        const tr = rec?.tabs[p.id];
        let t = tabs.get(key);
        if (!t) tabs.set(key, (t = { targetId: p.id, watching: false, lastHash: '', same: 0 }));
        if (t.seenUrl !== undefined && t.seenUrl !== p.url) t.dirty = true;
        else if (t.seenTitle !== undefined && t.seenTitle !== p.title) t.titleDirty = true;
        t.seenUrl = p.url; t.seenTitle = p.title;
        if (anyWants(no)) {
          t.watching = true;
          // 루프가 이미 돌고 있으면(잠깐 안 보다가 다시 본 경우) 새로 만들지 않는다
          if (!t.running) { t.running = true; void watchTab(no, t, p.webSocketDebuggerUrl ?? `ws://127.0.0.1:${portOf(no)}/devtools/page/${p.id}`).catch(() => undefined).finally(() => { t.running = false; }); }
        } else if (t.watching) { t.watching = false; t.wake?.(); }
        if (!firstSeen.has(key)) firstSeen.set(key, ++seenCounter);
        info.tabs.push({ targetId: p.id, id: tr?.id ?? '', seq: tr?.seq ?? 1e9 + firstSeen.get(key)!, title: p.title, url: p.url, hidden: t.hidden, openedBy: tr?.openedBy, last: tr?.last && { agent: tr.last.agent, action: tr.last.action, at: tr.last.at }, summary: tr?.summary?.text, ...(printIds.has(p.id) ? { print: true } : {}), ...(t.dialog ? { dialog: t.dialog } : {}), ...(t.unresponsive ? { unresponsive: true } : {}), ...(rec?.userWait?.targetId === p.id && secondsSince(rec.userWait.at) < 900 ? { userWait: rec.userWait.at } : {}) });
        // 활동 기록: 조작 시각이 바뀐 탭
        if (tr?.last && seenAction.get(key) !== tr.last.at) {
          // 에이전트가 이 탭을 조작했다 → 숨은 탭이어도 바뀐 화면을 찍는다 (주소·제목이 그대로인 조작: 입력·클릭·스크롤 등)
          if (seenAction.has(key) || known.has(key)) t.dirty = true;
          if (seenAction.has(key) || Date.now() - Date.parse(tr.last.at) < 5000) note({ at: tr.last.at, slot: no, tab: tr.id, who: tr.last.agent, what: tr.last.action, title: p.title });
          seenAction.set(key, tr.last.at);
        }
        if (known.size && !known.has(key)) note({ at: new Date().toISOString(), slot: no, tab: tr?.id, who: tr?.openedBy ?? '', what: 'new tab', title: p.title || p.url });
      }
      // Chrome 권한 요청 말풍선 ("이 기기의 다른 앱 및 서비스에 액세스" 등, Windows 창 모드만).
      // 같은 사이트 탭이 여럿이면(팝업 등) 어느 탭 것인지 맞출 수 없어서(실측) 탭에 붙이지 않고 슬롯에 따로 한 칸으로 보여 준다
      if (pages && !rec?.headless && anyWants(no)) for (const b of permissionBubbles(no, hostsOf(info.tabs.map((x) => x.url)))) {
        const d = bubbleInfo.get(b.key);
        (info.bubbles ??= []).push({ key: b.key, title: b.title, ...(d ? { texts: d.texts, buttons: d.buttons } : {}) });
        // 말풍선 안의 글은 한 번만 읽는다 (PowerShell, 약 0.6초). 다 읽으면 다시 보낸다
        if (!d && !bubbleReading.has(b.key)) { bubbleReading.add(b.key); void bubbleDetail(b).then((x) => { bubbleReading.delete(b.key); if (x) { if (bubbleInfo.size > 50) bubbleInfo.clear(); bubbleInfo.set(b.key, x); lastState = ''; soonScan(); } }); }
      }
      let frontFromStrip = false;
      // Chrome이 주는 순서는 "최근에 앞에 있던 순"이라 볼 때마다 바뀐다 → 탭 번호(처음 본 순서)로 고정한다
      info.tabs.sort((a, b) => a.seq - b.seq);
      // 창 모드: 크롬 탭 줄의 실제 순서로 다시 놓는다 (macOS는 접근성, Windows는 UI 자동화로 읽음. 제목으로 맞추고,
      // Chrome이 붙이는 " - 메모리 사용량 - …" 같은 덧말은 앞부분으로 비교)
      // 그 슬롯을 지금 보는 사람이 있을 때만 읽는다 (관제를 끈 슬롯·접은 슬롯은 건드리지 않는다)
      if ((process.platform === 'darwin' || process.platform === 'win32') && pages && !rec?.headless && rec?.pid && anyWants(no)) {
        const st = strips.get(no);
        if ((!st || Date.now() - st.at > 3000) && !st?.reading) {
          strips.set(no, { at: st?.at ?? 0, tabs: st?.tabs ?? [], reading: true });
          const sig = (x: StripTab[]) => x.map((y) => `${y.s ? '*' : ''}${y.t}`).join('\n');
          void (process.platform === 'darwin' ? macTabStrip(rec.pid) : winTabStrip(rec.pid)).then((w) => {
            const tabsNow = w.flat();
            const old = strips.get(no)?.tabs ?? [];
            strips.set(no, { at: Date.now(), tabs: tabsNow });
            if (sig(old) !== sig(tabsNow)) { lastState = ''; soonScan(); }
          }, () => strips.set(no, { at: Date.now(), tabs: [] }));
        }
        const strip = strips.get(no)?.tabs ?? [];
        if (strip.length) {
          const rank = new Map<string, number>();
          let selectedHits = 0;
          strip.forEach((e, i) => {
            const hit = info.tabs.find((x) => !rank.has(x.targetId) && !x.print && (e.t === (x.title || x.url) || e.t.startsWith(`${x.title || x.url} - `)));
            if (!hit) return;
            rank.set(hit.targetId, i);
            // 별표: 창마다 그 창 탭 줄에서 선택된 탭 (가려지거나 최소화돼도 그대로. 탭을 떼어 창이 여럿이면 창마다 하나)
            if (e.s) { hit.front = true; selectedHits++; }
          });
          info.tabs.sort((a, b) => (rank.get(a.targetId) ?? 1e6) - (rank.get(b.targetId) ?? 1e6) || a.seq - b.seq);
          if (selectedHits) frontFromStrip = true;
        }
      }
      // 탭 줄을 못 읽는 경우(창 없는 슬롯, 접근성 권한 없음): 화면에 보이는 탭에 별표, 하나도 안 보이면 마지막으로 앞에 있던 탭
      // 창 없는(headless) 슬롯: 탭이 모두 '보이는 상태'로 나와 별이 다 켜진다 → 가장 최근에 앞으로 나온 탭 하나만
      // (Chrome이 주는 탭 목록은 최근에 앞에 있던 순이다)
      if (!frontFromStrip && rec?.headless && pages?.length) {
        const top = info.tabs.find((x) => x.targetId === pages![0].id);
        if (top) { top.front = true; frontFromStrip = true; }
      }
      if (!frontFromStrip) {
        const visible = info.tabs.filter((x) => x.hidden === false && !x.print);
        if (visible.length) { for (const x of visible) x.front = true; lastFront.set(no, visible[0].targetId); }
        else { const keep = info.tabs.find((x) => x.targetId === lastFront.get(no)); if (keep) keep.front = true; }
      }
      out.push(info);
    }));
    // macOS: 권한 요청 말풍선은 접근성으로 읽는다 (창 모드 슬롯 전부를 한 번에). Windows는 위에서 슬롯마다 창 제목으로 찾는다
    if (process.platform === 'darwin') {
      const bySlot = new Map<number, SlotInfo>();
      for (const info of out) { const pid = reg.slots[String(info.no)]?.pid; if (pid && info.running && !info.headless && anyWants(info.no)) bySlot.set(pid, info); }
      if (bySlot.size) {
        const found = await macPermissionBubbles([...bySlot.keys()], (pid) => hostsOf(bySlot.get(pid)!.tabs.map((x) => x.url))).catch(() => []);
        for (const b of found) (bySlot.get(b.pid)!.bubbles ??= []).push({ key: b.key, title: b.title, texts: b.texts, buttons: b.buttons });
      }
    }
    for (const [key, t] of tabs) {
      if (live.has(key)) continue;
      firstSeen.delete(key);
      t.watching = false;
      t.wake?.();
      tabs.delete(key);
      seenAction.delete(key);
      if (known.has(key)) note({ at: new Date().toISOString(), slot: Number(key.split(':')[0]), who: '', what: 'tab closed' });
    }
    known = live;
    slots = out.sort((a, b) => a.no - b.no);
    if (remote) {
      void remote.sync(new Set([...clients].map((c) => c.pc ?? 'local').filter((x) => x !== 'local')));
      const rs = remote.slots() as unknown as SlotInfo[];
      slots = [...slots, ...rs];
      const liveRemote = new Set(rs.flatMap((x) => x.tabs.map((t) => `${x.no}:${t.targetId}`)));
      for (const k of remoteLast.keys()) if (!liveRemote.has(k)) remoteLast.delete(k);
      // 다른 PC를 보는 관제 화면에 그 PC와의 연결 상태를 알린다 (안 되면 화면 가운데에 안내)
      for (const c of clients) {
        const pc = c.pc ?? 'local';
        const st = pc === 'local' ? 'ok' : remote.stateOf(pc);
        if (st !== c.pcState) { c.pcState = st; c.res.write(`event: pcstate\ndata: ${JSON.stringify({ pc, state: st })}\n\n`); }
      }
    }
    const json = JSON.stringify(slots);
    if (!opts.embedded) void pushPcs();
    if (json !== lastState) { lastState = json; for (const c of clients) c.res.write(`event: state\ndata: ${JSON.stringify(slotsFor(c))}\n\n`); }
  }



  // ── 관제 화면에서 누른 것: Chrome에 바로 시킨다 ──
  async function browserOf(slot: number): Promise<CdpConnection> {
    const p = await probe(slot, 3000);
    if (p.state !== 'chrome') throw new Error(`Slot ${slot} is off.`);
    return CdpConnection.connect(p.version.webSocketDebuggerUrl, 5000);
  }
  const tabLabel = (slot: number, targetId: string) => {
    const t = slots.find((s) => s.no === slot)?.tabs.find((x) => x.targetId === targetId);
    return { id: t?.id ? `[${t.id}]` : '', title: t?.title || t?.url || '' };
  };

  async function tabAction(body: { slot: number; targetId: string; action: string }): Promise<string> {
    const { slot, targetId, action } = body;
    const { id, title } = tabLabel(slot, targetId);
    if (action === 'close' || action === 'front') {
      const b = await browserOf(slot);
      try {
        if (action === 'front') { await b.send('Target.activateTarget', { targetId }, 5000); return 'Brought the tab to the front of its window.'; }
        // 마지막 탭을 닫으면 그 슬롯 Chrome이 꺼질 수 있다 → 빈 탭을 하나 남긴다
        if ((await listPages(slot, 3000)).length <= 1) await b.send('Target.createTarget', { url: 'about:blank', background: true }, 5000);
        await b.send('Target.closeTarget', { targetId }, 5000);
      } finally {
        b.close();
      }
      await sendMessage(slot, WATCH_AGENT, `The user closed tab ${id} "${title}" with the observer. If your task needs that page, tell the user.`, null).catch(() => undefined);
      note({ at: new Date().toISOString(), slot, tab: id.replace(/[[\]]/g, ''), who: 'you', what: 'closed tab', title });
      return 'Tab closed.';
    }
    const page = await CdpConnection.connect(`ws://127.0.0.1:${portOf(slot)}/devtools/page/${targetId}`, 5000);
    try {
      if (action === 'reload') { await page.send('Page.reload', {}, 5000); note({ at: new Date().toISOString(), slot, tab: id.replace(/[[\]]/g, ''), who: 'you', what: 'reload', title }); return 'Reloaded.'; }
    } finally {
      page.close();
    }
    throw new Error('Unknown action.');
  }

  async function slotAction(body: { slot: number; action: string; url?: string }): Promise<string> {
    const { slot, action } = body;
    if (action === 'pause') { await pauseSlots([slot], WATCH_AGENT); lastState = ''; return `Slot ${slot} paused. Agents won't act until you resume it.`; }
    if (action === 'resume') { await resumeSlots([slot], WATCH_AGENT); lastState = ''; return `Slot ${slot} resumed.`; }
    if (action === 'close') {
      // 슬롯 브라우저 전체를 끈다: 정상 종료를 부탁하고, 포트가 닫히고 프로세스가 끝날 때까지 기다린다.
      // 그래도 본체 프로세스가 남아 있으면(먹통 등) 그 프로세스만 강제로 끝내 메모리를 남기지 않는다. 로그인은 프로필에 남는다.
      await sendMessage(slot, WATCH_AGENT, `The user closed slot ${slot} (its whole browser) with the observer. Its tabs are gone; don't use this slot unless the user launches it again.`, null).catch(() => undefined);
      let forced = false;
      await withSlotLock(slot, async () => {
        const b = await browserOf(slot).catch(() => undefined);
        // 끝까지 안 꺼지면 강제로 끝낼 프로세스는 기록부의 번호가 아니라 그 브라우저에게 직접 물은 번호로 한다
        // (재부팅 뒤 Windows가 옛 번호를 다른 프로그램에 다시 줬을 수 있다)
        const pid = b ? (await b.send<{ processInfo: { type: string; id: number }[] }>('SystemInfo.getProcessInfo', {}, 3000).catch(() => undefined))?.processInfo.find((x) => x.type === 'browser')?.id : undefined;
        if (b) { await b.send('Browser.close', {}, 5000).catch(() => undefined); b.close(); }
        for (let i = 0; i < 25 && (await probe(slot, 500)).state === 'chrome'; i++) await sleep(200);
        for (let i = 0; pid && i < 50 && pidAlive(pid); i++) await sleep(100);
        if (pid && pidAlive(pid)) { try { process.kill(pid); forced = true; } catch { /* 이미 끝남 */ } }
        await forgetSlot(slot);
      });
      lastState = '';
      void scan();
      return `Closed slot ${slot}.${forced ? ' It did not exit by itself, so its process was ended.' : ''}`;
    }
    if (action === 'newtab') {
      const url = (body.url ?? '').trim() || 'about:blank';
      if (!/^(https?:|file:|about:blank$)/i.test(url)) throw new Error('Only http(s) addresses can be opened.');
      const b = await browserOf(slot);
      try { await b.send('Target.createTarget', { url, background: true }, 8000); } finally { b.close(); }
      await sendMessage(slot, WATCH_AGENT, `The user opened a new tab in this slot with the observer: ${url}`, null).catch(() => undefined);
      return `Opened a new tab in slot ${slot}.`;
    }
    throw new Error('Unknown action.');
  }

  /** 기기 이름(전체·앞부분·Tailscale 이름, 대소문자 무관)을 관제 화면이 쓰는 기기 키로. 'local'·'this'는 이 PC */
  async function resolveDevice(want: string): Promise<string> {
    const w = want.trim().toLowerCase();
    if (['local', 'this', 'this pc', 'here'].includes(w)) return 'local';
    const { pcOverview } = await import('../remote/peers.js');
    const o = await pcOverview();
    const local = (o.self?.hostName ?? (await thisPcName())).toLowerCase();
    if (w === local || w === (o.self?.name ?? '') || (w.length >= 2 && local.startsWith(w))) return 'local';
    const hit = o.pcs.find((p) => p.name === w || p.hostName.toLowerCase() === w) ?? o.pcs.find((p) => w.length >= 2 && (p.hostName.toLowerCase().startsWith(w) || p.name.startsWith(w)));
    const list = ['this PC', ...o.pcs.filter((p) => p.serve && !p.old).map((p) => p.hostName)].join(', ');
    if (!hit) throw new Error(`No device named "${want}". Available: ${list}.`);
    if (!hit.online) throw new Error(`${hit.hostName} is offline.`);
    if (!hit.serve) throw new Error(`cdpm serve is not running on ${hit.hostName}. Run it there first.`);
    if (hit.old) throw new Error(`The CDPM on ${hit.hostName} is too old to show its slots. Update it there.`);
    return hit.name;
  }

  async function control(body: { device?: unknown; cols?: unknown; every?: unknown; bg?: unknown; slots?: unknown }) {
    const out: { pc?: string; cols?: number; every?: number; bg?: string; slots?: number[] } = {};
    if (typeof body.device === 'string' && body.device.trim()) out.pc = await resolveDevice(body.device);
    if (body.cols !== undefined) { const n = Number(body.cols); if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error('cols must be 1-10.'); out.cols = n; }
    if (body.every !== undefined) { const n = Number(body.every); if (!EVERY_CHOICES.includes(n)) throw new Error('interval must be one of 0.25, 0.5, 1, 2, 5, 10, 30 seconds.'); out.every = n; }
    if (typeof body.bg === 'string') { if (!BG_KINDS.includes(body.bg)) throw new Error(`bg must be one of ${BG_KINDS.join(', ')}.`); out.bg = body.bg; }
    if (Array.isArray(body.slots)) out.slots = body.slots.map(Number).filter(isValidSlot);
    const n = clients.size;
    if (n) for (const c of clients) c.res.write(`event: control\ndata: ${JSON.stringify(out)}\n\n`);
    return { ok: true, clients: n, ...out };
  }

  const readBody = (req: http.IncomingMessage) => new Promise<any>((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > 100_000) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const json = (code: number, data: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    // 다른 이름으로 이 서버를 부르는 것(다른 웹 페이지가 주소를 돌려 부르는 수법)을 막는다
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return json(403, { error: 'bad host' });
    if (url.pathname === '/ping') return json(200, { cdpmWatch: VERSION, pid: process.pid });
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
      return res.end(watchPage(token));
    }
    // Claude가 보내는 바꾸기 요청 (cdpm observe --device … --cols …): 열린 관제 화면들에 그대로 전한다
    if (url.pathname === '/api/control' && req.method === 'POST' && !opts.embedded) {
      if (req.headers['x-cdpm-ctl'] !== ctl) return json(403, { error: 'bad token' });
      try { return json(200, await control(await readBody(req))); } catch (e) { return json(200, { ok: false, message: (e as Error).message }); }
    }
    const given = url.searchParams.get('token') ?? req.headers['x-cdpm-watch'];
    if (given !== token) return json(403, { error: 'bad token' });
    if (url.pathname === '/events') {
      const list = (url.searchParams.get('slots') ?? '').split(',').map(Number).filter(isValidSlot);
      const c: Client = { res, slots: list.length ? new Set(list) : 'all' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      clients.add(c);
      (res as any).cdpmClient = c;
      res.write(`event: hello\ndata: ${JSON.stringify({ version: VERSION, id: (c as any).id = randomBytes(6).toString('hex') })}\n\n`);
      res.write(`event: state\ndata: ${JSON.stringify(slotsFor(c))}\n\n`);
      // 새로 연 관제 화면(새로고침 포함)은 Tailscale 상태·기기 이름을 바로 다시 읽는다 (기기 이름을 바꿨으면 바로 보이게)
      if (pcsFor()) res.write(`event: pcs\ndata: ${pcsFor()}\n\n`);
      void import('../remote/tailscale.js').then((m) => m.forgetStatus()).then(() => pushPcs(true));
      for (const [key, t] of tabs) { const slot = Number(key.split(':')[0]); if (t.last && wants(c, slot)) res.write(`event: frame\ndata: ${JSON.stringify({ slot, id: t.targetId, data: t.last })}\n\n`); }
      for (const [key, data] of remoteLast) { const slot = Number(key.split(':')[0]); if (wants(c, slot)) res.write(`event: frame\ndata: ${JSON.stringify({ slot, id: key.slice(key.indexOf(':') + 1), data })}\n\n`); }
      for (const a of activity.slice(-60)) if (wants(c, a.slot)) res.write(`event: activity\ndata: ${JSON.stringify(a)}\n\n`);
      void scan();
      req.on('close', () => { clients.delete(c); idleSince = Date.now(); remote?.view(wish()); if (!clients.size) void remote?.sync(new Set()); void scan(); });
      return;
    }
    if (req.method !== 'POST') return json(404, { error: 'not found' });
    try {
      const body = await readBody(req);
      // 슬롯 번호는 1~99만 받는다 (표를 가진 쪽이라도 아무 포트에나 붙게 하지 않게)
      for (const k of ['slot', 'from', 'to'] as const) if (k in body && !validNo(Number((body as Record<string, unknown>)[k]))) return json(400, { ok: false, message: `Bad slot number (${k}).` });
      // 다른 PC 슬롯에 누른 것은 그 PC로 넘긴다
      if (remote && ['/api/move', '/api/tab', '/api/slot'].includes(url.pathname) && (['slot', 'from', 'to'] as const).some((k) => k in body && isRemoteNo(Number((body as Record<string, unknown>)[k])))) {
        const r = await remote.api(url.pathname, body as Record<string, unknown>);
        void scan();
        return json(200, r);
      }
      if (url.pathname === '/api/move') {
        const r = await moveTab(body as MoveRequest);
        if (r.status === 'moved') note({ at: new Date().toISOString(), slot: (body as MoveRequest).to, who: 'you', what: `moved from slot ${(body as MoveRequest).from}` });
        void scan();
        return json(200, r);
      }
      if (url.pathname === '/api/tab') { const message = await tabAction(body); void scan(); return json(200, { ok: true, message }); }
      if (url.pathname === '/api/slot') { const message = await slotAction(body); void scan(); return json(200, { ok: true, message }); }
      if (url.pathname === '/api/tailscale' && !opts.embedded) {
        // 사이드바의 Tailscale 로그인 버튼: 로그인 주소를 받아 관제 화면이 새 탭으로 연다
        if (process.env.CDPM_PREVIEW_TAILSCALE) return json(200, { ok: true, preview: true, ...(body.action === 'login' ? { url: 'https://login.tailscale.com/' } : { message: 'Preview: this would open the Tailscale app' }) });
        const ts = await import('../remote/tailscale.js');
        // 상태가 바뀌는 대로 사이드바를 다시 그리게 몇 번 다시 본다 (로그인을 마치는 데 시간이 걸린다)
        for (const ms of [3000, 8000, 20_000, 45_000]) setTimeout(() => { ts.forgetStatus(); void pushPcs(true); }, ms);
        if (body.action === 'open') {
          const err = await ts.openTailscaleApp();
          return json(200, err ? { ok: false, message: err } : { ok: true, message: 'Opened Tailscale. Turn it on there.' });
        }
        const r = await ts.startLogin();
        return json(200, r.error ? { ok: false, message: r.error } : { ok: true, url: r.url, done: r.done });
      }
      if (url.pathname === '/api/view') {
        // 보는 슬롯과 크게 보는 탭을 바꾼다 (그 탭만 빠르고 크게 받는다)
        const c = [...clients].find((x) => (x as any).id === body.id);
        if (c) {
          if (Array.isArray(body.slots)) c.slots = body.slots.length ? new Set(body.slots.map(Number).filter(validNo)) : 'all';
          c.focus = typeof body.focus === 'string' ? body.focus : undefined;
          c.idle = !!body.idle;
          if (!opts.embedded) { const pc = typeof body.pc === 'string' && /^[a-z0-9-]{1,63}$/.test(body.pc) ? body.pc : 'local'; if (pc !== (c.pc ?? 'local')) { c.pc = pc; c.pcState = undefined; void pushPcs(true); } }
          c.w = Number(body.w) > 0 ? Math.min(4000, Number(body.w)) : undefined;
          c.bw = Number(body.bw) > 0 ? Math.min(4000, Number(body.bw)) : undefined;
          c.every = EVERY_CHOICES.includes(Number(body.every)) ? Number(body.every) : undefined;
          c.bgAll = body.bgAll === true;
          c.skip = new Set(Array.isArray(body.skip) ? body.skip.map(Number).filter(validNo) : []);
          // 가려져 있던 동안(또는 접어 둔 슬롯)은 화면을 보내지 않았으므로, 다시 보게 된 슬롯의 마지막 화면을 보내 준다
          for (const [key, t] of tabs) { const slot = Number(key.split(':')[0]); if (t.last && sees(c, slot)) c.res.write(`event: frame\ndata: ${JSON.stringify({ slot, id: t.targetId, data: t.last })}\n\n`); }
          for (const [key, data] of remoteLast) { const slot = Number(key.split(':')[0]); if (sees(c, slot)) c.res.write(`event: frame\ndata: ${JSON.stringify({ slot, id: key.slice(key.indexOf(':') + 1), data })}\n\n`); }
          remote?.view(wish());
          lastState = '';
          void scan();
        }
        return json(200, { ok: true });
      }
      return json(404, { error: 'not found' });
    } catch (e) {
      return json(200, { ok: false, message: (e as Error).message });
    }
  });

  let runningCheckedAt = 0, running = true, lastScanAt = 0;
  const slotsRunning = (): boolean => {
    if (Date.now() - runningCheckedAt < 30_000) return running;
    runningCheckedAt = Date.now();
    try { running = Object.values(readRegistry().slots).some((r) => !!r.pid && pidAlive(r.pid)); } catch { running = false; }
    return running;
  };
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(wantPort, '127.0.0.1', resolve); });
  port = (server.address() as { port: number }).port;
  // CDPM을 업데이트하면(새 버전이 깔리면) 이 관제 서버도 스스로 새 버전으로 바뀐다: 포트를 놓고, 새 버전을 띄우고, 끝난다.
  // 열린 관제 화면은 서버가 바뀌면 저절로 새로고침한다. cdpm serve 안의 관제(embedded)는 serve가 통째로 바꾼다
  const updateTimer = opts.embedded ? undefined : setInterval(() => {
    const v = installedVersion();
    if (!v || v === VERSION) return;
    clearInterval(updateTimer);
    close(false);
    setTimeout(() => {
      spawn(process.execPath, [fileURLToPath(new URL('../cli.js', import.meta.url)), 'observe', '--serve', '--port', String(port)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(() => process.exit(0), 300).unref();
    }, 500);
  }, 60_000);
  // 다른 자동화 프로그램이 슬롯에 붙는지: 보는 사람이 없어도 3초마다 (한 번에 약 0.04초) (cdpm serve가 켜져 있으면 늘). 보이면 기록·운영체제 알림 후 관제 화면에 바로 알린다
  const foreignTimer = setInterval(() => {
    if (!slotsRunning()) return;
    void sweepForeign().then((any) => { if (any && clients.size) void scan().catch(() => undefined); }, () => undefined);
  }, 3_000);
  const timer = setInterval(() => {
    // 아무도 안 보고(보는 사람이 없으면 탭에 붙지도 않는다) 켜진 슬롯도 없이 10분이 지나면 스스로 끝낸다.
    // 슬롯이 켜져 있는 동안은 끄지 않는다: 잠깐 다른 화면을 보다 돌아왔을 때 관제 주소가 안 열리면 안 되니까.
    if (clients.size || slotsRunning() || opts.embedded) idleSince = Date.now();
    else if (Date.now() - idleSince > IDLE_EXIT_MS) close();
    // 아무도 안 보면 훑지 않는다. 다들 관제 화면을 가려 둔 동안은 5초에 한 번만
    const allIdle = [...clients].every((c) => c.idle);
    if (!clients.size || (allIdle && Date.now() - lastScanAt < 5000)) return;
    lastScanAt = Date.now();
    void scan().catch(() => undefined);
  }, SCAN_MS);
  if (!opts.embedded) {
    fs.mkdirSync(cdpmHome(), { recursive: true });
    fs.writeFileSync(watchInfoFile(), JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString(), ctl }), { mode: 0o600 });
  }
  function close(exit = true) {
    clearInterval(timer); clearInterval(foreignTimer); if (updateTimer) clearInterval(updateTimer);
    stopMacBubbles();
    stopWinTabs();
    for (const t of tabs.values()) t.watching = false;
    for (const c of clients) c.res.end();
    remote?.close();
    server.close();
    if (opts.embedded) return;
    try { fs.unlinkSync(watchInfoFile()); } catch { /* 이미 없음 */ }
    if (exit) setTimeout(() => process.exit(0), 400).unref();
  }
  return { port, token, close };
}
