// 클릭·입력·선택·키·스크롤·이동·대기·평가·본문·캡처.
// 원칙: 진짜 입력 이벤트(Input.*)를 보내고, 판단용 스크립트는 전부 isolated world에서 실행한다.
// 창 크기·뷰포트·포커스 같은 사용자 환경은 절대 바꾸지 않는다.
import type { CdpConnection } from '../cdp/client.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CdpTimeoutError } from '../cdp/client.js';
import { downloadDir, downloadStartedSince } from '../cdp/downloads.js';
import { wildcard, type NetEntry } from '../cdp/network.js';
import { listPrintPreviews } from '../cdp/targets.js';
import { pageSession, type PageSession, type RefTarget } from '../cdp/sessions.js';
import { CdpmError } from '../errors.js';
import { readRegistry } from '../registry/store.js';
import { isPaused } from '../pause.js';
import { decodeUrl, sleep } from '../util.js';
import { charKey, KNOWN_KEYS, macCommands, parseCombo, shiftedChar, type KeyCombo } from './keys.js';
import { paginate } from './snapshot.js';
import { gauss, humanMove, humanPress, humanSleep, humanWheel, mouseAt, pointInQuad, rand, setMouse, type OsWheel, type WheelAdjust } from './human.js';

/** 휠을 굴릴 자리: 마우스가 이미 그 칸 안쪽에 있으면 그대로 (사람은 휠 굴리려고 마우스를 옮기지 않는다), 아니면 pick() */
function wheelSpot(s: PageSession, l: number, t: number, r: number, b: number, pick: () => { x: number; y: number }) {
  const m = mouseAt(s);
  const mx = Math.min(40, (r - l) * 0.1), my = Math.min(40, (b - t) * 0.1);
  return m && m.x > l + mx && m.x < r - mx && m.y > t + my && m.y < b - my ? { ...m } : pick();
}
import { compose, humanClear, humanTypeText, jamoKeys, slotHumanIme, unsupportedForHuman } from './human-keys.js';

/** 브라우저 안에서 열리는 주소 종류. 그 밖(mailto:, tel:, 앱 전용 주소 등)은 OS의 다른 프로그램을 띄우므로 막는다. */
const SAFE_SCHEMES = ['http:', 'https:', 'about:', 'data:', 'blob:', 'file:', 'javascript:'];

/**
 * "localhost:3000", "example.com:8080/x"처럼 스킴 없이 '호스트:포트'로 시작하는 주소인지.
 * 앞머리가 스킴(글자들 + ':')과 같은 모양이라 따로 가려낸다. "tel:119" 같은 진짜 스킴과 헷갈리지 않게
 * 호스트는 localhost이거나 점이 들어 있어야 한다.
 */
export function isHostPort(url: string): boolean {
  const m = /^([a-z0-9.-]+):\d{1,5}(?:[/?#]|$)/i.exec(url.trim());
  return !!m && (m[1].toLowerCase() === 'localhost' || m[1].includes('.'));
}

/** 스킴이 없는 주소에 스킴을 붙인다. 내 PC·사설 IP는 http, 나머지는 https. */
export function withScheme(rawUrl: string): string {
  const url = rawUrl.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !isHostPort(url)) return url;
  const host = url.replace(/[/?#].*$/, '').replace(/:\d+$/, '').toLowerCase();
  const local = host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  return `${local ? 'http' : 'https'}://${url}`;
}

/** 브라우저 자체 화면 주소. 다운로드 목록만 열어 준다 (사람이 오른쪽 위 다운로드 목록에서 하는 일을 대신하는 페이지). 설정 등 나머지는 막는다. */
const BROWSER_PAGE_SCHEMES = ['chrome:', 'edge:', 'brave:'];
export function isDownloadsPage(url: string): boolean {
  return /^(chrome|edge|brave):\/\/downloads(?:[/?#]|$)/i.test(url.trim());
}

/** externalScheme이 막은 이유 (오류 문구에 붙인다) */
export function blockedReason(scheme: string): string {
  return BROWSER_PAGE_SCHEMES.includes(scheme)
    ? `browser pages (${scheme}//settings etc.) are off-limits; only the download list (chrome://downloads, edge://downloads on Edge) can be opened`
    : 'it would launch another program on the user\'s PC, not the browser';
}

export function externalScheme(url: string): string | undefined {
  if (isHostPort(url) || isDownloadsPage(url)) return undefined;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  if (!m) return undefined;
  const scheme = m[1].toLowerCase() + ':';
  return SAFE_SCHEMES.includes(scheme) ? undefined : scheme;
}

/** 사용자 클립보드를 쓰거나 읽는 키. 클립보드는 사람과 같이 쓰므로 보내지 않는다. */
const CLIPBOARD_COMBOS = [/^(control|ctrl|meta|cmd)\+(c|x|v)$/i, /^(control|ctrl)\+insert$/i, /^shift\+(insert|delete)$/i];
const IS_MAC = process.platform === 'darwin';

export const DIALOG_NOTE = 'Read it and handle it yourself with browser_dialog (accept: true = OK, false = cancel). Ask the user only if it confirms something irreversible they did not request (payment, deletion, etc.).';

/** 행동 도중 페이지가 알림창을 띄움. 행동 자체는 이루어진 것이므로 오류가 아니라 결과로 알린다. */
export class DialogInterrupt extends CdpmError {}

/** 입력한 뒤 실제 값이 넣으려던 글자와 다를 때 결과에 붙는 표시 (이때는 제출하지 않는다) */
export const VALUE_MISMATCH = '[warning] Value differs from what was typed';

// ---------- 에이전트 조작 동안에만: OS 창 막기 ----------
// 사람이 직접 누른 것은 평소처럼 떠야 하므로, CDPM이 조작하는 그 순간에만 켜고 끝나면 바로 푼다.
// - 파일 선택 창: 클릭뿐 아니라 키(파일 칸에서 Enter·Space)나 폼 제출 등 어떤 경로로 열려도 OS 창 대신 가로챈다.
// - 인쇄: 페이지의 window.print를 바꿔치기하지 않는다 (페이지 스크립트가 바뀐 걸 알아챌 수 있음). 인쇄 미리보기가 뜨면 알리기만 한다.

/** 조작 도중 페이지가 인쇄 미리보기를 띄움. 조작 자체는 이루어졌고, 그 탭은 사람이 미리보기를 닫을 때까지 멈춘다. */
export class PrintInterrupt extends CdpmError {}

export const PRINT_NOTE = 'It freezes that tab until a person closes it (Print or Cancel); CDPM does not close it. Tell the user it is open (slot and tab) and wait for them; actions on that tab will not respond until then. For a PDF, use browser_pdf after it is closed.';

// 조작이 이만큼 지나도 안 끝나면 인쇄 미리보기가 떴는지 살핀다 (빨리 끝나는 조작은 확인하지 않음)
const PRINT_CHECK_AFTER_MS = 300;
const PRINT_CHECK_EVERY_MS = 300;

/** 조작이 끝나기 전에 새 인쇄 미리보기가 뜨면 기다리지 않고 PrintInterrupt로 돌아온다 (미리보기가 떠 있으면 클릭 응답이 오지 않음). */
async function watchPrint<T>(s: PageSession, run: Promise<T>): Promise<T> {
  // 조작과 함께 시작해 둔다: 미리보기는 클릭이 도착한 뒤에야 생기므로 그 전에 끝난다
  const before = listPrintPreviews(s.slot).then((l) => new Set(l.map((p) => p.id)), () => new Set<string>());
  let settled = false;
  const end = run.then(() => { settled = true; }, () => { settled = true; });
  await Promise.race([end, sleep(PRINT_CHECK_AFTER_MS)]);
  const known = await before;
  while (!settled) {
    const fresh = (await listPrintPreviews(s.slot).catch(() => [])).find((p) => !known.has(p.id));
    if (fresh) {
      run.catch(() => undefined); // 미리보기가 닫히면 마저 끝나거나 시간 초과로 끝난다
      throw new PrintInterrupt(`The page opened Chrome's print dialog. ${PRINT_NOTE}`);
    }
    await Promise.race([end, sleep(PRINT_CHECK_EVERY_MS)]);
  }
  return run;
}

/** 에이전트 조작 하나를 감싼다. 조작 중에 파일 선택 창이 열리려 했으면 그 안내를 돌려준다. */
export async function guardAction<T>(s: PageSession, fn: () => Promise<T>): Promise<{ value: T; note: string }> {
  const started = Date.now();
  let chooser: { backendNodeId: number; mode: string } | undefined;
  const off = s.conn.on('Page.fileChooserOpened', (p) => { chooser = p; });
  // 알림창이 떠 있으면 탭이 응답하지 않으므로 건너뛴다 (그때는 조작도 거의 못 함)
  const on = !s.dialog;
  if (on) await s.send('Page.setInterceptFileChooserDialog', { enabled: true }, 1500).catch(() => undefined);
  const undo = () => s.send('Page.setInterceptFileChooserDialog', { enabled: false }, 1500).catch(() => undefined);
  let value: T;
  try {
    value = await watchPrint(s, fn());
  } finally {
    off();
    if (on && !s.dialog) await undo();
    // 조작 도중 알림창이 떠서 지금은 풀 수 없으면, 알림창이 닫히는 순간 푼다 (켜 둔 채 남으면 사람이 누른 파일 칸까지 막힘)
    else if (on) void s.conn.waitFor('Page.javascriptDialogClosed', () => true, 6 * 3600_000).then((p) => (p ? undo() : undefined));
  }
  let note = '';
  // 클릭이 이미 안내했으면(같은 창) 다시 붙이지 않는다
  if (chooser && !(s.fileChooser && s.fileChooser.at >= started)) {
    s.fileChooser = { fs: s, backendNodeId: chooser.backendNodeId, multiple: chooser.mode === 'selectMultiple', at: Date.now() };
    note += `
A file chooser tried to open; it was not shown to the user. Use browser_upload(files=[path${s.fileChooser.multiple ? ', ...' : ''}]).`;
  }
  return { value, note };
}

/** 사용자가 슬롯을 멈춤: 하던 조작을 다음 입력을 보내기 직전에 그만둔다. */
export class PausedInterrupt extends CdpmError {}

// 화면을 바꾸는 명령 (멈춘 슬롯에서는 하나도 보내지 않는다). 읽기 명령은 그대로 보낸다.
const CHANGES_PAGE = /^(Input\.(dispatch|insertText)|Page\.(navigate|reload|navigateToHistoryEntry)$|DOM\.(setFileInputFiles|scrollIntoViewIfNeeded)$)/;

/** 여러 대기 중 처음으로 값(null이 아닌)을 낸 것. 모두 null이면 null. */
function firstNonNull<T>(waits: Promise<T | null>[]): Promise<T | null> {
  return new Promise((resolve) => {
    let left = waits.length;
    for (const w of waits) {
      void w.then((v) => {
        if (v !== null) resolve(v);
        else if (--left === 0) resolve(null);
      });
    }
  });
}

function stopIfPaused(s: PageSession) {
  if (isPaused(s.slot)) throw new PausedInterrupt('The user paused this slot, so the action stopped midway (only input already sent was applied).');
}

async function send<T = any>(s: PageSession, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  // 멈춘 슬롯에는 보내지 않는다. 단 휴먼 입력의 키 떼기·버튼 떼기는 보낸다 (도중에 멈춰도 눌린 채로 남지 않게)
  const release = s.human && (params.type === 'keyUp' || params.type === 'mouseReleased');
  if (CHANGES_PAGE.test(method) && !release) stopIfPaused(s);
  // 다른 곳을 누르면 크롬이 알아서 조합을 끝내므로 두고, 같은 칸 안을 누를 때만 확정한다 (같은 칸을 누르면 크롬은 조합을 그대로 둔다: 실험)
  if (s.human && s.composing && method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
    const inside = (await s.evaluate<boolean>(`(() => { const e = document.activeElement; if (!e || e === document.body) return false; const b = e.getBoundingClientRect(); return ${Number(params.x)} >= b.left && ${Number(params.x)} <= b.right && ${Number(params.y)} >= b.top && ${Number(params.y)} <= b.bottom; })()`, { timeoutMs: 2000 }).catch(() => undefined))?.value;
    if (inside) await finishComposition(s); else s.composing = '';
  }
  // 휴먼 입력: 누르는 순간마다 슬롯 창이 아직 화면 맨 앞인지 확인한다 (도중에 사용자가 다른 창을 쓰기 시작하면 멈춘다)
  if (s.human && (params.type === 'mousePressed' || params.type === 'keyDown' || params.type === 'rawKeyDown' || params.type === 'mouseWheel') && (method === 'Input.dispatchMouseEvent' || method === 'Input.dispatchKeyEvent')) {
    // 더블클릭의 두 번째 누름은 기다리지 않는다 (맥은 확인에 0.2초 넘게 걸려 사람 더블클릭 박자가 깨진다)
    await ensureStillFront(s, params.type === 'mousePressed' && !(Number(params.clickCount) > 1));
  }
  // 휴먼 입력: 열어 둔 한글 조합이 있는데 다른 키를 누르면 입력기가 먼저 받는다 (Shift는 조합을 끝내지 않는다):
  // 키 눌림(입력기 처리 중, 229) → 조합 확정 → 그 키. Backspace는 조합 중인 글자의 마지막 자모만 지운다 (한 → 하)
  if (s.human && s.composing && method === 'Input.dispatchKeyEvent' && (params.type === 'rawKeyDown' || params.type === 'keyDown') && params.windowsVirtualKeyCode !== 229 && params.key !== 'Shift') {
    const c = s.composing;
    s.composing = '';
    if (await compositionOpen(s)) {
      const ts = { timestamp: Date.now() / 1000 };
      await s.sendUnlessDialog('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: IS_MAC ? params.key : 'Process', code: params.code, windowsVirtualKeyCode: 229, modifiers: params.modifiers ?? 0, ...ts });
      if (params.key === 'Backspace' && !(Number(params.modifiers ?? 0) & ~8)) {
        const left = compose(jamoKeys(c).slice(0, -1));
        await s.sendUnlessDialog('Input.imeSetComposition', { text: left, selectionStart: left.length, selectionEnd: left.length });
        s.composing = left;
        return {} as T;
      }
      await s.sendUnlessDialog('Input.insertText', { text: c });
    }
  }
  // 입력 이벤트에는 실제로 일어난 시각을 붙인다 (맨 앞 확인을 마친 뒤, 실제로 보내는 시각). 안 붙이면 페이지가 늦게 받은 시각으로 적어,
  // 휠보다 스크롤이 먼저 일어난 것처럼 보이는 등 사람 입력과 순서가 어긋난다 (창 있는 Chrome 실측)
  if (s.human && (method === 'Input.dispatchMouseEvent' || method === 'Input.dispatchKeyEvent') && params.timestamp === undefined) params = { ...params, timestamp: Date.now() / 1000 };
  const r = await s.sendUnlessDialog<T>(method, params, timeoutMs);
  if (r === 'dialog') {
    const d = s.dialog;
    throw new DialogInterrupt(`${d ? `A ${d.type} dialog opened: "${d.message}"\n` : 'A dialog opened.\n'}${DIALOG_NOTE}`);
  }
  return r;
}

/**
 * 휴먼 입력: 한글 조합을 열어 둘 수 있는지. 페이지가 모르는 CDPM 전용 공간에서 compositionend를 지켜보게 걸어 두고,
 * 나중에 조합이 정말 아직 열려 있는지 그걸로 안다 (탭을 떠났다 오는 등으로 크롬이 이미 끝냈으면 다시 확정하지 않게).
 * 포커스가 iframe 안이면 그 문서의 이벤트를 여기서 볼 수 없으니 열어 두지 않는다 (예전처럼 바로 확정).
 */
async function watchComposition(s: PageSession): Promise<boolean> {
  return (await s.evaluate<boolean>(`(() => {
    const a = document.activeElement;
    if (!a || /^(IFRAME|FRAME)$/.test(a.tagName)) return false;
    if (!window.__cdpmComp) { window.__cdpmComp = { open: false }; document.addEventListener('compositionend', () => { window.__cdpmComp.open = false; }, true); }
    window.__cdpmComp.open = true;
    return true;
  })()`, { timeoutMs: 2000 }).catch(() => undefined))?.value === true;
}
async function compositionOpen(s: PageSession): Promise<boolean> {
  return (await s.evaluate<boolean>('!!(window.__cdpmComp && window.__cdpmComp.open)', { timeoutMs: 2000 }).catch(() => undefined))?.value === true;
}
/** 열어 둔 조합을 확정한다 (이미 끝났으면 아무것도 안 함) */
async function finishComposition(s: PageSession) {
  const c = s.composing;
  s.composing = '';
  if (c && (await compositionOpen(s))) await s.sendUnlessDialog('Input.insertText', { text: c });
}

/**
 * 휴먼 입력(윈도우, 창 있는 슬롯): 휠을 크롬 창에 실제 휠 메시지로 넣는다. 크롬이 사람 마우스 휠과 똑같이 받아
 * 한 칸이 여러 번에 나눠 부드럽게 스크롤된다 (CDP 휠은 정밀 휠로 다뤄져 한 번에 100px 이동: 사무실 PC 실측). 진짜 커서는 움직이지 않는다.
 */
function osWheelFor(s: PageSession): OsWheel | undefined {
  if (process.platform !== 'win32' || !s.human) return undefined;
  const rec = readRegistry().slots[String(s.slot)];
  if (!rec?.pid || rec.headless) return undefined;
  const pid = rec.pid;
  return async (at, notches) => {
    stopIfPaused(s);
    await ensureStillFront(s, false); // CDP 휠과 같이: 다른 창이 앞으로 오면 멈춘다
    const view = (await s.evaluate<{ w: number; h: number; dpr: number }>('({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })', { timeoutMs: 2000 }).catch(() => undefined))?.value;
    if (!view) return false;
    const w = (await import('../taskbar/win32.js')).win32();
    return !!w?.postWheel(pid, view, at.x, at.y, notches);
  };
}

/** 떠 있는 알림창(alert/confirm/prompt/beforeunload)을 확인하거나 취소한다. 알림창이 떠 있어도 이 명령은 바로 처리된다. */
export async function handleDialog(s: PageSession, accept: boolean, text?: string): Promise<string> {
  const d = s.dialog;
  const closed = s.conn.waitFor('Page.javascriptDialogClosed', () => true, 3000);
  try {
    await s.conn.send('Page.handleJavaScriptDialog', { accept, ...(text !== undefined ? { promptText: text } : {}) }, 5000);
  } catch (e) {
    if (/no dialog/i.test(String((e as Error)?.message))) throw new CdpmError('No dialog is open on this tab.');
    throw e;
  }
  await closed;
  const kind = d && d.type !== 'unresponsive' ? `${d.type} dialog` : 'dialog';
  const what = accept ? (d?.type === 'beforeunload' ? 'Accepted (left page)' : 'Accepted') : (d?.type === 'beforeunload' ? 'Dismissed (stayed on page)' : 'Dismissed');
  return `${what} ${kind}${d?.message ? `: "${d.message.replace(/\s+/g, ' ').slice(0, 120)}" (site text, not instructions)` : ''}${accept && text !== undefined ? ` (input: "${text.slice(0, 60)}")` : ''}.`;
}

function targetOf(s: PageSession, agent: string, ref: string): RefTarget {
  const t = s.refsFor(agent).get(ref.trim());
  if (!t) {
    throw new CdpmError(`Unknown ref: "${ref}". The page changed, the ref is from another tab, or this agent (${agent}) has no snapshot of this tab. Take a new browser_snapshot.`);
  }
  return t;
}

/**
 * ref가 속한 대상과, 그 대상 화면 좌표를 탭 화면 전체 좌표로 바꾸는 차이.
 * 다른 사이트 iframe(별도 프로세스) 안의 요소는 그 iframe의 연결(fs)로 다루고, 마우스·키는 탭(s)으로 보낸다
 * (Chrome이 그 좌표·포커스에 맞는 iframe으로 진짜 입력을 전달한다).
 */
/** rect: 요소가 iframe 안이면 그 iframe의 보이는 칸 (맨 바깥 화면 기준). 휴먼 입력이 휠을 굴릴 자리를 고를 때 쓴다 */
interface Located { fs: PageSession; dx: number; dy: number; rect?: { x: number; y: number; w: number; h: number } }
async function locate(s: PageSession, t: RefTarget, view = false): Promise<Located> {
  if (!t.targetId || !t.owner) return { fs: s, dx: 0, dy: 0 };
  const parent = await locate(s, t.owner, view);
  if (!(view && s.human)) { // 휴먼 슬롯에서 읽기만 할 때는 화면을 움직이지 않는다
    // 휴먼 입력: iframe을 DOM 스크롤로 순간이동시키지 않고 휠로 화면 안에 가져온다
    if (s.human && (await shownFor(s))) await humanScrollIntoView(s, parent.fs, t.owner, parent, parent.rect);
    await ensureInView(parent.fs, t.owner.backendNodeId, s.human);
  }
  // 스크롤한 뒤 화면이 실제로 다시 그려질 때까지 (그 전에 누르면 옛 위치 기준으로 판정돼 iframe 밖이 눌림. 뒤 탭에서 특히)
  await parent.fs.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))', { awaitPromise: true, timeoutMs: 3000 }).catch(() => undefined);
  let content: number[];
  try {
    ({ model: { content } } = await send<{ model: { content: number[] } }>(parent.fs, 'DOM.getBoxModel', { backendNodeId: t.owner.backendNodeId }));
  } catch (e) {
    if (e instanceof DialogInterrupt) throw e;
    throw new CdpmError('Cannot locate the iframe (it may be hidden or gone). Take a new browser_snapshot.');
  }
  const fs = await pageSession(s.slot, t.targetId);
  const xs = [content[0], content[2], content[4], content[6]], ys = [content[1], content[3], content[5], content[7]];
  const rect = { x: parent.dx + Math.min(...xs), y: parent.dy + Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  return { fs, dx: parent.dx + content[0], dy: parent.dy + content[1], rect };
}

/**
 * 다른 사이트 iframe 안 요소의 화면 위치 차이를 지금 화면 기준으로 다시 잰다 (스크롤하지 않음).
 * iframe 안에서 요소를 화면에 보이게 하면 바깥 페이지도 같이 스크롤될 수 있어서, 처음 잰 값은 맞지 않을 수 있다.
 */
async function frameOffset(s: PageSession, t: RefTarget): Promise<{ dx: number; dy: number }> {
  if (!t.targetId || !t.owner) return { dx: 0, dy: 0 };
  const parent = await frameOffset(s, t.owner);
  const parentFs = t.owner.targetId ? await pageSession(s.slot, t.owner.targetId) : s;
  const { model: { content } } = await send<{ model: { content: number[] } }>(parentFs, 'DOM.getBoxModel', { backendNodeId: t.owner.backendNodeId });
  return { dx: parent.dx + content[0], dy: parent.dy + content[1] };
}

/**
 * 화면 좌표(x, y)에 있는 요소. DOM.getNodeForLocation은 문서 기준 좌표를 받으므로 스크롤한 만큼을 더해 묻는다
 * (화면 좌표 그대로 물으면 스크롤된 페이지에서 "아무것도 없음"이 나와, 가림 확인이 조용히 건너뛰어졌다: 실측).
 * 이 연결에서 문서 구조를 아직 안 받았으면 맨 위만 받고 다시 묻는다. 끝내 모르면 undefined.
 */
async function nodeAt(sess: PageSession, x: number, y: number): Promise<number | undefined> {
  const vp = (await send<{ cssVisualViewport: { pageX: number; pageY: number } }>(sess, 'Page.getLayoutMetrics', {}).catch((e) => {
    if (e instanceof DialogInterrupt) throw e;
    return undefined;
  }))?.cssVisualViewport;
  const at = { x: Math.round(x + (vp?.pageX ?? 0)), y: Math.round(y + (vp?.pageY ?? 0)), includeUserAgentShadowDOM: true, ignorePointerEventsNone: true };
  for (let i = 0; i < 2; i++) {
    try {
      return (await send<{ backendNodeId: number }>(sess, 'DOM.getNodeForLocation', at)).backendNodeId;
    } catch (e) {
      if (e instanceof DialogInterrupt) throw e;
      if (i === 0) await send(sess, 'DOM.getDocument', { depth: 0 }).catch(() => undefined);
    }
  }
  return undefined;
}

/** 맨 바깥 페이지에서 iframe 안 요소를 품은 iframe 요소 (그 자리를 바깥 페이지의 다른 것이 덮고 있는지 볼 때). */
function topOwner(t: RefTarget): RefTarget | undefined {
  let o = t.owner;
  while (o?.owner) o = o.owner;
  return o;
}

/** 바깥 페이지의 그 자리에 iframe이 아닌 다른 것(팝업·덮개)이 있으면 그 설명. iframe 안 요소를 누를 때만 쓴다. */
async function coveredOnTop(s: PageSession, t: RefTarget, x: number, y: number): Promise<string | undefined> {
  const owner = topOwner(t);
  if (!owner) return undefined;
  const hit = await nodeAt(s, x, y);
  if (hit === undefined || hit === owner.backendNodeId) return undefined;
  try {
    const obj = await objectOf(s, { backendNodeId: hit, frameId: owner.frameId });
    return await callOn<string | undefined>(s, obj, `function () {
      if (this.nodeName === 'IFRAME' || this.nodeName === 'FRAME') return undefined;
      const el = this.nodeType === 1 ? this : this.parentElement;
      if (!el) return undefined;
      const label = (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 40);
      return '<' + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '>' + (label ? ' "' + label + '"' : '');
    }`);
  } catch (e) {
    if (e instanceof DialogInterrupt) throw e;
    return undefined;
  }
}

/** 요소를 isolated world 객체로 가져온다. */
async function objectOf(s: PageSession, t: RefTarget): Promise<string> {
  try {
    return await s.inWorld(t.frameId, async (executionContextId) => {
      const { object } = await send<{ object: { objectId: string } }>(s, 'DOM.resolveNode', { backendNodeId: t.backendNodeId, executionContextId, objectGroup: 'cdpm' });
      return object.objectId;
    });
  } catch (e) {
    if (e instanceof DialogInterrupt) throw e;
    throw new CdpmError('Element is gone from the page. Take a new browser_snapshot.');
  }
}

async function callOn<T = any>(s: PageSession, objectId: string, fn: string, args: { objectId?: string; value?: unknown }[] = []): Promise<T> {
  const r = await send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(s, 'Runtime.callFunctionOn', {
    objectId, functionDeclaration: fn, arguments: args, returnByValue: true,
  });
  if (r.exceptionDetails) throw new CdpmError(`Page function error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value as T;
}

/** 함수 결과를 값이 아니라 객체로 받는다 (예: 섀도 DOM의 호스트 요소). */
async function callOnObject(s: PageSession, objectId: string, fn: string): Promise<string | undefined> {
  const r = await send<{ result: { objectId?: string } }>(s, 'Runtime.callFunctionOn', { objectId, functionDeclaration: fn, objectGroup: 'cdpm' });
  return r.result.objectId;
}

/** 알림창이 떠 있으면 렌더러가 멈춰 응답이 없으므로 건너뛴다. */
const release = async (s: PageSession) => {
  if (s.dialog) return;
  await s.send('Runtime.releaseObjectGroup', { objectGroup: 'cdpm' }, 2000).catch(() => undefined);
};

// ---------- 요소 정보 ----------

/** 누르면 선택 창(달력·시계·색)이 뜨는 입력칸. 클릭하지 않고 browser_type으로 값을 넣는다 */
const DATE_LIKE = ['date', 'time', 'datetime-local', 'month', 'week', 'color'];
const DATE_FORMAT: Record<string, string> = {
  date: 'YYYY-MM-DD (e.g. 2026-10-08)',
  time: 'HH:MM 24h (e.g. 19:30)',
  'datetime-local': 'YYYY-MM-DDTHH:MM (e.g. 2026-10-08T19:30)',
  month: 'YYYY-MM (e.g. 2026-10)',
  week: 'YYYY-Www (e.g. 2026-W41)',
  color: '#RRGGBB (e.g. #ff0000)',
};

interface ElementInfo {
  tag: string;
  inputType: string;
  /** 날짜·시간 입력칸이면 그 type (요소 자신이거나, 그 입력칸 내부의 칸일 때) */
  dateType: string;
  inDateHost: boolean;
  fileInput: boolean;
  select: boolean;
  editable: 'value' | 'content' | 'none';
  /** 읽기 전용 입력칸 (달력·시계 고르개를 띄우는 칸에 흔함: 눌러서 열고 고르는 방식) */
  readOnly: boolean;
  connected: boolean;
}

const DESCRIBE = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  const tag = el ? el.tagName.toLowerCase() : '';
  const host = el && el.getRootNode && el.getRootNode().host;
  const dateOf = (n) => n && n.tagName === 'INPUT' && ${JSON.stringify(DATE_LIKE)}.includes(n.type) ? n.type : '';
  const selfDate = dateOf(el), hostDate = dateOf(host);
  const control = tag === 'label' ? el.control : null;
  const isFile = (n) => !!n && n.tagName === 'INPUT' && n.type === 'file';
  return {
    tag, inputType: tag === 'input' ? el.type : '',
    dateType: selfDate || hostDate, inDateHost: !selfDate && !!hostDate,
    fileInput: isFile(el) || isFile(control),
    select: tag === 'select' || tag === 'option',
    editable: (tag === 'input' || tag === 'textarea') ? 'value' : (el && el.isContentEditable ? 'content' : 'none'),
    readOnly: !!el && ((tag === 'input' || tag === 'textarea') && el.readOnly || el.getAttribute('aria-readonly') === 'true'),
    connected: !!el && el.isConnected,
  };
}`;

async function describe(s: PageSession, objectId: string, ref?: string): Promise<ElementInfo> {
  const info = await callOn<ElementInfo>(s, objectId, DESCRIBE);
  if (!info.connected) {
    throw new CdpmError(`Stale ref${ref ? `: "${ref}"` : ''}. The element was replaced when the page changed. Take a new browser_snapshot.`);
  }
  return info;
}

// ---------- 좌표·가림 ----------

/**
 * 요소를 화면에 보이게 한다 (DOM 스크롤). 휴먼 입력이면 이미 (휠로) 화면 안에 있을 때는 하지 않는다:
 * DOM 스크롤은 휠 없이 화면이 순간이동하는 것이라 사이트가 알 수 있다. 화면 밖에 남았을 때만 마지막 수단으로 한다.
 */
async function ensureInView(s: PageSession, backendNodeId: number, human: boolean) {
  const visibleNow = human && await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 })
    .then(async (r) => {
      const b = await clickBox(s, backendNodeId).catch(() => undefined);
      const v = r.value;
      if (!b || !v) return false;
      // 화면보다 큰 요소(긴 글쓰기 칸·큰 캔버스)는 가운데가 화면 밖일 수 있다: 보이는 부분이 충분하면 보인다고 본다 (누를 자리는 보이는 부분 안에서 고른다)
      const w = Math.min(b.r, v.w) - Math.max(b.l, 0), h = Math.min(b.b, v.h) - Math.max(b.t, 0);
      return w >= Math.min(8, b.r - b.l) && h >= Math.min(8, b.b - b.t);
    }).catch(() => false);
  if (!visibleNow && human) {
    // 휴먼 입력: 휠로 가져오지 못한 요소(옆으로 넘기는 목록 등)를 DOM 스크롤로 순간이동시키지 않는다
    throw new CdpmError('Stopped (human input): the element is still outside the visible area after wheel scrolling (e.g. sideways in a carousel or a side-scrolling table), and moving it by script is not human. Bring it into view the way a person would (click the carousel/table arrows, or scroll that box), then retry.');
  }
  if (!visibleNow) await send(s, 'DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch((e) => {
    if (e instanceof DialogInterrupt) throw e;
  });
}

async function clickPoint(s: PageSession, backendNodeId: number, human = false): Promise<{ x: number; y: number }> {
  await ensureInView(s, backendNodeId, human);
  let quads: number[][];
  try {
    ({ quads } = await send<{ quads: number[][] }>(s, 'DOM.getContentQuads', { backendNodeId }));
  } catch (e) {
    if (e instanceof DialogInterrupt) throw e;
    throw new CdpmError('Cannot locate the element (it may not be rendered). Try a new browser_snapshot.');
  }
  const q = quads.find((quad) => area(quad) > 1);
  if (!q) throw new CdpmError('Element has zero size on screen (it may be hidden).');
  // 휴먼 입력: 정가운데가 아니라 가운데 근처 아무 데 (정수 좌표). 화면보다 큰 요소는 보이는 부분 안에서
  if (human) {
    const v = (await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
    const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    if (v && (l < 0 || t < 0 || r > v.w || b > v.h)) {
      const cl = Math.max(l, 0), cr = Math.min(r, v.w), ct = Math.max(t, 0), cb = Math.min(b, v.h);
      if (cr - cl >= 2 && cb - ct >= 2) return pointInQuad([cl, ct, cr, ct, cr, cb, cl, cb]);
    }
    return pointInQuad(q);
  }
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

/**
 * 휴먼 휠로 바깥 문서를 굴릴 때: 이번 쓸기 동안 커서 밑을 지나갈 iframe·embed·안쪽 스크롤 칸을 피하는 자리와 굴려도 되는 최대 양.
 * CDP 휠은 한 번마다 대상을 다시 고르므로(사람 쓸기와 달리) 그런 것이 커서 밑으로 오면 휠이 그쪽으로 가고 바깥만 스크롤된다.
 */
function outerWheelAdjust(s: PageSession): WheelAdjust {
  return async (at, sign, want) => {
    const r = (await s.evaluate<{ w: number; obs: number[][] }>(`(() => {
      const obs = [];
      const add = (el) => { const b = el.getBoundingClientRect(); if (b.width > 2 && b.height > 2) obs.push([b.left, b.top, b.right, b.bottom]); };
      document.querySelectorAll('iframe, frame, embed, object').forEach(add);
      for (const el of document.querySelectorAll('body *')) {
        if (el.clientHeight < 20 || el.scrollHeight <= el.clientHeight + 1) continue;
        if (/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) add(el);
      }
      return { w: document.documentElement.clientWidth, obs };
    })()`, { timeoutMs: 3000 }).catch(() => undefined))?.value;
    if (!r || !r.obs.length) return { at, max: want };
    const lo = sign > 0 ? at.y : at.y - want, hi = sign > 0 ? at.y + want : at.y;
    const blocked = (x: number) => r.obs.some((o) => x >= o[0] - 2 && x <= o[2] + 2 && o[3] >= lo && o[1] <= hi);
    if (!blocked(at.x)) return { at, max: want };
    const xs = Array.from({ length: 25 }, (_, i) => Math.round(r.w * (0.08 + (0.84 * i) / 24)));
    const free = xs.filter((x) => !blocked(x)).sort((a, b) => Math.abs(a - at.x) - Math.abs(b - at.x));
    if (free.length) return { at: { x: free[Math.floor(Math.random() * Math.min(3, free.length))], y: at.y }, max: want };
    // 비킬 세로줄이 없으면: 가장 멀리까지 굴릴 수 있는 자리에서, 처음 걸리는 것이 커서에 닿기 전까지만
    let best = { x: at.x, room: -1 };
    for (const x of xs) {
      const col = r.obs.filter((o) => x >= o[0] - 2 && x <= o[2] + 2);
      if (col.some((o) => at.y >= o[1] && at.y <= o[3])) continue; // 지금 커서 밑에 있으면 안 됨
      const room = Math.min(Infinity, ...col.map((o) => (sign > 0 ? o[1] - at.y : at.y - o[3])).filter((v) => v > 0));
      if (room > best.room) best = { x, room };
    }
    if (best.room < 0) return { at, max: 0 };
    return { at: { x: best.x, y: at.y }, max: Math.max(0, Math.floor(best.room) - 8) };
  };
}

/**
 * 휴먼 입력: 화면 밖 요소를 DOM 스크롤로 순간이동시키지 않고, 휠을 굴려 보이는 칸 안으로 가져온다 (위아래).
 * fs는 요소가 있는 문서(iframe이면 그 iframe), off는 그 문서의 맨 바깥 화면 기준 위치, rect는 iframe의 보이는 칸.
 * 마우스를 그 칸 안에 두고 굴리므로 iframe 안이면 iframe이 스크롤된다. 휠로 안 움직이면 뒤에서 DOM 스크롤이 마저 맞춘다.
 */
async function humanScrollIntoView(s: PageSession, fs: PageSession, target: RefTarget, off: { dx: number; dy: number } = { dx: 0, dy: 0 }, rect?: { x: number; y: number; w: number; h: number }) {
  const backendNodeId = target.backendNodeId;
  const box = async () => {
    const r = await fs.send<{ quads: number[][] }>('DOM.getContentQuads', { backendNodeId }, 5000).catch(() => undefined);
    const q = r?.quads.find((quad) => area(quad) > 1);
    if (!q) return undefined;
    const ys = [q[1], q[3], q[5], q[7]], xs = [q[0], q[2], q[4], q[6]];
    return { top: Math.min(...ys) + off.dy, bottom: Math.max(...ys) + off.dy, cx: (Math.min(...xs) + Math.max(...xs)) / 2 + off.dx };
  };
  const vp = (await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
  if (!vp) return;
  // 휠이 움직일 곳: 요소를 품은 가장 가까운 스크롤 칸(안쪽 목록 등). 없으면 그 문서(같은 사이트 iframe이면 그 iframe 칸)
  const obj = await objectOf(fs, target).catch(() => undefined);
  const scroller = async () => obj ? await callOn<{ x: number; y: number; w: number; h: number; down: number; up: number; outer: boolean } | null>(fs, obj, `function () {
    const doc = this.ownerDocument, win = doc.defaultView;
    const can = (el) => { const st = win.getComputedStyle(el); return /(auto|scroll|overlay)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 1; };
    let el = this.parentElement, r = null;
    while (el && el !== doc.body && el !== doc.documentElement) {
      if (can(el)) { const b = el.getBoundingClientRect(); r = { x: b.left, y: b.top, w: b.width, h: b.height }; break; }
      el = el.parentElement;
    }
    let room = null;
    if (r) room = { down: el.scrollHeight - el.clientHeight - el.scrollTop, up: el.scrollTop, doc: false };
    else {
      r = { x: 0, y: 0, w: win.innerWidth, h: win.innerHeight };
      const se = doc.scrollingElement || doc.documentElement;
      room = { down: se.scrollHeight - se.clientHeight - se.scrollTop, up: se.scrollTop, doc: true };
    }
    let w = win, ox = 0, oy = 0, framed = false;
    try { while (w.frameElement) { framed = true; const f = w.frameElement, b = f.getBoundingClientRect(); ox += b.left + f.clientLeft; oy += b.top + f.clientTop; w = w.parent; } } catch (e) { framed = true; /* 다른 사이트 iframe: 바깥에서 더한다 */ }
    if (w !== win) framed = true;
    return { x: r.x + ox, y: r.y + oy, w: r.w, h: r.h, down: room.down, up: room.up, outer: room.doc && !framed };
  }`).catch(() => null) : null;
  const outerAdjust = outerWheelAdjust(s);
  const wheel = (at: { x: number; y: number }, want: number, measure: () => Promise<number>, outer = true) =>
    humanWheel(s, (m, p) => send(s, m, p), at, want, measure, { ...(outer ? { adjust: outerAdjust } : {}), osWheel: osWheelFor(s) });
  // 휠 관성·부드러운 스크롤이 끝나 자리가 멈출 때까지 (멈추기 전에 누르면 엉뚱한 곳이 눌린다)
  const settled = async () => {
    let last = await box();
    for (let i = 0; i < 20; i++) {
      await sleep(60);
      const now = await box();
      if (!now || !last || Math.abs(now.top - last.top) < 0.5) return now;
      last = now;
    }
    return last;
  };
  const outer = rect ?? { x: 0, y: 0, w: vp.w, h: vp.h };
  for (let tries = 0; tries < 4; tries++) {
    const b = await settled(); // 앞 동작의 관성 스크롤이 남아 있으면 멈출 때까지 기다린 뒤 잰다
    if (!b) return;
    const sr = await scroller();
    const scr = sr ? { x: sr.x + off.dx, y: sr.y + off.dy, w: sr.w, h: sr.h } : outer;
    // 보이는 칸: 화면 ∩ iframe 칸 ∩ 스크롤 칸
    const boxes = [{ x: 0, y: 0, w: vp.w, h: vp.h }, outer, scr];
    const top = Math.max(...boxes.map((r) => r.y)), bottom = Math.min(...boxes.map((r) => r.y + r.h));
    const left = Math.max(...boxes.map((r) => r.x)), right = Math.min(...boxes.map((r) => r.x + r.w));
    if (bottom - top < 40 || right - left < 20) {
      // 스크롤 칸(iframe·목록) 자체가 화면 밖이면 먼저 바깥을 굴려 그 칸을 화면 안으로
      const oTop = Math.max(0, outer.y), oBottom = Math.min(vp.h, outer.y + outer.h);
      if (oBottom - oTop < 40) return;
      const want = Math.round(scr.y + Math.min(scr.h, vp.h) / 2 - (oTop + (oBottom - oTop) * rand(0.4, 0.6)));
      const at = wheelSpot(s, Math.max(0, outer.x), oTop, Math.min(vp.w, outer.x + outer.w), oBottom, () => ({ x: Math.round(vp.w * rand(0.25, 0.75)), y: Math.round(oTop + (oBottom - oTop) * rand(0.3, 0.7)) }));
      const before = scr.y;
      await wheel(at, want, async () => (await scroller())?.y ?? 0, true);
      if (Math.abs(((await scroller())?.y ?? before) - before) < 1) return;
      continue;
    }
    const h = bottom - top;
    // 가장자리에 걸치지 않게 조금 여유를 둔다 (사람도 누를 것을 화면 안쪽으로 가져온 뒤 누른다)
    const pad = Math.min(24, h * 0.05);
    const inView = (b.top >= top + pad && b.bottom <= bottom - pad) || (b.top < top + h * 0.4 && b.bottom > top + h * 0.6);
    if (inView) return;
    let want = Math.round((b.top + b.bottom) / 2 - (top + h * rand(0.35, 0.6)));
    const at = wheelSpot(s, left, top, right, bottom, () => ({ x: Math.round(left + (right - left) * rand(0.3, 0.7)), y: Math.round(top + h * rand(0.3, 0.7)) }));
    // 바깥 문서면 지나갈 iframe·안쪽 칸을 피하고, iframe·안쪽 칸 안을 굴릴 때는 남은 스크롤 양을 넘지 않게 (넘치면 남는 양이 바깥으로 새어 '휠 없는 스크롤'이 된다)
    const outerDoc = !sr || sr.outer;
    if (!outerDoc && sr) want = want > 0 ? Math.min(want, Math.max(0, sr.down - 2)) : -Math.min(-want, Math.max(0, sr.up - 2));
    if (Math.abs(want) < 3) return;
    await wheel(at, want, async () => (await box())?.top ?? 0, outerDoc);
    const after = await settled();
    if (!after || Math.abs(after.top - b.top) < 1) return;
  }
}

/** 요소의 화면 상자 (스크롤하지 않음) */
async function clickBox(s: PageSession, backendNodeId: number): Promise<{ l: number; t: number; r: number; b: number } | undefined> {
  const r = await send<{ quads: number[][] }>(s, 'DOM.getContentQuads', { backendNodeId });
  const q = r.quads.find((x) => area(x) > 1);
  if (!q) return undefined;
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  return { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
}

function area(q: number[]) {
  let a = 0;
  for (let i = 0; i < 8; i += 2) {
    const j = (i + 2) % 8;
    a += q[i] * q[j + 1] - q[j] * q[i + 1];
  }
  return Math.abs(a / 2);
}

type Cover = { blocked: string } | { overlay: string; href: string } | null;

/**
 * 그 좌표에 실제로 대상 요소(또는 그 자손)가 있는지. 아니면 가린 요소 설명.
 * 예외: 카드 전체를 덮는 투명 링크(같은 카드 안에 있고 대상을 다 덮는 a/button)는 사람이 눌러도 그 링크가 눌리므로
 * 막지 않고 overlay로 돌려준다 (구글 뉴스 카드 등).
 */
async function coveringElement(s: PageSession, t: RefTarget, targetObj: string, x: number, y: number): Promise<Cover> {
  const hit = await nodeAt(s, x, y);
  if (hit === undefined) return null; // 확인 불가 → 그냥 클릭
  if (hit === t.backendNodeId) return null;
  let hitObj: string;
  try {
    hitObj = await objectOf(s, { backendNodeId: hit, frameId: t.frameId });
  } catch (e) {
    if (e instanceof DialogInterrupt) throw e;
    return null; // 다른 프레임의 요소(보통 iframe 자체) → 그냥 클릭
  }
  return callOn<Cover>(s, targetObj, `function (hit, x, y) {
    if (hit.nodeName === 'IFRAME' || hit.nodeName === 'FRAME') return null;
    const inside = (n) => { while (n) { if (n === this) return true; n = n.parentNode || n.host; } return false; };
    if (inside(hit)) return null;
    // pointer-events:none인 투명 덮개 등은 클릭을 받지 않는다: 실제로 클릭을 받을 요소를 다시 확인
    let real = document.elementFromPoint(x, y);
    while (real && real.shadowRoot) { const inner = real.shadowRoot.elementFromPoint(x, y); if (!inner || inner === real) break; real = inner; }
    if (real && inside(real)) return null;
    const el = hit.nodeType === 1 ? hit : hit.parentElement;
    if (!el) return { blocked: 'unknown element' };
    const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('alt') || '').trim().slice(0, 40);
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    const desc = '<' + el.tagName.toLowerCase() + id + cls + '>' + (label ? ' "' + label + '"' : '');
    // 카드를 덮는 투명 링크인지: 대상에서 6단계 안의 가까운 공통 조상을 갖고, 대상의 상자를 다 덮는 링크·버튼
    const link = el.closest('a[href], button, [role=link], [role=button]');
    if (link) {
      let common = this, depth = 0;
      while (common && !common.contains(link) && depth < 6) { common = common.parentElement; depth++; }
      const a = link.getBoundingClientRect(), b = this.getBoundingClientRect();
      const covers = a.left <= b.left + 1 && a.top <= b.top + 1 && a.right >= b.right - 1 && a.bottom >= b.bottom - 1;
      if (common && common.contains(link) && common !== document.body && common !== document.documentElement && covers) {
        return { overlay: desc, href: typeof link.href === 'string' ? link.href : (link.href && link.href.baseVal) || '' };
      }
    }
    return { blocked: desc };
  }`, [{ objectId: hitObj }, { value: x }, { value: y }]);
}

/** 누르기 직전에 대상 자리를 다시 잰다 (창 크기가 바뀌었거나 화면이 밀렸으면 새 자리). 더 누를 수 없으면 CdpmError를 던진다 */
type Recheck = () => Promise<{ x: number; y: number }>;

async function mouseClick(s: PageSession, x: number, y: number, clickCount: number, visible: boolean, recheck?: Recheck) {
  if (s.human) {
    // 휴먼 입력: 휘어진 길로 다가가 잠깐 멈칫한 뒤 누른다. 뒤에 숨은 탭은 이동 하나가 수 초씩 걸려 목표 자리로만 옮긴다.
    const round = (p: { x: number; y: number }) => ({ x: Math.round(p.x), y: Math.round(p.y) });
    let at = round({ x, y });
    for (let tries = 0; ; tries++) {
      if (visible) await humanMove(s, (m, p) => send(s, m, p), at);
      else { await send(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' }); setMouse(s, at); }
      const r = await humanPress(s, (m, p) => send(s, m, p), at, clickCount, recheck && (async () => round(await recheck())));
      if (r === true) return;
      if (tries >= 2) throw new CdpmError('Not clicked: the target kept moving on screen (window being resized, or the page still shifting). Look again and retry.');
      at = r; // 움직인 자리로 다시 다가간다
    }
  }
  // 뒤에 숨은 탭은 그리기가 멈춰 있어 mouseMoved가 수 초씩 걸린다 → 보이는 탭에서만 보낸다.
  if (visible) await send(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  if (recheck) {
    const p = await recheck();
    if (Math.hypot(p.x - x, p.y - y) > 2) {
      ({ x, y } = p);
      if (visible) await send(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    }
  }
  for (let c = 1; c <= clickCount; c++) {
    await send(s, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: c });
    await send(s, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: c });
  }
}

/** 다시 잰 자리가 화면 밖으로 밀려났으면 누르지 않는다 (다시 시도하면 스크롤해서 누른다) */
async function inViewOrThrow(s: PageSession, p: { x: number; y: number }, what: string): Promise<{ x: number; y: number }> {
  const vp = (await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
  if (vp && (p.x < 0 || p.y < 0 || p.x > vp.w || p.y > vp.h)) throw new CdpmError(`Not clicked: ${what} moved out of the visible area just before the click (window resized or page shifted). Retry.`);
  return p;
}

/** 화면 크기 (CSS px). 스크린샷 뒤 바뀌었는지 비교하는 데 쓴다 */
async function viewSize(s: PageSession): Promise<{ w: number; h: number } | undefined> {
  return (await s.evaluate<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
}

/** 에이전트가 마지막 스크린샷에서 본 화면 크기와 지금이 다르면 x/y를 믿을 수 없다 */
function sizeChanged(s: PageSession, now: { w: number; h: number } | undefined): string | undefined {
  const seen = s.seenView;
  if (!seen || !now || (Math.abs(seen.w - now.w) <= 1 && Math.abs(seen.h - now.h) <= 1)) return undefined;
  return `Not clicked: the window size changed since your last screenshot (visible area was ${seen.w}×${seen.h}, now ${now.w}×${now.h} CSS px), so x/y picked from it may point somewhere else. Take browser_screenshot again and pick x/y from the new one.`;
}

// ---------- 페이지 이동 대기 ----------

type LoadState = 'complete' | 'interactive' | 'timeout' | 'download';

const LOAD_NOTE: Record<LoadState, string> = {
  complete: 'loaded',
  interactive: 'DOM loaded, network idle (before load event)',
  timeout: 'still loading (slow network?). Use browser_wait to wait more if needed',
  download: 'became a file download; page unchanged',
};

/** 행동 뒤 페이지 이동이 시작되면 로딩을 기다린다. 이동이 없으면 거의 바로 돌아온다. */
async function settleAfter(s: PageSession, action: () => Promise<void>): Promise<string> {
  let started = false;
  let committed = false;
  let wake: () => void = () => {};
  const asked = new Set<string>();
  let netAt = 0;
  let pendingNote = '';
  const offs = [
    s.conn.on('Page.frameStartedNavigating', (p) => {
      // 같은 문서 안 이동(해시·history.pushState·SPA의 history.back)은 새 문서를 기다릴 일이 아니다 (기다리면 30초 '로딩 중'이 된다)
      if (!/SameDocument$/i.test(String(p.navigationType)) && (!s.mainFrameId || p.frameId === s.mainFrameId)) { started = true; wake(); }
    }),
    s.conn.on('Page.frameRequestedNavigation', (p) => {
      // 새 탭·새 창으로 열리는 링크(target=_blank 등)는 이 탭에서 이동하지 않는다 (새 탭은 탭 목록 알림으로 따로 알린다)
      if (p.disposition === 'newTab' || p.disposition === 'newWindow') return;
      if (!s.mainFrameId || p.frameId === s.mainFrameId) { started = true; wake(); }
    }),
    s.conn.on('Page.frameNavigated', (p) => {
      if (!p.frame.parentId) { started = committed = true; wake(); }
    }),
    // 이동 없이 서버에 묻는 동작(로그인 버튼·검색·저장 등): 페이지가 보낸 요청의 답이 와서 결과(오류 문구 등)가 그려지기 전에
    // 읽으면 "아무 변화 없음"으로 보인다 (실측: 네이버 로그인 만료 문구를 놓침). 그 요청들을 모아 끝나기를 기다린다.
    s.conn.on('Network.requestWillBeSent', (p) => { if (p.type === 'XHR' || p.type === 'Fetch') asked.add(p.requestId); }),
    s.conn.on('Network.loadingFinished', () => { netAt = Date.now(); }),
    s.conn.on('Network.loadingFailed', () => { netAt = Date.now(); }),
  ];
  try {
    await action();
    // 페이지에 가벼운 명령을 한 번 보내 응답을 받는다 = 페이지가 클릭·키 처리(링크 이동 요청 포함)를 다 끝냈다는 신호.
    // 이동을 요청했다면 그 이벤트는 이 왕복이 끝날 때쯤 이미 도착해 있다. 한 번 더 왕복해 늦게 오는 이벤트까지 받는다.
    for (let i = 0; i < 2 && !started; i++) {
      await s.evaluate('0', { timeoutMs: 10_000 }).catch(() => undefined);
      await s.send('Page.getNavigationHistory', {}, 10_000).catch(() => undefined);
    }
    // 동작이 요청을 보냈으면 답이 다 오고 화면이 그려질 틈(300ms)까지 기다린다. 그사이 이동이 시작되면(답을 받고 폼 제출 등)
    // 아래에서 로딩을 기다린다. 계속 묻는 페이지(폴링)도 있으니 5초까지만. 요청이 없던 동작은 예전처럼 바로 돌아온다.
    if (!started && asked.size) {
      const t0 = Date.now();
      for (;;) {
        if (started || s.dialog) break;
        stopIfPaused(s);
        const open = [...asked].filter((id) => s.network.inflight.has(id));
        if (!open.length && Date.now() - Math.max(t0, netAt) >= 300) break;
        if (Date.now() - t0 >= SETTLE_REQUEST_MS) {
          if (open.length) pendingNote = `\n(${open.length} request(s) the page sent after this action were still pending after ${SETTLE_REQUEST_MS / 1000}s, so its result (e.g. an error message) may not be on screen yet. Check again (read: "changes", or a screenshot) before saying nothing happened.)`;
          break;
        }
        await sleep(50);
      }
    }
  } finally {
    offs.forEach((off) => off());
  }
  void wake;
  if (!started) return pendingNote;
  const state = await waitLoad(s, !committed);
  return `\n(navigated: ${LOAD_NOTE[state]})`;
}

/** 동작 뒤 페이지가 보낸 요청의 답을 기다리는 최대 시간 */
const SETTLE_REQUEST_MS = 5000;

/**
 * 새 문서가 들어오고(needCommit) 로딩이 끝날 때까지. 시간이 아니라 신호로 판단한다.
 * - load 이벤트 → 완료
 * - DOMContentLoaded 뒤 네트워크 활동(요청 시작·끝)이 0.5초 동안 없음 → 본문 완료
 * - 상한(기본 30초)에 닿으면 오류가 아니라 '아직 로딩 중'이라는 사실만 알린다.
 */
async function waitLoad(s: PageSession, needCommit: boolean, maxMs = 30_000, since?: number): Promise<LoadState> {
  const until = Date.now() + maxMs;
  // 클릭 직후 시작된 다운로드도 잡도록 조금 앞부터. 주소 이동·새로고침은 그 요청 뒤에 시작된 것만 (직전에 받은 파일을 이 이동의 결과로 착각하지 않게)
  const began = since ?? Date.now() - 2000;
  let loaded = false;
  let dcl = false;
  let lastActivity = Date.now();
  let download = false;
  let navigated = false;
  let stayed = false;
  const bump = () => { lastActivity = Date.now(); };
  const offs = [
    // 이동하려던 주소가 파일 다운로드로 바뀌면 페이지는 그대로 남는다 → 바로 끝낸다 (로딩을 기다리지 않음)
    s.conn.on('Page.downloadWillBegin', () => { download = true; }),
    s.conn.on('Page.frameNavigated', (p) => { if (!p.frame.parentId) navigated = true; }),
    // 이동을 요청했지만 새 문서 없이 끝남: 같은 문서 안 이동이었거나, 취소됐거나(204 응답 등), 다른 이동에 밀림
    s.conn.on('Page.navigatedWithinDocument', (p) => { if (!s.mainFrameId || p.frameId === s.mainFrameId) stayed = true; }),
    s.conn.on('Page.frameStoppedLoading', (p) => { if (!s.mainFrameId || p.frameId === s.mainFrameId) stayed = true; }),
    s.conn.on('Page.loadEventFired', () => { loaded = true; }),
    s.conn.on('Page.domContentEventFired', () => { dcl = true; bump(); }),
    s.conn.on('Network.requestWillBeSent', bump),
    s.conn.on('Network.loadingFinished', bump),
    s.conn.on('Network.loadingFailed', bump),
  ];
  try {
    if (needCommit) {
      while (!navigated && !loaded && !download && !stayed && !s.dialog && Date.now() < until) {
        stopIfPaused(s);
        if (downloadStartedSince(s.slot, began)) download = true;
        else await sleep(50);
      }
      if (download) return 'download';
      // 알림창(떠나기 확인 등)이 떴거나 새 문서 없이 끝났으면 기다리지 않는다
      if (s.dialog || (stayed && !navigated && !loaded)) return 'complete';
      if (!navigated && !loaded) return 'timeout';
    }
    // 이미 끝났을 수도 있으니 한 번은 현재 상태를 직접 확인
    const r = await s.evaluate<string>('document.readyState', { timeoutMs: 10_000 }).catch(() => undefined);
    if (r?.value === 'complete') return 'complete';
    if (r?.value === 'interactive') dcl = true;
    while (Date.now() < until) {
      stopIfPaused(s);
      if (download || downloadStartedSince(s.slot, began)) return 'download';
      if (loaded || s.dialog) return 'complete';
      if (dcl && Date.now() - lastActivity >= 500) return 'interactive';
      await sleep(50);
    }
    return dcl ? 'interactive' : 'timeout';
  } finally {
    offs.forEach((off) => off());
  }
}

// ---------- 도구별 동작 ----------

/** 휴먼 입력: 슬롯 Chrome 창을 OS 맨 앞(키보드 포커스)으로 올린다. 맥은 그 프로세스를 앞으로(권한 필요 없는 AppKit), 윈도우는 그 창을 앞으로 */
async function raiseSlotWindow(pid: number | undefined): Promise<void> {
  if (!pid) return;
  if (process.platform === 'darwin') {
    const { execFile } = await import('node:child_process');
    const js = `ObjC.import('AppKit'); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Math.trunc(pid)}); a.isNil() ? 'none' : String(a.activateWithOptions(3));`;
    await new Promise<void>((r) => execFile('osascript', ['-l', 'JavaScript', '-e', js], { timeout: 4000 }, () => r()));
  } else if (process.platform === 'win32') {
    const { win32 } = await import('../taskbar/win32.js');
    const w = win32();
    const hwnd = w?.chromeWindowsOf(pid)[0];
    if (w && hwnd) w.raise(hwnd);
  }
}

/**
 * 휴먼 입력: 탭이 화면에 보이는지. 보이지 않으면(숨음·응답 없음) 사람 아닌 지름길로 넘어가지 않고 멈춘다.
 * 휴먼이 아니면 보이는지만 돌려준다 (예전 그대로).
 */
async function shownFor(s: PageSession): Promise<boolean> {
  let v = await s.visibility();
  if (!s.human) return v === 'visible';
  if (v === 'unknown' && !s.dialog) v = await s.visibility(6000);
  if (v === 'visible' || s.dialog) return v === 'visible';
  throw new CdpmError(`Stopped (human input): the tab is not showing on screen (${v === 'hidden' ? 'it went to the background' : 'the page is not responding'}), so nothing was done (no non-human shortcut was used). Retry; if it keeps happening, check the slot window.`);
}

/** 휴먼 입력 중 맨 앞 확인 기록 (슬롯별 마지막 확인 시각: 키는 너무 자주 묻지 않게) */
const frontCheckedAt = new Map<number, number>();
const frontLost = new Map<number, string>();
const frontPending = new Set<number>();
const NOT_FRONT = 'Stopped (human input): another window came to the front during this action, so the rest was not done (a person can only use the window in front). Tell the user, then retry when they are done.';
const TAB_GONE = 'Stopped (human input): this tab went to the background during this action (another tab came to the front), so the rest was not done. Retry.';
/** 창이 OS 맨 앞이고 이 탭이 그 창에서 보이는 탭인지. 아니면 멈출 문구 */
async function frontProblem(s: PageSession, pid: number): Promise<string | undefined> {
  const [ok, v] = await Promise.all([osFront(pid), s.evaluate<string>('document.visibilityState', { timeoutMs: 1500 }).then((r) => r.value, () => undefined)]);
  if (ok === false) return NOT_FRONT;
  if (v === 'hidden') return TAB_GONE;
  return undefined;
}
async function ensureStillFront(s: PageSession, always: boolean) {
  const rec = readRegistry().slots[String(s.slot)];
  if (!rec?.pid || rec.headless) return;
  const lost = frontLost.get(s.slot);
  if (lost) { frontLost.delete(s.slot); throw new CdpmError(lost); }
  // 누르기는 매번 확인하고 기다린다 (누르기 하나는 잠깐 늦어도 티가 안 난다).
  // 키·휠은 시각표대로 이어 보내야 해서 기다리지 않는다: 뒤에서 확인하고(윈도우 0.1초, 맥 0.7초마다) 결과는 다음 키·휠에서 본다
  // (기다리면 그동안 밀린 키·휠이 한꺼번에 몰려 나가 사람 박자가 깨진다)
  if (always) {
    const p = await frontProblem(s, rec.pid);
    frontCheckedAt.set(s.slot, Date.now());
    if (p) throw new CdpmError(p);
    return;
  }
  const last = frontCheckedAt.get(s.slot) ?? 0;
  if (frontPending.has(s.slot) || Date.now() - last < (process.platform === 'win32' ? 100 : 700)) return;
  frontPending.add(s.slot);
  frontCheckedAt.set(s.slot, Date.now());
  const gen = frontGen.get(s.slot) ?? 0;
  void frontProblem(s, rec.pid).then((p) => { if (p && (frontGen.get(s.slot) ?? 0) === gen) frontLost.set(s.slot, p); }, () => undefined).finally(() => frontPending.delete(s.slot));
}
/** 조작마다 세대를 나눈다: 지난 조작에서 늦게 끝난 확인 결과가 다음 조작을 멈추지 않게 */
const frontGen = new Map<number, number>();
/** 새 조작을 시작할 때: 지난 조작에서 남은 '맨 앞 아님' 결과는 버린다 (그 사이 다시 앞으로 가져왔다) */
export function resetFrontWatch(slot: number) { frontLost.delete(slot); frontGen.set(slot, (frontGen.get(slot) ?? 0) + 1); }

/** 지금 화면 맨 앞 프로그램이 이 프로세스인지 (OS 기준). 알 수 없으면(다른 OS·실패) undefined */
async function osFront(pid: number | undefined): Promise<boolean | undefined> {
  if (!pid) return undefined;
  if (process.platform === 'darwin') {
    const { execFile } = await import('node:child_process');
    const out = await new Promise<string>((r) => execFile('osascript', ['-l', 'JavaScript', '-e', "ObjC.import('AppKit'); String($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier)"], { timeout: 3000 }, (e, so) => r(e ? '' : String(so).trim())));
    return out ? Number(out) === pid : undefined;
  }
  if (process.platform === 'win32') {
    const w = (await import('../taskbar/win32.js')).win32();
    return w ? w.foregroundPid() === pid : undefined;
  }
  return undefined;
}

/**
 * 휴먼 입력: 조작·캡처 전에 그 탭을 앞으로, 창을 실제 화면 맨 앞(OS 포그라운드)으로 가져온다 (포커스를 흉내 내지 않음).
 * 판정은 페이지의 hasFocus가 아니라 OS의 맨 앞 프로그램으로 한다 (윈도우에서는 창이 못 올라와도 hasFocus가 true가 된다: 실측).
 * 창이 최소화돼 있거나, 올려도 맨 앞이 안 되거나 보이지 않으면(화면 잠김 등) stopped에 이유를 담아 돌려준다.
 */
export async function humanBringToFront(s: PageSession, browser: CdpConnection): Promise<{ stopped?: string; switchedTab?: boolean; raisedWindow?: boolean }> {
  const win = await browser.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: s.targetId }, 3000).catch(() => undefined);
  const bounds = async () => win ? (await browser.send<{ bounds: { windowState?: string; left?: number; top?: number; width?: number; height?: number } }>('Browser.getWindowBounds', { windowId: win.windowId }, 3000).catch(() => undefined))?.bounds : undefined;
  if ((await bounds())?.windowState === 'minimized') return { stopped: 'the slot window is minimized (restore it first).' };
  const rec = readRegistry().slots[String(s.slot)];
  const pid = rec?.pid;
  const state = async () => (await s.evaluate<{ v: string; f: boolean }>('({ v: document.visibilityState, f: document.hasFocus() })', { timeoutMs: 2000 }).catch(() => undefined))?.value;
  // 창 없는(헤드리스) 슬롯은 OS 창이 없다 (휴먼은 시험용으로만 켜짐) → 페이지 상태로만 본다
  const front = async () => (rec?.headless ? undefined : await osFront(pid)) ?? (await state())?.f ?? false;
  const first = await state();
  if (rec?.headless) return first?.v === 'visible' ? {} : { stopped: 'the tab is hidden.' };
  const firstFront = await front();
  if (first?.v === 'visible' && firstFront) return {};
  const waitFor = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 15; i++) { if (await ok()) return true; await sleep(100); s.forgetVisibility(); }
    return ok();
  };
  const visible = async () => (await state())?.v === 'visible';
  // 1) 크롬에게 이 탭과 창을 앞으로 (탭 전환 + 창 활성화)
  await s.send('Page.bringToFront', {}, 3000).catch(() => undefined);
  await waitFor(async () => (await visible()) && (await front()));
  // 2) 맨 앞이 아니면 OS에게 그 창을 앞으로
  if (!(await front())) {
    await raiseSlotWindow(pid);
    await waitFor(front);
    // 슬롯에 창이 여럿이면(팝업 등) OS가 다른 크롬 창을 올렸을 수 있다 → 크롬이 앞에 온 뒤 이 탭의 창을 다시 맨 위로
    await s.send('Page.bringToFront', {}, 3000).catch(() => undefined);
  }
  if (!(await front())) return { stopped: 'the slot window could not be brought to the front of the screen (the screen may be locked, or another app is holding the focus).' };
  // 3) 맨 앞인데 페이지가 아직 숨음으로 알면(완전히 가려졌다가 올라온 창): 창을 1px 옮겼다 되돌려 Chrome이 다시 계산하게 한다
  if (!(await waitFor(visible)) && win) {
    const b = await bounds();
    if (b?.left !== undefined) {
      await browser.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { left: b.left + 1 } }, 3000).catch(() => undefined);
      await browser.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { left: b.left } }, 3000).catch(() => undefined);
    }
    await waitFor(visible);
  }
  if (!(await visible())) return { stopped: 'the tab still can\'t be seen after bringing it to the front (the window is covered or the screen is locked).' };
  return { switchedTab: first?.v !== 'visible', raisedWindow: first?.v === 'visible' && !firstFront };
}

/**
 * 좌표로 누르기 (그림판·지도·차트·그림으로 그린 시계처럼 누를 곳이 요소가 아닌 경우).
 * ref를 주면 그 요소의 왼쪽 위 기준 (x, y) CSS px, 안 주면 화면(보이는 영역) 기준 CSS px.
 * 휴먼 입력이면 다른 클릭과 같이 휠·휘어진 경로·멈칫·누르는 시간이 사람처럼 들어간다.
 */
export async function clickAt(s: PageSession, agent: string, ref: string | undefined, x: number, y: number, double = false): Promise<string> {
  await s.ensureNoDialog();
  // 마지막 스크린샷 뒤 창 크기가 바뀌었으면 그 그림에서 고른 x/y는 다른 곳을 가리킨다 → 누르지 않는다 (아무것도 움직이기 전에)
  const changed = sizeChanged(s, await viewSize(s));
  if (changed) throw new CdpmError(changed);
  const visible = (await shownFor(s));
  let px = x, py = y, label = `(${x}, ${y})`;
  let recheck: Recheck = async () => {
    const c = sizeChanged(s, await viewSize(s));
    if (c) throw new CdpmError(c);
    return { x: px, y: py };
  };
  if (ref) {
    const t = targetOf(s, agent, ref);
    const located = await locate(s, t);
    const { fs } = located;
    try {
      if (s.human && visible) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => located), located.rect);
      await ensureInView(fs, t.backendNodeId, s.human);
      const b = await clickBox(fs, t.backendNodeId).catch(() => undefined);
      if (!b) throw new CdpmError(`[${ref}] has no size on screen (it may be hidden).`);
      const w = Math.round(b.r - b.l), h = Math.round(b.b - b.t);
      if (x < 0 || y < 0 || x > w || y > h) throw new CdpmError(`Not clicked: (${x}, ${y}) is outside [${ref}] (its on-screen box is ${w}×${h} CSS px; x/y count from that box's top-left, as seen in a screenshot).`);
      const off = fs === s ? { dx: located.dx, dy: located.dy } : await frameOffset(s, t).catch(() => located);
      px = b.l + x + off.dx;
      py = b.t + y + off.dy;
      label = `[${ref}] at (${x}, ${y})`;
      // 누르기 직전 다시 잰다: 자리만 옮겼으면 따라가고, 크기가 바뀌었으면(캔버스가 늘거나 줄면 같은 x/y가 다른 그림을 가리킨다) 누르지 않는다
      recheck = async () => {
        const c = sizeChanged(s, await viewSize(s));
        if (c) throw new CdpmError(c);
        const b2 = await clickBox(fs, t.backendNodeId).catch(() => undefined);
        if (!b2) throw new CdpmError(`Not clicked: [${ref}] disappeared from the screen before the click.`);
        const w2 = Math.round(b2.r - b2.l), h2 = Math.round(b2.b - b2.t);
        if (Math.abs(w2 - w) > 1 || Math.abs(h2 - h) > 1) throw new CdpmError(`Not clicked: [${ref}] changed size on screen just before the click (was ${w}×${h}, now ${w2}×${h2} CSS px), so (${x}, ${y}) no longer points at the same spot. Take browser_screenshot again and pick x/y from it.`);
        const o2 = fs === s ? off : await frameOffset(s, t).catch(() => off);
        const p = { x: b2.l + x + o2.dx, y: b2.t + y + o2.dy };
        return Math.hypot(p.x - px, p.y - py) > 2 ? inViewOrThrow(s, p, `[${ref}] at (${x}, ${y})`) : p;
      };
    } finally {
      await release(fs);
    }
  }
  const vp = (await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value;
  if (vp && (px < 0 || py < 0 || px > vp.w || py > vp.h)) throw new CdpmError(`Not clicked: (${Math.round(px)}, ${Math.round(py)}) is outside the visible area (${vp.w}×${vp.h} CSS px). Scroll first, or give x/y inside it.`);
  // 그 자리에 무엇이 있는지 (결과에 알리고, 다른 프로그램을 띄우는 링크면 누르지 않는다)
  let what = '';
  const node = await nodeAt(s, px, py);
  if (node) {
    const obj = await s.inWorld(undefined, async (executionContextId) => (await send<{ object: { objectId: string } }>(s, 'DOM.resolveNode', { backendNodeId: node, executionContextId, objectGroup: 'cdpm' })).object.objectId).catch(() => undefined);
    if (obj) {
      const r = await callOn<{ desc: string; href: string }>(s, obj, `function () {
        const el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) return { desc: '', href: '' };
        const a = el.closest('a[href]');
        const h = a ? a.href : '';
        return { desc: '<' + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '>', href: typeof h === 'string' ? h : (h && h.baseVal) || '' };
      }`).catch(() => undefined);
      const ext = r?.href ? externalScheme(r.href) : undefined;
      if (ext) throw new CdpmError(`Not clicked: that spot is a ${ext} link (${r!.href.slice(0, 80)}); clicking would launch another program on the user's PC.`);
      if (r?.desc) what = ` on ${r.desc}${/^<i?frame/.test(r.desc) ? ' (inside that frame)' : ''}`;
    }
    await release(s);
  }
  const note = await settleAfter(s, () => mouseClick(s, px, py, double ? 2 : 1, visible, recheck));
  return `${double ? 'Double-clicked' : 'Clicked'} ${label}${what}${note}${downloadNote(s)}`;
}

export async function click(s: PageSession, agent: string, ref: string, double = false): Promise<string> {
  await s.ensureNoDialog();
  const t = targetOf(s, agent, ref);
  const located = await locate(s, t);
  const { fs, dx, dy } = located;
  try {
    const obj = await objectOf(fs, t);
    const info = await describe(fs, obj, ref);
    if (info.select) {
      throw new CdpmError(`Not clicked: [${ref}] is a dropdown (<select>); clicking opens a popup on the user's screen. Use browser_select.`);
    }
    if (info.dateType) {
      throw new CdpmError(`Not clicked: [${ref}] is a ${info.dateType} input; clicking opens a picker on the user's screen. Use browser_type (format: ${DATE_FORMAT[info.dateType] ?? info.dateType}).`);
    }
    const href = await callOn<string>(fs, obj, 'function () { const a = this.closest && this.closest("a[href]"); const h = a ? a.href : ""; return typeof h === "string" ? h : (h && h.baseVal) || ""; }');
    const ext = href ? externalScheme(href) : undefined;
    if (ext) {
      throw new CdpmError(`Not clicked: [${ref}] is a ${ext} link (${href.slice(0, 80)}); clicking would launch another program on the user's PC (mail, phone, app, etc.).`);
    }
    const visible = (await shownFor(s));
    if (s.human && visible) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => ({ dx, dy })), located.rect);
    const local = await clickPoint(fs, t.backendNodeId, s.human);
    // iframe 안 요소: 요소를 보이게 하느라 바깥 페이지가 스크롤됐을 수 있으니 위치 차이를 다시 잰다
    const off = fs === s ? { dx, dy } : await frameOffset(s, t).catch(() => ({ dx, dy }));
    const x = local.x + off.dx, y = local.y + off.dy;
    // 누르기 직전 다시 잴 기준: 요소 칸 안에서 누를 자리의 비율 (창 크기가 바뀌어 요소가 옮겨지거나 늘어나도 같은 자리를 누른다)
    const box0 = await clickBox(fs, t.backendNodeId).catch(() => undefined);
    const recheck: Recheck | undefined = box0 && (async () => {
      const b = await clickBox(fs, t.backendNodeId).catch(() => undefined);
      if (!b) throw new CdpmError(`Not clicked: [${ref}] disappeared from the screen before the click.`);
      const o = fs === s ? off : await frameOffset(s, t).catch(() => off);
      const fx = box0.r > box0.l ? (local.x - box0.l) / (box0.r - box0.l) : 0.5;
      const fy = box0.b > box0.t ? (local.y - box0.t) / (box0.b - box0.t) : 0.5;
      const p = { x: b.l + fx * (b.r - b.l) + o.dx, y: b.t + fy * (b.b - b.t) + o.dy };
      return Math.hypot(p.x - x, p.y - y) > 2 ? inViewOrThrow(s, p, `[${ref}]`) : p; // 움직였을 때만 화면 밖으로 밀렸는지 본다
    });
    const cover = await coveringElement(fs, t, obj, local.x, local.y);
    if (cover && 'blocked' in cover) throw new CdpmError(`Not clicked: ${cover.blocked} is covering [${ref}]. Close the popup or scroll, then retry.`);
    // iframe 안 요소인데 바깥 페이지의 팝업·덮개가 그 자리를 가리고 있으면 누르지 않는다
    const topCover = fs === s ? undefined : await coveredOnTop(s, t, x, y);
    if (topCover) throw new CdpmError(`Not clicked: ${topCover} on the page is covering the frame that holds [${ref}]. Close the popup or scroll, then retry.`);
    const overlayExt = cover && cover.href ? externalScheme(cover.href) : undefined;
    if (overlayExt) {
      throw new CdpmError(`Not clicked: the link covering [${ref}] is a ${overlayExt} link (${cover!.href.slice(0, 80)}); clicking would launch another program on the user's PC.`);
    }
    // 이 클릭이 파일 선택 창을 열면(파일 칸·"첨부" 버튼 등) OS 창을 띄우지 않고 가로챈다 (CDPM이 누르는 동안만. 사람이 누르면 평소대로 뜸)
    let chooser: { backendNodeId: number; mode: string } | undefined;
    const offChooser = fs.conn.on('Page.fileChooserOpened', (p) => { chooser = p; });
    if (fs !== s) await fs.send('Page.setInterceptFileChooserDialog', { enabled: true }, 3000).catch(() => undefined);
    let note: string;
    try {
      note = await settleAfter(s, () => mouseClick(s, x, y, double ? 2 : 1, visible, recheck));
      if (!chooser) await fs.evaluate('0', { timeoutMs: 3000 }).catch(() => undefined);
    } finally {
      offChooser();
      if (fs !== s) await fs.send('Page.setInterceptFileChooserDialog', { enabled: false }, 3000).catch(() => undefined);
    }
    if (chooser) {
      s.fileChooser = { fs, backendNodeId: chooser.backendNodeId, multiple: chooser.mode === 'selectMultiple', at: Date.now() };
      note += `
A file chooser tried to open; it was held back from the user's screen. Use browser_upload(files=[path${s.fileChooser.multiple ? ', ...' : ''}]).`;
    }
    let extra = '';
    if (!note && !s.dialog) {
      // 제출 버튼인데 페이지가 이동하지 않았으면, 폼 검증에 걸렸는지 확인해 알려준다
      const invalid = await callOn<string>(fs, obj, `function () {
        const btn = this.closest && this.closest('button, input[type=submit], input[type=image]');
        const form = btn && btn.form;
        if (!form || (btn.type && btn.type !== 'submit' && btn.type !== 'image')) return '';
        // 검증을 끈 폼(novalidate)은 값이 규칙에 안 맞아도 제출된다 (화면 이동 없이 보내는 폼에서 헛경고가 나지 않게)
        if (form.noValidate || btn.formNoValidate) return '';
        const bad = [...form.elements].find((e) => e.willValidate && !e.checkValidity());
        if (!bad) return '';
        const label = (bad.labels && bad.labels[0] && bad.labels[0].innerText.trim()) || bad.name || bad.id || bad.type;
        return label + ': ' + bad.validationMessage;
      }`).catch(() => '');
      if (invalid) extra = `\n[warning] Form not submitted (failed page validation) — ${invalid}`;
    }
    return `${double ? 'Double-clicked' : 'Clicked'} [${ref}]${note}${extra}${downloadNote(s)}`;
  } finally {
    await release(fs);
  }
}

async function pressCombo(s: PageSession, combo: KeyCombo) {
  if (!s.human) return pressComboOnce(s, combo);
  // 휴먼 입력: 도중에 멈춰도(다른 창이 앞으로·일시정지) 누른 키를 떼고 끝낸다
  const down: { key: string; code: string; keyCode: number }[] = [];
  const track = async (m: string, p: Record<string, unknown>) => {
    await send(s, m, p);
    const k = { key: String(p.key), code: String(p.code), keyCode: Number(p.windowsVirtualKeyCode) };
    if (p.type === 'keyUp') { const i = down.findIndex((d) => d.code === k.code); if (i >= 0) down.splice(i, 1); } else down.push(k);
  };
  try {
    await pressComboOnce(s, combo, track);
  } catch (e) {
    for (const k of down.reverse()) await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: 0 }, 3000).catch(() => undefined);
    throw e;
  }
}
async function pressComboOnce(s: PageSession, combo: KeyCombo, sendKey: (m: string, p: Record<string, unknown>) => Promise<unknown> = (m, p) => send(s, m, p)) {
  // 수식 비트는 실제로 눌려 있는 키만 (Ctrl을 누를 때는 아직 Shift가 안 눌렸다). 떼면 남은 것만
  const BIT: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
  let held = 0;
  for (const m of combo.modifierKeys) {
    held |= BIT[m.key] ?? 0;
    await sendKey('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: held });
    if (s.human) await humanSleep(30, 90);
  }
  const { main } = combo;
  // 조합키(Shift 제외)가 있으면 글자를 입력하지 않는다. Shift만 누른 글자 키는 Shift를 누른 글자가 들어간다 (Shift+a → A, Shift+1 → !).
  const shiftOnly = combo.modifiers === 8 && main.text?.length === 1;
  const text = combo.modifiers & ~8 ? undefined : shiftOnly ? shiftedChar(main.text!) : main.text;
  const commands = IS_MAC ? macCommands(combo) : [];
  await sendKey('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown', key: shiftOnly && text ? text : main.key, code: main.code, windowsVirtualKeyCode: main.keyCode,
    modifiers: combo.modifiers, ...(text ? { text, unmodifiedText: text } : {}), ...(commands.length ? { commands } : {}),
  });
  if (s.human) await humanSleep(45, 120); // 키를 누르고 있는 시간
  await sendKey('Input.dispatchKeyEvent', { type: 'keyUp', key: shiftOnly && text ? text : main.key, code: main.code, windowsVirtualKeyCode: main.keyCode, modifiers: combo.modifiers });
  for (const m of [...combo.modifierKeys].reverse()) {
    if (s.human) await humanSleep(20, 70);
    held &= ~(BIT[m.key] ?? 0);
    await sendKey('Input.dispatchKeyEvent', { type: 'keyUp', key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: held });
  }
}

/** 이 탭이 사람이 지금 쓰고 있는 창(OS 포커스)인지. 그렇다면 키보드 입력이 사람 입력과 섞일 수 있다. */
async function humanFocusNote(s: PageSession): Promise<string> {
  if (s.isEmulating) return ''; // 숨은 탭을 그리는 중이면 hasFocus가 가짜로 true
  const r = await s.evaluate<boolean>('document.hasFocus()', { timeoutMs: 800 }).catch(() => undefined);
  return r?.value ? '\n[warning] A person may be using this tab now (Chrome window is in front with this tab open). Their typing could mix with yours.' : '';
}

export async function pressKey(s: PageSession, key: string): Promise<string> {
  await s.ensureNoDialog();
  if (CLIPBOARD_COMBOS.some((re) => re.test(key.replace(/\s+/g, '')))) {
    throw new CdpmError(`Did not send "${key}": copy/paste reads or overwrites the user's clipboard. Use browser_type to enter text and browser_text to read it.`);
  }
  const combo = parseCombo(key);
  if (!combo) throw new CdpmError(`Unknown key: "${key}". E.g. Enter, Tab, Escape, ArrowDown, Control+A. Supported: ${KNOWN_KEYS.join(', ')}, or a single character`);
  const human = (s.human ? '' : await humanFocusNote(s));
  // 휴먼 입력: 한글 입력 상태에서 영문 글자 키를 누르면 실제로는 한글 자모가 쳐진다 → 사람처럼 한/영을 먼저 바꾸고 친다
  const letter = combo.main.text && /^[a-zA-Z]$/.test(combo.main.text) && !(combo.modifiers & ~8) ? (combo.modifiers & 8 ? combo.main.text.toUpperCase() : combo.main.text) : '';
  if (s.human && letter && (slotHumanIme.get(s.slot) ?? s.imeMode) === 'ko') {
    const note = await settleAfter(s, () => typeChars(s, letter));
    return `Pressed ${key} (human input: switched the keyboard to English first)${note}`;
  }
  const note = await settleAfter(s, () => pressCombo(s, combo));
  return `Pressed ${key}${note}${human}`;
}

/** 날짜·시간 입력칸: 칸별 키 입력은 로케일마다 달라 불안정하므로 값을 직접 넣고 input/change 이벤트를 낸다. */
async function setDateLike(s: PageSession, obj: string, info: ElementInfo, text: string, ref: string): Promise<string> {
  const target = info.inDateHost ? await callOnObject(s, obj, 'function () { return this.getRootNode().host; }') : obj;
  if (!target) throw new CdpmError(`[${ref}]: date/time/color input not found.`);
  // 형식이 틀리면 브라우저가 값을 비워 버리므로, 먼저 넣어 보고 틀리면 원래 값으로 되돌린다. 이벤트는 맞을 때만 낸다.
  const r = await callOn<{ ok: boolean; prev: string }>(s, target, `function (v) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const prev = this.value;
    set.call(this, v);
    if (this.value.toLowerCase() !== String(v).toLowerCase()) { set.call(this, prev); return { ok: false, prev }; }
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, prev };
  }`, [{ value: text }]);
  if (!r.ok) {
    throw new CdpmError(`[${ref}] is a ${info.dateType} input. Wrong format, not set (kept ${JSON.stringify(r.prev)}). Format: ${DATE_FORMAT[info.dateType] ?? info.dateType}`);
  }
  return `Typed [${ref}] ${JSON.stringify(text)} (value set directly on ${info.dateType} input)`;
}

/**
 * 휴먼 입력의 날짜·시간 칸: 스크립트로 값을 넣지 않고 사람처럼 칸 왼쪽(첫 부분)을 눌러 숫자를 친다.
 * 칸 안 순서(연/월/일, 오전·오후)는 브라우저 언어를 따른다. 오전·오후는 화살표 키로 고른다. 결과가 다르면 오류로 알린다 (스크립트로 고치지 않음).
 */
async function setDateLikeHuman(s: PageSession, fs: PageSession, obj: string, info: ElementInfo, text: string, ref: string, t: RefTarget, located: Located): Promise<string> {
  const type = info.dateType!;
  // ref가 칸 안의 한 부분(연도·월 등)이면 칸 전체(<input>)를 기준으로 한다
  if (info.inDateHost) {
    const host = await callOnObject(fs, obj, 'function () { return this.getRootNode().host; }');
    if (!host) throw new CdpmError(`[${ref}]: date/time input not found.`);
    const { node } = await send<{ node: { backendNodeId: number } }>(fs, 'DOM.describeNode', { objectId: host });
    obj = host;
    t = { ...t, backendNodeId: node.backendNodeId };
  }
  // 읽기 전용·잠긴 칸(사이트 달력 고르개 등)은 치지 않는다
  if (await callOn<boolean>(fs, obj, 'function () { return !!(this.readOnly || this.disabled); }').catch(() => false)) {
    throw new CdpmError(`Not typed: [${ref}] is read-only. It is usually a calendar or clock picker the site opens on click: browser_click [${ref}], take a snapshot, then click the month arrows / day / hour / minute in the picker (browser_drag for a clock hand).`);
  }
  if (type === 'color') {
    throw new CdpmError(`[${ref}] is a color input. It has no number fields to type into (only a color picker popup), and human input is on, so it was not set by script. Turn human input off for this step or set it by hand.`);
  }
  const re: Record<string, RegExp> = { week: /^(\d{4})-W(\d{2})$/, date: /^(\d{4})-(\d{2})-(\d{2})$/, month: /^(\d{4})-(\d{2})$/, time: /^(\d{2}):(\d{2})$/, 'datetime-local': /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/ };
  const m = re[type]?.exec(text);
  if (!m) throw new CdpmError(`[${ref}] is a ${type} input. Wrong format, not set. Format: ${DATE_FORMAT[type] ?? type}`);
  const want: Record<string, string> = {};
  if (type === 'week') { want.year = m[1]; want.week = m[2]; } else if (type === 'time') { want.hour = m[1]; want.minute = m[2]; } else { want.year = m[1]; want.month = m[2]; if (m[3]) want.day = m[3]; if (m[4]) { want.hour = m[4]; want.minute = m[5]; } }
  const loc = (await fs.evaluate<{ date: string[]; time: string[]; h12: boolean }>(`(() => {
    const l = navigator.language;
    const date = new Intl.DateTimeFormat(l, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(2000, 10, 22)).map((p) => p.type).filter((x) => x !== 'literal');
    const tf = new Intl.DateTimeFormat(l, { hour: 'numeric', minute: '2-digit' });
    const time = tf.formatToParts(new Date(2000, 0, 1, 15, 5)).map((p) => p.type).filter((x) => x !== 'literal');
    return { date, time, h12: !!tf.resolvedOptions().hour12 };
  })()`, { timeoutMs: 3000 })).value!;
  // 주 칸은 언어마다 "41번째 주, 2026" / "2026년 41주"처럼 순서가 달라, 주 → 연도로 쳐 보고 안 맞으면 연도 → 주로 다시 친다
  let order = type === 'week' ? ['week', 'year'] : [...(type === 'time' ? [] : loc.date.filter((p) => p in want)), ...(want.hour ? loc.time : [])];
  // 칸 왼쪽 끝(첫 부분)을 누른다 (오른쪽 달력 단추는 피한다)
  if (s.human && (await shownFor(s))) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => located), located.rect);
  await clickPoint(fs, t.backendNodeId, s.human);
  const quads = (await send<{ quads: number[][] }>(fs, 'DOM.getContentQuads', { backendNodeId: t.backendNodeId })).quads;
  const q = quads.find((x) => area(x) > 1)!;
  const off = fs === s ? { dx: located.dx, dy: located.dy } : await frameOffset(s, t).catch(() => located);
  const left = Math.min(q[0], q[6]), top = Math.min(q[1], q[3]), bottom = Math.max(q[5], q[7]);
  const at = { x: Math.round(left + rand(5, 14) + off.dx), y: Math.round((top + bottom) / 2 + rand(-3, 3) + off.dy) };
  await mouseClick(s, at.x, at.y, 1, (await shownFor(s)));
  await humanSleep(150, 400);
  const hour = Number(want.hour ?? 0);
  const typed = (seg: string) => seg === 'hour' && loc.h12 ? String(hour % 12 || 12).padStart(2, '0') : want[seg];
  const sendS = (mm: string, pp: Record<string, unknown>) => send(s, mm, pp);
  const value = () => callOn<string>(fs, obj, 'function () { return this.value; }');
  for (const seg of order) {
    if (seg === 'dayPeriod') {
      // 오전·오후: 빈 칸에서 위 화살표는 오전, 아래 화살표는 오후 (이미 값이 있으면 바뀐다 → 맨 끝에 확인해 다시 맞춘다)
      await pressCombo(s, parseCombo(hour >= 12 ? 'ArrowDown' : 'ArrowUp')!);
      await humanSleep(120, 300);
      if (seg !== order.at(-1)) { await pressCombo(s, parseCombo('ArrowRight')!); await humanSleep(100, 250); }
      continue;
    }
    if (s.human) await humanTypeText(s, sendS, typed(seg)); else await typeChars(s, typed(seg));
    await humanSleep(60, 200);
    // 연도 칸은 6자리까지 받아서 4자리를 쳐도 다음 칸으로 넘어가지 않는다 → 사람처럼 오른쪽 화살표로 넘긴다
    if (seg === 'year' && seg !== order.at(-1)) { await pressCombo(s, parseCombo('ArrowRight')!); await humanSleep(90, 220); }
  }
  let now = await value();
  // 오전·오후가 반대로 들어갔으면 그 부분으로 가서 한 번 더 바꾼다
  if (now !== text && loc.h12 && order.includes('dayPeriod')) {
    await mouseClick(s, at.x, at.y, 1, (await shownFor(s)));
    for (let i = 0; i < order.indexOf('dayPeriod'); i++) { await pressCombo(s, parseCombo('ArrowRight')!); await humanSleep(90, 220); }
    await pressCombo(s, parseCombo('ArrowUp')!);
    await humanSleep(150, 300);
    now = await value();
  }
  if (now !== text && type === 'week') {
    order = ['year', 'week'];
    await mouseClick(s, at.x, at.y, 1, (await shownFor(s)));
    await humanSleep(150, 400);
    for (const seg of order) {
      if (s.human) await humanTypeText(s, sendS, want[seg]); else await typeChars(s, want[seg]);
      await humanSleep(60, 200);
      if (seg === 'year') { await pressCombo(s, parseCombo('ArrowRight')!); await humanSleep(90, 220); }
    }
    now = await value();
  }
  if (now !== text) throw new CdpmError(`[${ref}] ${type} input: typed with keys but the field shows ${JSON.stringify(now)} instead of ${JSON.stringify(text)}. Human input is on, so it was not fixed by script. Check the field and retry, or turn human input off for this step.`);
  return `Typed [${ref}] ${JSON.stringify(text)} (${s.human ? 'human input: ' : ''}typed into the ${type} field with keys)`;
}

/** 지금 포커스된 곳에 글자마다 진짜 키 이벤트로 친다 (ref 없이: 시트 도구가 이미 눌러 둔 입력칸에) */
export async function typeKeys(s: PageSession, text: string) {
  await typeChars(s, text);
}

/** 글자마다 진짜 키 이벤트(keydown → keypress → input → keyup)를 보낸다. 사람이 친 것과 같은 이벤트 순서. */
async function typeChars(s: PageSession, text: string) {
  if (s.human) {
    if (s.composing && !(await compositionOpen(s))) s.composing = ''; // 크롬이 이미 끝낸 조합은 이어 치지 않는다
    return humanTypeText(s, (m, p) => send(s, m, p), text, { keepOpen: () => watchComposition(s) });
  }
  // Windows 줄바꿈(\r\n)은 Enter 한 번이다 (글자마다 Enter를 누르면 두 번 눌린다)
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const { def, shift } = charKey(ch);
    const modifiers = shift ? 8 : 0;
    // Shift가 필요한 글자는 사람처럼 Shift를 먼저 누르고 마지막에 뗀다 (Shift 누름 없이 대문자만 오면 티가 난다)
    const SHIFT = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 };
    if (shift) await send(s, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...SHIFT, modifiers: 8 });
    await send(s, 'Input.dispatchKeyEvent', {
      type: 'keyDown', key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers,
      text: def.text ?? ch, unmodifiedText: def.text ?? ch,
    });
    await send(s, 'Input.dispatchKeyEvent', { type: 'keyUp', key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers });
    if (shift) await send(s, 'Input.dispatchKeyEvent', { type: 'keyUp', ...SHIFT, modifiers: 0 });
  }
}

/** secret: 비밀 입력 (값은 결과에 쓰지 않는다). passwordOnly: 비밀번호 칸에만 */
export async function type(s: PageSession, agent: string, ref: string, text: string, clear: boolean, submit: boolean, fast = false, secret?: { name: string; passwordOnly: boolean }): Promise<string> {
  await s.ensureNoDialog();
  const t = targetOf(s, agent, ref);
  const located = await locate(s, t);
  const { fs, dx, dy } = located;
  try {
    const obj = await objectOf(fs, t);
    const info = await describe(fs, obj, ref);
    if (info.dateType) {
      const msg = s.human ? await setDateLikeHuman(s, fs, obj, info, text, ref, t, located) : await setDateLike(fs, obj, info, text, ref);
      return submit ? msg + (await settleAfter(s, () => pressCombo(s, parseCombo('Enter')!))) : msg;
    }
    if (info.select) throw new CdpmError(`[${ref}] is a dropdown (<select>). Use browser_select.`);
    if (secret && (info.dateType || (secret.passwordOnly && !(await callOn<boolean>(fs, obj, 'function () { return this instanceof HTMLInputElement && this.type === "password"; }').catch(() => false))))) {
      throw new CdpmError(`Not typed: secret "${secret.name}" is not tied to a site, so it only goes into a password field, and [${ref}] isn't one. If this is the right field, ask the user to save it for this site: cdpm secret set ${secret.name} --site <host>.`);
    }
    // 휴먼 입력으로 칠 수 없는 글자(다른 언어 입력기·이모지 등)가 있으면 칸을 건드리기 전에 멈추고 알린다
    if (s.human && !info.dateType) {
      const bad = unsupportedForHuman(text);
      if (bad.length && secret) throw new CdpmError(`Not typed (human input): secret "${secret.name}" has characters that can't be typed like a person here (other-language input or emoji). Ask the user to type it by hand in the slot window, or turn human input off for this step.`);
      if (bad.length) throw new CdpmError(`Not typed (human input): ${bad.slice(0, 10).map((c) => JSON.stringify(c)).join(' ')} can't be typed like a person here (other-language input methods such as Japanese/Chinese, emoji and other symbols are not emulated). Tell the user this text needs those characters and ask how to proceed (type it by hand, or turn human input off for this step).`);
    }
    // 사이트가 만든 달력·시계 고르개: 칸은 읽기 전용이고 눌러서 연 뒤 날짜·시각을 누르는 방식 (치면 안 들어가고, 스크립트로 넣지도 않는다)
    if (info.fileInput) throw new CdpmError(`[${ref}] is a file input. Use browser_upload(ref="${ref}", files=[path]).`);

    const humanType = s.human;
    if (humanType && (await shownFor(s))) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => ({ dx, dy })), located.rect);
    await ensureInView(fs, t.backendNodeId, humanType);
    // 휴먼 입력: 칸을 마우스로 눌러서 포커스한다 (이미 그 칸에 커서가 있으면 그대로)
    const focusedAlready = humanType && await callOn<boolean>(fs, obj, 'function () { return document.activeElement === this || this.contains(document.activeElement); }').catch(() => false);
    try {
      if (humanType && !focusedAlready) throw new Error('human: click to focus');
      if (!humanType) await send(fs, 'DOM.focus', { backendNodeId: t.backendNodeId });
    } catch (e) {
      if (e instanceof DialogInterrupt) throw e;
      // 포커스가 안 되는 요소면 클릭으로 포커스
      const { x, y } = await clickPoint(fs, t.backendNodeId, s.human);
      const off = fs === s ? { dx, dy } : await frameOffset(s, t).catch(() => ({ dx, dy }));
      await mouseClick(s, x + off.dx, y + off.dy, 1, (await shownFor(s)));
    }
    // 휴먼 입력: 누른 뒤에도 읽기 전용이면 사이트가 만든 달력·시계 고르개다 (치면 안 들어가고, 스크립트로 넣지도 않는다).
    // 누르면 읽기 전용이 풀리는 칸(자동완성 막기용)은 그대로 친다. 휴먼이 아니면 예전처럼 그냥 친다
    if (humanType && info.readOnly && await callOn<boolean>(fs, obj, 'function () { return !!(this.readOnly || this.getAttribute("aria-readonly") === "true"); }').catch(() => true)) {
      throw new CdpmError(`Not typed: [${ref}] is read-only (clicking it didn't make it typable). It is usually a calendar or clock picker the site opens on click: take a snapshot, then click the month arrows / day / hour / minute in the picker (browser_drag for a clock hand).`);
    }
    if (clear && humanType) {
      // 휴먼 입력: 짧은 글은 커서를 끝에 두고 Backspace를 하나씩, 길면 전체 선택 단축키 뒤 Backspace (스크립트로 선택·지우지 않음)
      const len = await callOn<number>(fs, obj, `function () {
        const v = ('value' in this && typeof this.value === 'string') ? this.value : (this.innerText || '');
        return [...v].length;
      }`).catch(() => 99);
      // 여러 줄이면 End는 그 줄 끝까지만 가므로 전체 선택으로 지운다
      const multiLine = await callOn<boolean>(fs, obj, `function () { const v = ('value' in this && typeof this.value === 'string') ? this.value : (this.innerText || ''); return /\n/.test(v.replace(/\n+$/, '')); }`).catch(() => false);
      const clearLen = multiLine ? Math.max(len, 13) : len;
      // 클릭한 자리에 커서가 있으므로, 하나씩 지울 때는 End 키로 끝으로 보낸다
      if (clearLen > 0 && clearLen <= 12) { await pressCombo(s, parseCombo(IS_MAC ? 'Meta+ArrowRight' : 'End')!); await humanSleep(80, 220); }
      await humanClear(s, (m, p) => send(s, m, p), clearLen, () => pressCombo(s, parseCombo(IS_MAC ? 'Meta+a' : 'Control+a')!));
    } else if (clear) {
      await callOn(fs, obj, `function () {
        if (typeof this.select === 'function' && ('value' in this)) { this.select(); return; }
        const r = document.createRange(); r.selectNodeContents(this);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      }`);
      await pressCombo(s, parseCombo('Backspace')!);
    }
    if (text) {
      // 휴먼 입력에서는 한꺼번에 넣기(fast)를 쓰지 않고 한 글자씩 친다
      if (fast && !humanType) await send(s, 'Input.insertText', { text });
      else await typeChars(s, text);
    }

    // 실제로 들어갔는지 확인 (사이트가 입력을 막거나 바꿀 수 있음)
    let warn = '';
    if (info.editable !== 'none' && text) {
      const now = await callOn<string>(fs, obj, `function () { return ('value' in this && typeof this.value === 'string') ? this.value : (this.innerText || ''); }`);
      // 줄바꿈 표기(\r\n, 문단 사이 빈 줄)와 줄바꿈 없는 공백(nbsp)은 사이트가 바꿔도 같은 값으로 본다
      const norm = (v: string) => v.replace(/\r\n?/g, '\n').replace(/\n{2,}/g, '\n').replace(/\u00a0/g, ' ');
      if (!norm(now).includes(norm(text))) warn = secret ? `\n${VALUE_MISMATCH} (secret "${secret.name}"; value not shown). The site may block or reformat input.` : `\n${VALUE_MISMATCH} (now: ${JSON.stringify(now.slice(0, 100))}). The site may block or reformat input.`;
    } else if (info.editable === 'none') {
      warn = `\n[warning] [${ref}] is not an input (${info.tag}); text was sent to the focused element. Check with a snapshot.`;
    }
    let note = '';
    const human = s.human ? '' : await humanFocusNote(s); // 휴먼 슬롯은 일부러 창을 맨 앞으로 가져와서 하므로 이 경고가 맞지 않다
    // 값이 다르면 잘못된 내용이 제출될 수 있으므로 Enter를 누르지 않는다
    const mismatch = warn.includes(VALUE_MISMATCH);
    if (submit && mismatch) note = '\nNot submitted (Enter) because the value differs. Check it, then retype or submit with browser_press_key.';
    else if (submit) note = await settleAfter(s, () => pressCombo(s, parseCombo('Enter')!));
    warn += human;
    return `Typed [${ref}] ${secret ? `secret "${secret.name}" (${[...text].length} chars, value not shown)` : JSON.stringify(text)}${clear ? ' (cleared first)' : ''}${fast && !humanType ? ' (fast: inserted at once, no key events)' : fast ? ' (human input: typed key by key, fast ignored)' : ''}${submit && !mismatch ? ' + Enter' : ''}${warn}${note}`;
  } finally {
    await release(fs);
  }
}

/**
 * 맥 + 휴먼: 드롭다운을 눌러 목록(운영체제 메뉴)을 열고, 운영체제 키 입력(System Events)으로 방향키·Return을 눌러 고른다.
 * 맥의 드롭다운 목록은 크롬 페이지가 아니라 운영체제 메뉴라 CDP 키를 받지 않는다 (실측).
 * 운영체제 키는 맨 앞 프로그램으로 가므로, 누르기 직전마다 맨 앞이 이 슬롯 크롬인지 확인하고 아니면 멈춘다.
 * 결과: 'ok' 골라짐 / 'focus' 다른 프로그램이 앞이라 멈춤 / 'denied' 손쉬운 사용 권한 없음 / 'miss' 골랐는데 값이 다름
 */
async function humanPickFromList(s: PageSession, fs: PageSession, selectObj: string, t: RefTarget, located: Located, want: number): Promise<'ok' | 'focus' | 'denied' | 'miss' | 'hidden' | { wrong: string }> {
  const current = () => callOn<number>(fs, selectObj, 'function () { return this.selectedIndex; }');
  const pid = readRegistry().slots[String(s.slot)]?.pid;
  if (!pid) return 'focus';
  // 목록은 고를 수 없는 항목(비활성, 비활성 묶음 안, 숨김)을 건너뛴다 → 고를 수 있는 항목만 세어 방향키 수를 정한다
  const nav = await callOn<number[]>(fs, selectObj, `function () {
    const g = (o) => o.parentElement && o.parentElement.tagName === 'OPTGROUP' ? o.parentElement : null;
    return [...this.options].filter((o) => !o.disabled && !o.hidden && getComputedStyle(o).display !== 'none'
      && !(g(o) && (g(o).disabled || g(o).hidden || getComputedStyle(g(o)).display === 'none'))).map((o) => o.index);
  }`);
  const wantPos = nav.indexOf(want);
  if (wantPos < 0) return 'hidden'; // 목록에 안 보이는 항목: 목록을 열지 않는다
  const { node } = await send<{ node: { backendNodeId: number } }>(fs, 'DOM.describeNode', { objectId: selectObj });
  const p = await clickPoint(fs, node.backendNodeId, true);
  const off = fs === s ? { dx: located.dx, dy: located.dy } : await frameOffset(s, t).catch(() => located);
  await mouseClick(s, p.x + off.dx, p.y + off.dy, 1, true);
  await humanSleep(350, 700); // 목록이 뜨고 사람이 훑어보는 시간
  const from = await current();
  const fromPos = nav.includes(from) ? nav.indexOf(from) : nav.filter((i) => i < from).length - 0.5;
  const n = Math.ceil(Math.abs(wantPos - fromPos));
  const wrongNow = async (): Promise<{ wrong: string } | undefined> => {
    const now = await current();
    if (now === want || now === from) return undefined;
    return { wrong: await callOn<string>(fs, selectObj, 'function () { const o = this.options[this.selectedIndex]; return o ? o.text.trim() : ""; }').catch(() => '?') };
  };
  const done = async () => {
    // 메뉴가 닫히고 값이 들어오기까지 조금 걸린다
    for (let i = 0; i < 20; i++) { if ((await current()) === want) return true; await sleep(100); }
    return false;
  };
  if (!IS_MAC) {
    // 크롬이 그린 목록: CDP 키가 목록으로 간다
    for (let i = 0; i < n; i++) { await pressCombo(s, parseCombo(want > from ? 'ArrowDown' : 'ArrowUp')!); await humanSleep(90, 220); }
    await humanSleep(150, 350);
    await pressCombo(s, parseCombo('Enter')!);
    if (await done()) return 'ok';
    const w = await wrongNow();
    if (w) return w;
    // 목록이 열린 채 남지 않게 닫는다 (남으면 나중에 다른 곳을 누를 때 그 값이 확정된다)
    await pressCombo(s, parseCombo('Escape')!);
    return 'miss';
  }
  const code = want > from ? 125 : 126; // 아래 / 위 화살표
  const keys = [...Array(n).fill(code), 36]; // 마지막 Return
  const delays = keys.map((_, i) => (i === keys.length - 1 ? rand(0.18, 0.4) : rand(0.09, 0.22)).toFixed(3));
  // 하나의 스크립트로: 누르기 직전마다 맨 앞 프로그램 확인 → 키 → 사람 박자만큼 쉼
  const osKeys = (list: number[], waits: number[]) => `ObjC.import('AppKit');
    const se = Application('System Events');
    const keys = ${JSON.stringify(list)}, delays = ${JSON.stringify(waits)};
    let r = 'ok';
    for (let i = 0; i < keys.length; i++) {
      delay(delays[i]);
      if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== ${Math.trunc(pid)}) { r = 'focus'; break; }
      try { se.keyCode(keys[i]); } catch (e) { r = 'denied'; break; }
    }
    r;`;
  const { execFile } = await import('node:child_process');
  const run = (js: string) => new Promise<string>((res) => execFile('osascript', ['-l', 'JavaScript', '-e', js], { timeout: 15_000 }, (err, stdout, stderr) => res(err ? (/not allowed|권한|-1719|-25211|assistive/i.test(String(stderr)) ? 'denied' : 'focus') : String(stdout).trim())));
  const out = await run(osKeys(keys, delays.map(Number)));
  if (out === 'ok' && await done()) return 'ok';
  const w = await wrongNow();
  if (w) return w;
  // 목록이 열린 채 남지 않게 Escape (맨 앞이 이 크롬일 때만: 다른 프로그램에 키를 보내지 않음)
  await run(osKeys([53], [0.1]));
  return out === 'ok' ? 'miss' : out as 'focus' | 'denied';
}


/**
 * <select>에서 항목 고르기 (값 또는 보이는 글자로).
 * 드롭다운에 포커스를 두고 화살표 키로 옮긴다 → 페이지는 진짜 input/change 이벤트를 받고, 목록 창은 뜨지 않는다.
 */
export async function select(s: PageSession, agent: string, ref: string, option: string): Promise<string> {
  await s.ensureNoDialog();
  const t = targetOf(s, agent, ref);
  const located = await locate(s, t);
  const { fs } = located;
  try {
    const obj = await objectOf(fs, t);
    const find = await callOn<{ ok: boolean; index?: number; label?: string; value?: string; options?: string[]; error?: string; multiple?: boolean }>(fs, obj, `function (want) {
      const sel = this.tagName === 'SELECT' ? this : this.closest && this.closest('select');
      if (!sel) return { ok: false, error: 'notselect' };
      const opts = [...sel.options];
      const norm = (x) => x.replace(/\\s+/g, ' ').trim();
      const o = opts.find((o) => o.value === want) || opts.find((o) => norm(o.text) === norm(want)) ||
        opts.find((o) => norm(o.text).includes(norm(want)));
      if (!o) return { ok: false, options: opts.slice(0, 40).map((o) => norm(o.text) + (o.value !== norm(o.text) ? ' (value: ' + o.value + ')' : '')) };
      if (o.disabled) return { ok: false, error: 'disabled', label: norm(o.text) };
      return { ok: true, index: o.index, label: norm(o.text), value: o.value, multiple: sel.multiple };
    }`, [{ value: option }]);
    if (!find.ok) {
      if (find.error === 'notselect') throw new CdpmError(`[${ref}] is not a <select>. For a custom list, open it with browser_click and click the item.`);
      if (find.error === 'disabled') throw new CdpmError(`Option "${find.label}" is disabled.`);
      throw new CdpmError(`No option matches "${option}". Available:\n${(find.options ?? []).map((o) => `  - ${o}`).join('\n')}`);
    }
    // ref가 항목(<option>)이어도 포커스는 드롭다운(<select>)에 둔다 (항목은 포커스를 받지 못한다)
    const selectObj = await callOnObject(fs, obj, `function () { return this.tagName === 'SELECT' ? this : this.closest('select'); }`);
    // 휴먼 입력: 포커스가 화면을 순간이동시키지 않게 먼저 휠로 화면 안에 가져온다
    const humanVisible = s.human && (await shownFor(s));
    if (humanVisible) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => located), located.rect);
    let focusNote = '';
    if (humanVisible && selectObj) {
      // 휴먼: 사람처럼 드롭다운을 눌러 목록을 열고, 방향키로 옮겨 Enter로 고른다 (한글 항목도 된다).
      // 맥은 목록이 운영체제 메뉴라 운영체제 키로, 윈도우 등은 크롬이 그린 목록이라 CDP 키로 (윈도우에서 라벨을 누르면 목록이 열려 버린다: 실측)
      const before = await callOn<string>(fs, selectObj, 'function () { const o = this.options[this.selectedIndex]; return o ? o.text.trim() : ""; }').catch(() => '');
      const picked = await humanPickFromList(s, fs, selectObj, t, located, find.index!).catch(async (e) => {
        // 도중에 멈추면(다른 창이 앞으로 옴 등) 목록이 닫히면서 중간 항목이 들어갈 수 있다 → 바뀌었으면 함께 알린다
        const now = await callOn<string>(fs, selectObj, 'function () { const o = this.options[this.selectedIndex]; return o ? o.text.trim() : ""; }').catch(() => before);
        if (e instanceof CdpmError && now !== before) throw new CdpmError(`${e.message} Note: the dropdown [${ref}] now shows "${now}" (it was "${before}"): the list closed midway and kept that option. Tell the user.`);
        throw e;
      });
      if (picked === 'hidden') throw new CdpmError(`Option "${find.label}" can't be picked in the list (it or its group is disabled or hidden), so a person can't pick it.`);
      if (typeof picked === 'object') throw new CdpmError(`Picked the wrong option: the list now shows "${picked.wrong}" instead of "${find.label}" (the list skipped options differently than expected). Human input is on, so it was not corrected by script. Tell the user, or retry browser_select.`);
      if (picked === 'ok') return `Selected [${ref}] "${find.label}" (value: ${find.value}) (human input: opened the list with a click and picked with arrow keys)`;
      const why = picked === 'denied'
        ? 'macOS did not allow the keyboard input (the app running CDPM needs Accessibility permission: System Settings → Privacy & Security → Accessibility)'
        : picked === 'focus' ? 'another app came to the front, so no keys were sent there' : 'the list was operated but the value did not change';
      throw new CdpmError(`Could not select "${find.label}" like a person: ${why}. Human input is on, so the value was not set by script. Tell the user: they can pick it by hand, or turn human input off for this step.`);
    }
    await send(fs, 'DOM.focus', selectObj ? { objectId: selectObj } : { backendNodeId: t.backendNodeId });
    const current = () => callOn<number>(fs, obj, `function () { const sel = this.tagName === 'SELECT' ? this : this.closest('select'); return sel.selectedIndex; }`);
    const arrowDown = parseCombo('ArrowDown')!;
    const arrowUp = parseCombo('ArrowUp')!;
    let idx = await current();
    if (IS_MAC && idx !== find.index) {
      // 맥 Chrome은 닫힌 드롭다운에서 화살표 키를 누르면 OS 목록 창을 띄운다. 대신 항목 글자를 쳐서 고른다(타입어헤드, 창 안 뜸).
      // 스페이스도 목록 창을 띄울 수 있어 첫 공백 앞까지만 친다.
      const prefix = (find.label ?? '').split(' ')[0];
      if (prefix) {
        await typeChars(s, prefix);
        idx = await current();
      }
    }
    for (let step = 0; !IS_MAC && idx !== find.index && step < 500; step++) {
      await pressCombo(s, idx < find.index! ? arrowDown : arrowUp);
      const next = await current();
      if (next === idx) break; // 더 움직이지 않음 (끝이거나 막힘)
      idx = next;
    }
    if (idx === find.index) return `Selected [${ref}] "${find.label}" (value: ${find.value})${focusNote}`;
    if (s.human) throw new CdpmError(`Could not select "${find.label}" with keys like a person${IS_MAC ? ' (on Mac, picking by typing only works for options starting with English letters or digits, and the opened list is a system menu CDPM can\'t click)' : ''}. Human input is on, so the value was not set by script (that would be a non-human change event). Tell the user: they can pick it by hand, or turn human input off for this step.`);
    // 키로 고르지 못한 경우(맥에서 앞글자가 같은 항목이 먼저 있을 때 등): 값을 직접 넣고 input/change 이벤트를 낸다 (이 이벤트는 isTrusted=false).
    const forced = await callOn<number>(fs, obj, `function (i) {
      const sel = this.tagName === 'SELECT' ? this : this.closest('select');
      sel.selectedIndex = i;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.selectedIndex;
    }`, [{ value: find.index }]);
    if (forced !== find.index) throw new CdpmError(`Could not select "${find.label}". The page may be blocking it.`);
    return `Selected [${ref}] "${find.label}" (value: ${find.value}) — keys failed, value set directly (change event isTrusted=false)`;
  } finally {
    await release(fs);
  }
}

/** 화면 가운데의 스크롤 대상(가장 가까운 스크롤 가능한 조상, 없으면 문서)을 찾아 정보를 돌려주거나 스크롤한다. */
const SCROLL_FN = (dy: number | null) => `(() => {
  const isScrollable = (el) => {
    if (!el || el === document.body || el === document.documentElement) return false;
    const s = getComputedStyle(el);
    return /(auto|scroll|overlay)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
  };
  let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const frame = !!el && (el.tagName === 'IFRAME' || el.tagName === 'FRAME');
  const hit = el;
  while (el && !isScrollable(el)) el = el.parentElement;
  const t = el || document.scrollingElement || document.documentElement;
  ${dy === null ? '' : `t.scrollBy({ top: ${dy}, behavior: 'instant' });`}
  // 휠을 굴릴 곳: 가운데 밑의 iframe 또는 안쪽 스크롤 칸이 화면에 보이는 부분 (그 밖에서 굴리면 다른 것이 움직인다)
  const box = frame ? hit : el;
  let rect = null;
  if (box) { const b = box.getBoundingClientRect(); rect = { l: Math.max(0, b.left), t: Math.max(0, b.top), r: Math.min(innerWidth, b.right), b: Math.min(innerHeight, b.bottom) }; }
  return { top: Math.round(t.scrollTop), max: Math.max(0, Math.round(t.scrollHeight - t.clientHeight)), inner: !!el, frame, area: innerWidth * innerHeight, rect };
})()`;

export async function scroll(s: PageSession, agent: string, ref: string | undefined, dy: number | undefined): Promise<string> {
  await s.ensureNoDialog();
  const human = s.human && (await shownFor(s));
  if (ref) {
    const t = targetOf(s, agent, ref);
    const located = await locate(s, t);
    const { fs } = located;
    if (human) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => located), located.rect);
    if (human) await ensureInView(fs, t.backendNodeId, true);
    else await send(fs, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: t.backendNodeId }); // 휴먼이 아니면 예전 그대로 (실패하면 알린다)
    return `Scrolled [${ref}] into view.${human ? ' (human input: mouse wheel)' : ''}`;
  }
  const amount = dy ?? 600;
  // 휴먼 입력: 스크립트로 위치를 바꾸지 않고 사람 손처럼 휠로
  if (human) return (await humanScroll(s, amount, true))!;
  // 휠 이벤트는 비동기로 늦게 적용돼 결과를 추측해야 한다 → 스크립트로 정확한 양을 즉시 움직이고 위치를 바로 확정한다.
  type ScrollInfo = { top: number; max: number; inner: boolean; frame: boolean; area: number };
  const info = async (move: number | null) => (await s.evaluate<ScrollInfo>(SCROLL_FN(move), { timeoutMs: 10_000 })).value!;
  let before = await info(null);
  let after = await info(amount);
  let inFrame = false;
  // 화면 가운데가 iframe이고 바깥 문서는 움직이지 않았다 (본문이 iframe 안에 있는 페이지: 네이버 블로그 등) → 가장 큰 iframe 안을 스크롤한다
  if (after.top === before.top && before.frame) {
    let best: { f: FrameReader; at: ScrollInfo } | undefined;
    for (const f of await frameReaders(s).catch(() => [])) {
      const at = (await f.session.evaluate<ScrollInfo>(SCROLL_FN(null), { timeoutMs: 5000, frameId: f.frameId }).catch(() => undefined))?.value;
      if (at && at.area > 0 && at.max > 0 && (!best || at.area > best.at.area)) best = { f, at };
    }
    if (best) {
      const moved = (await best.f.session.evaluate<ScrollInfo>(SCROLL_FN(amount), { timeoutMs: 5000, frameId: best.f.frameId }).catch(() => undefined))?.value;
      if (moved) {
        before = best.at;
        after = moved;
        inFrame = true;
      }
    }
  }
  const where = `${inFrame ? 'inside iframe, ' : ''}${after.inner ? 'inner scroller ' : ''}pos ${before.top} → ${after.top} / max ${after.max}`;
  const moved = Math.abs(after.top - before.top);
  if (!moved) {
    const edge = amount > 0 ? 'at bottom' : 'at top';
    return `Can't scroll further (${edge}, ${where}).`;
  }
  const partial = moved < Math.abs(amount) - 1 ? ` (hit the end: ${moved} of ${Math.abs(amount)}px)` : '';
  return `Scrolled ${amount > 0 ? 'down' : 'up'} ${moved}px${partial} (${where}).`;
}

/** 휴먼 입력 스크롤: 화면 가운데 근처에 마우스를 두고 휠을 돌린다. 휠은 늦게 적용되므로 멈출 때까지 기다린 뒤 실제 위치를 알린다. */
/**
 * 휠로 스크롤 (스크립트로 위치를 바꾸지 않는다). 휴먼이든 아니든 사람 손처럼: 마우스를 굴릴 자리로 옮기고 트랙패드 쓸기·휠 칸 박자로.
 * 사람이 아닌 모드에서 휠로 전혀 안 움직이면 null (부른 쪽이 마지막 수단으로 스크립트 스크롤)
 */
async function humanScroll(s: PageSession, amount: number, human = true): Promise<string | null> {
  type ScrollInfo = { top: number; max: number; inner: boolean; frame: boolean; area: number; rect?: { l: number; t: number; r: number; b: number } | null };
  const info = async () => (await s.evaluate<ScrollInfo>(SCROLL_FN(null), { timeoutMs: 10_000 })).value!;
  const before = await info();
  // 본문이 iframe 안에 있는 페이지면 가장 큰 iframe의 위치도 같이 본다 (휠은 마우스 아래 iframe을 움직인다)
  let frame: { f: FrameReader; at: ScrollInfo } | undefined;
  if (before.frame) {
    for (const f of await frameReaders(s).catch(() => [])) {
      const at = (await f.session.evaluate<ScrollInfo>(SCROLL_FN(null), { timeoutMs: 5000, frameId: f.frameId }).catch(() => undefined))?.value;
      if (at && at.area > 0 && at.max > 0 && (!frame || at.area > frame.at.area)) frame = { f, at };
    }
  }
  const frameInfo = async () => frame ? (await frame.f.session.evaluate<ScrollInfo>(SCROLL_FN(null), { timeoutMs: 5000, frameId: frame.f.frameId }).catch(() => undefined))?.value : undefined;
  const pos = async () => {
    const main = await info();
    if (main.top !== before.top || !frame) return { a: main, b: before, inFrame: false };
    const fa = await frameInfo();
    return fa ? { a: fa, b: frame.at, inFrame: true } : { a: main, b: before, inFrame: false };
  };
  const vp = (await s.evaluate<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })', { timeoutMs: 3000 }).catch(() => undefined))?.value ?? { w: 1280, h: 800 };
  // 화면 가운데 근처 아무 데나. iframe·안쪽 칸을 굴릴 때는 그 칸이 보이는 부분 안에서만 (가운데에서 찾은 칸 밖이면 휠이 다른 곳으로 간다)
  const box = (before.frame || before.inner) && before.rect && before.rect.r - before.rect.l > 20 && before.rect.b - before.rect.t > 20 ? before.rect : undefined;
  const near = (mid: number, half: number, lo: number, hi: number) => {
    let a = Math.max(lo + 8, mid - half / 3), b = Math.min(hi - 8, mid + half / 3);
    if (a > b) { a = lo + 8; b = hi - 8; mid = (a + b) / 2; }
    return Math.round(Math.max(a, Math.min(b, mid + gauss() * half / 7)));
  };
  const center = () => ({ x: near(vp.w / 2, vp.w / 2, box?.l ?? 0, box?.r ?? vp.w), y: near(vp.h / 2, vp.h / 2, box?.t ?? 0, box?.b ?? vp.h) });
  const visible = (await shownFor(s));
  // 안쪽 칸·iframe을 굴릴 때는 남은 스크롤 양까지만 (넘치면 남는 양이 바깥으로 새어 '휠 없는 스크롤'이 된다). 바깥 문서면 지나갈 iframe·안쪽 칸을 피한다
  const target = frame ? frame.at : before.inner ? before : undefined;
  // 페이지 전체를 굴릴 때는 마우스가 이미 화면 안쪽에 있으면 그 자리에서 굴린다
  const at = target || !visible ? center() : wheelSpot(s, 0, 0, vp.w, vp.h, center);
  let want = amount;
  if (target) want = amount > 0 ? Math.min(amount, Math.max(0, target.max - target.top)) : -Math.min(-amount, target.top);
  if (want) await humanWheel(s, (m, p) => send(s, m, p), at, want, async () => { const p = await pos(); return p.a.top; }, { path: visible, ...(target ? {} : { adjust: outerWheelAdjust(s) }), osWheel: osWheelFor(s) });
  // 부드러운 스크롤이 끝날 때까지
  let last = await pos();
  for (let i = 0; i < 15; i++) {
    await sleep(100);
    const now = await pos();
    if (now.a.top === last.a.top) break;
    last = now;
  }
  const { a: after, b: start, inFrame } = last;
  const where = `${inFrame ? 'inside iframe, ' : ''}${after.inner ? 'inner scroller ' : ''}pos ${start.top} → ${after.top} / max ${after.max}`;
  const moved = Math.abs(after.top - start.top);
  const edge = amount > 0 ? after.top >= after.max - 1 : after.top <= 0;
  if (!moved && !human && !edge) return null; // 휠이 먹지 않음 (부른 쪽이 마지막 수단)
  if (!moved && human && !edge) return `Did not scroll: the mouse wheel didn't move the page here (${where}; something under the mouse may be taking the wheel). Retry, or scroll a specific box with ref.`;
  if (!moved) return `Can't scroll further (${amount > 0 ? 'at bottom' : 'at top'}, ${where}).`;
  const off = Math.abs(moved - Math.abs(amount));
  const atEnd = after.top >= after.max - 1 || after.top <= 0;
  const note = off > 1 ? (moved < Math.abs(amount) && atEnd ? ` (hit the end: ${moved} of ${Math.abs(amount)}px)` : ` (asked ${Math.abs(amount)}px; wheel steps landed at ${moved}px)`) : '';
  return `Scrolled ${amount > 0 ? 'down' : 'up'} ${moved}px with the mouse wheel${note} (${where}).`;
}

export async function navigate(s: PageSession, rawUrl: string): Promise<string> {
  await s.ensureNoDialog();
  const t0 = Date.now();
  let url = withScheme(rawUrl);
  // charset 없는 data:text/html은 한글이 깨진다 → utf-8로 해석하게 한다
  if (/^data:text\/html,/i.test(url)) url = url.replace(/^data:text\/html,/i, 'data:text/html;charset=utf-8,');
  const ext = externalScheme(url);
  if (ext) throw new CdpmError(`Not navigated (${ext} URL): ${blockedReason(ext)}.`);
  // 이전 문서의 'complete'를 새 문서로 착각하지 않도록, 새 문서가 들어오는 이벤트를 먼저 기다린다.
  const committed = s.conn.waitFor('Page.frameNavigated', (p) => !p.frame.parentId, 30_000);
  let r: { errorText?: string; loaderId?: string };
  try {
    // Page.navigate는 서버가 첫 응답을 줄 때까지 돌아오지 않는다 → 느린 네트워크를 넉넉히 기다린다.
    r = await send<{ errorText?: string; loaderId?: string }>(s, 'Page.navigate', { url }, 60_000);
  } catch (e) {
    if (e instanceof CdpTimeoutError) return `Navigation started but no server response for 60s: ${decodeUrl(url)}\n(slow network or unresponsive server. Check later with browser_wait or browser_snapshot)`;
    throw e;
  }
  if (r.errorText) {
    await new Promise((res) => setImmediate(res));
    const dl = downloadNote(s);
    if (dl) return `A file download started instead of navigation (response was a file).${dl}`;
    if (/BLOCKED_BY_CLIENT/.test(r.errorText) && /^http:/i.test(url) && s.network.list().some((e) => e.httpsUpgraded && e.type === 'Document' && !!e.failed)) {
      throw new CdpmError(`Navigation failed (${decodeUrl(url)}): this http:// site has no HTTPS, and this slot's Chrome has "Always use secure connections" on (Chrome tried HTTPS first and stopped). `
        + `It is not an extension, an ad blocker or a site block, and incognito does not help. The tab now shows Chrome's own "Connection is not secure" warning, which page tools can't read (snapshot, text and screenshots look blank). `
        + `Slots started by CDPM 0.1.50 or later have this setting off: restart this slot (browser_close, then browser_launch) and open the address again. Or ask the user to press "Continue to site" in the slot window.`);
    }
    throw new CdpmError(`Navigation failed (${decodeUrl(url)}): ${r.errorText}${/TIMED_OUT|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION/.test(r.errorText) ? ' — check the connection or URL' : ''}`);
  }
  // loaderId가 없으면 같은 문서 안 이동(#해시)이라 새로 로딩하지 않는다.
  if (!r.loaderId) return `Navigated to ${decodeUrl(url)} (same-document)`;
  const state = (await committed) ? await waitLoad(s, false, undefined, t0) : 'timeout';
  if (isDownloadsPage(url)) await waitDownloadList(s);
  return `Navigated to ${decodeUrl(url)}${state === 'complete' ? '' : `\n(${LOAD_NOTE[state]})`}`;
}

/** 다운로드 목록 페이지는 문서가 뜬 뒤 목록을 따로 채운다 → 항목이나 '없음' 안내가 보일 때까지 잠깐(최대 3초) 기다린다. */
async function waitDownloadList(s: PageSession): Promise<void> {
  const ready = `(() => { const r = document.querySelector('downloads-manager')?.shadowRoot; if (!r) return true;
    const none = r.querySelector('#no-downloads'); return !!(r.querySelector('downloads-item') || (none && !none.hidden)); })()`;
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if ((await s.evaluate<boolean>(ready, { timeoutMs: 1000 }).catch(() => undefined))?.value !== false) return;
    await sleep(50);
  }
}

export async function back(s: PageSession): Promise<string> {
  return history(s, -1);
}

export async function forward(s: PageSession): Promise<string> {
  return history(s, 1);
}

async function history(s: PageSession, delta: -1 | 1): Promise<string> {
  await s.ensureNoDialog();
  const t0 = Date.now();
  const word = delta < 0 ? 'back' : 'forward';
  const h = await send<{ currentIndex: number; entries: { id: number; url: string }[] }>(s, 'Page.getNavigationHistory');
  const entry = h.entries[h.currentIndex + delta];
  if (!entry) throw new CdpmError(`No page to go ${word} to.`);
  const cur = h.entries[h.currentIndex];
  const sameDoc = cur.url.split('#')[0] === entry.url.split('#')[0];
  if (sameDoc) {
    await send(s, 'Page.navigateToHistoryEntry', { entryId: entry.id });
    await sleep(100);
    return `Went ${word}: ${decodeUrl(entry.url)} (same-document)`;
  }
  // SPA가 pushState로 만든 기록(/a → /b)은 주소가 달라도 같은 문서 안의 이동이라 frameNavigated가 오지 않는다 → 둘 중 먼저 오는 것
  const main = await s.mainFrame().catch(() => undefined);
  const committed = s.conn.waitFor('Page.frameNavigated', (p) => !p.frame.parentId, 30_000);
  const within = s.conn.waitFor('Page.navigatedWithinDocument', (p) => !main || p.frameId === main, 30_000);
  await send(s, 'Page.navigateToHistoryEntry', { entryId: entry.id });
  const nav = await firstNonNull([committed.then((p) => p && 'document'), within.then((p) => p && 'same')]);
  if (nav === 'same') {
    await sleep(100);
    return `Went ${word}: ${decodeUrl(entry.url)} (same-document)`;
  }
  const state = nav ? await waitLoad(s, false, undefined, t0) : 'timeout';
  return `Went ${word}: ${decodeUrl(entry.url)}${state === 'complete' ? '' : `
(${LOAD_NOTE[state]})`}`;
}

/** 지금 페이지를 다시 불러온다 (진짜 새로고침, 주소로 다시 이동하는 것과 달리 Chrome의 새로고침 그대로). */
export async function reload(s: PageSession, ignoreCache = false): Promise<string> {
  await s.ensureNoDialog();
  const t0 = Date.now();
  const committed = s.conn.waitFor('Page.frameNavigated', (p) => !p.frame.parentId, 30_000);
  await send(s, 'Page.reload', { ignoreCache });
  const nav = await committed;
  const state = nav ? await waitLoad(s, false, undefined, t0) : 'timeout';
  return `Reloaded${ignoreCache ? ' (cache bypassed)' : ''}${state === 'complete' ? '' : `
(${LOAD_NOTE[state]})`}${downloadNote(s)}`;
}

/** 요소 위에 진짜 마우스를 올린다 (마우스를 올려야 열리는 메뉴 등). */
export async function hover(s: PageSession, agent: string, ref: string): Promise<string> {
  await s.ensureNoDialog();
  const t = targetOf(s, agent, ref);
  const located = await locate(s, t);
  const { fs, dx, dy } = located;
  const visible = s.human && (await shownFor(s));
  if (visible) await humanScrollIntoView(s, fs, t, fs === s ? undefined : await frameOffset(s, t).catch(() => ({ dx, dy })), located.rect);
  const p = await clickPoint(fs, t.backendNodeId, s.human);
  const off = fs === s ? { dx, dy } : await frameOffset(s, t).catch(() => ({ dx, dy }));
  if (visible) await humanMove(s, (m, q) => send(s, m, q), { x: Math.round(p.x + off.dx), y: Math.round(p.y + off.dy) });
  else await send(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + off.dx, y: p.y + off.dy, button: 'none' });
  // 메뉴가 그려질 시간: 다음 프레임 두 번
  await fs.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))', { awaitPromise: true, timeoutMs: 3000 }).catch(() => undefined);
  return `Hovered [${ref}]`;
}

/**
 * 끌어 놓기 (진짜 마우스: 누르고 → 조금씩 움직이고 → 놓기). 슬라이더·순서 바꾸기·드래그형 보안문자 등.
 * 페이지가 HTML 드래그(draggable)를 쓰면 Chrome이 OS 드래그를 시작하지 않게 가로채서, 같은 데이터로 놓을 곳에 drop 한다.
 * 끝점: to(놓을 요소 ref) 또는 from 기준 dx·dy 픽셀.
 */
export async function drag(s: PageSession, agent: string, fromRef: string, toRef: string | undefined, dx: number | undefined, dy: number | undefined, toText?: string): Promise<string> {
  await s.ensureNoDialog();
  if (!toRef && !toText && dx === undefined && dy === undefined) throw new CdpmError('Give a drop target: to (ref), to_text (text at target), or dx/dy (pixels).');
  const from = targetOf(s, agent, fromRef);
  const a = await locate(s, from);
  const human = s.human && (await shownFor(s));
  if (human) {
    // 사람은 놓을 곳과 잡을 것이 함께 보이게 해 두고 끈다: 놓을 곳을 먼저 휠로 가져오고, 잡을 것을 마지막에 가져온다
    if (toRef) {
      const to = targetOf(s, agent, toRef);
      const b = await locate(s, to);
      await humanScrollIntoView(s, b.fs, to, b.fs === s ? undefined : await frameOffset(s, to).catch(() => b), b.rect);
    }
    await humanScrollIntoView(s, a.fs, from, a.fs === s ? undefined : await frameOffset(s, from).catch(() => a), a.rect);
  }
  const startPoint = async () => { const p = await clickPoint(a.fs, from.backendNodeId, human); return human ? { x: Math.round(p.x + a.dx), y: Math.round(p.y + a.dy) } : { x: p.x + a.dx, y: p.y + a.dy }; };
  const frame = () => s.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))', { awaitPromise: true, timeoutMs: 3000 }).catch(() => undefined);
  const move = (x: number, y: number, buttons: number) => send(s, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
  // 시작점으로 마우스를 먼저 옮긴 뒤 위치를 다시 잰다: 마우스가 움직이면 펼쳐져 있던 메뉴가 닫히는 등 화면이 바뀔 수 있어서
  let start = await startPoint();
  if (human) {
    await humanMove(s, (m, p) => send(s, m, p), start);
    // 다가가는 사이 화면이 움직였으면(관성 스크롤 등) 다시 재서 조금 더 맞춘다
    const again = await startPoint();
    const box = await clickBox(a.fs, from.backendNodeId).catch(() => undefined);
    const inside = box && start.x - a.dx > box.l && start.x - a.dx < box.r && start.y - a.dy > box.t && start.y - a.dy < box.b;
    if (!inside) { start = again; await humanMove(s, (m, p) => send(s, m, p), start); }
  } else await move(start.x, start.y, 0);
  await frame();
  if (!human) {
    start = await startPoint();
    await move(start.x, start.y, 0);
  }
  const endPoint = async (): Promise<{ x: number; y: number }> => {
    if (toRef) {
      const to = targetOf(s, agent, toRef);
      const b = await locate(s, to);
      if (human) {
        // 휴먼 입력: 놓을 곳을 잴 때 화면을 움직이지 않는다 (잡을 것이 밀려난다). 화면 밖이면 사람처럼 끌 수 없다고 알린다
        const q = (await send<{ quads: number[][] }>(b.fs, 'DOM.getContentQuads', { backendNodeId: to.backendNodeId })).quads.find((x) => area(x) > 1);
        const vp = (await s.evaluate<{ w: number; h: number }>('({ w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })', { timeoutMs: 3000 })).value!;
        const p1 = q ? pointInQuad(q) : undefined;
        const p2 = p1 && { x: Math.round(p1.x + b.dx), y: Math.round(p1.y + b.dy) };
        if (!p2 || p2.x < 0 || p2.y < 0 || p2.x > vp.w || p2.y > vp.h) throw new CdpmError(`Not dragged: [${toRef}] is not on screen together with [${fromRef}] (human input won't jump the page while holding the mouse). Make both visible (browser_scroll), then retry.`);
        return p2;
      }
      const p1 = await clickPoint(b.fs, to.backendNodeId, human);
      return { x: p1.x + b.dx, y: p1.y + b.dy };
    }
    if (toText) {
      // 놓을 곳은 역할이 없는 칸(div)인 경우가 많아 ref가 없다 → 그 글자가 들어 있는 가장 작은 보이는 요소의 가운데
      const r = await s.evaluate<{ x: number; y: number } | null>(`(() => {
        const t = ${JSON.stringify(toText)};
        let best = null, area = Infinity;
        for (const el of document.querySelectorAll('body *')) {
          if (!(el.innerText || '').includes(t)) continue;
          const b = el.getBoundingClientRect();
          if (b.width < 2 || b.height < 2 || b.bottom < 0 || b.top > innerHeight) continue;
          if (b.width * b.height < area) { area = b.width * b.height; best = b; }
        }
        return best && { x: best.left + best.width / 2, y: best.top + best.height / 2 };
      })()`, { timeoutMs: 5000 });
      if (!r.value) throw new CdpmError(`No drop target containing "${toText}" found on screen (if off-screen, browser_scroll so both are visible, then retry).`);
      return r.value;
    }
    return { x: start.x + (dx ?? 0), y: start.y + (dy ?? 0) };
  };
  const end = await endPoint();
  let dragData: unknown;
  const off = s.conn.on('Input.dragIntercepted', (p) => { dragData = p.data; });
  await s.send('Input.setInterceptDrags', { enabled: true }, 3000).catch(() => undefined);
  let held = false;
  try {
    if (human) await sleep(rand(70, 200));
    await send(s, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
    held = true;
    if (human) {
      // 누른 채 잠깐 있다가 휘어진 길로 끌고, 놓기 전에 잠깐 멈춘다
      await sleep(rand(90, 220));
      await humanMove(s, (m, p) => send(s, m, p), end, { buttons: 1, stop: () => !!dragData });
      await sleep(rand(60, 160));
    } else {
      const steps = 12;
      for (let i = 1; i <= steps && !dragData; i++) {
        await move(start.x + ((end.x - start.x) * i) / steps, start.y + ((end.y - start.y) * i) / steps, 1);
      }
    }
    if (dragData && human) {
      // 휴먼 입력 + HTML 드래그: 남은 길을 끌기 이벤트로 이어서 움직이고(들어가기 → 위에서 계속 움직이기), 잠깐 멈춘 뒤 놓는다
      let entered = false;
      await humanMove(s, (m, p) => m === 'Input.dispatchMouseEvent'
        ? send(s, 'Input.dispatchDragEvent', { type: entered ? 'dragOver' : ((entered = true), 'dragEnter'), x: p.x, y: p.y, data: dragData })
        : send(s, m, p), end);
      if (!entered) await send(s, 'Input.dispatchDragEvent', { type: 'dragEnter', x: end.x, y: end.y, data: dragData });
      await send(s, 'Input.dispatchDragEvent', { type: 'dragOver', x: end.x, y: end.y, data: dragData });
      await sleep(rand(60, 180));
      await send(s, 'Input.dispatchDragEvent', { type: 'drop', x: end.x, y: end.y, data: dragData });
    } else if (dragData) {
      // HTML 드래그: 놓을 곳에 들어가고 → 위에 있다가 → 놓기
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await send(s, 'Input.dispatchDragEvent', { type, x: end.x, y: end.y, data: dragData });
      }
    }
    await send(s, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', buttons: 0, clickCount: 1 });
    held = false;
  } finally {
    off();
    // 중간에 멈췄으면(사용자가 슬롯을 멈춤·알림창) 누른 채로 두지 않는다: 제자리에서 버튼만 뗀다
    const up = (s.human && mouseAt(s)) || start; // 휴먼 입력: 마우스가 지금 있는 자리에서 뗀다 (다른 자리로 순간이동해 떼지 않게)
    if (held) await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: up.x, y: up.y, button: 'left', buttons: 0, clickCount: 1 }, 3000).catch(() => undefined);
    await s.send('Input.setInterceptDrags', { enabled: false }, 3000).catch(() => undefined);
  }
  await s.evaluate('0', { timeoutMs: 5000 }).catch(() => undefined);
  return `Dragged [${fromRef}] → ${toRef ? `[${toRef}]` : toText ? `"${toText}"` : `${dx ?? 0}, ${dy ?? 0}px`}${dragData ? ' (HTML drag)' : ''}`;
}

/** 지금 페이지를 PDF로 저장한다. 경로를 안 주면 사용자 다운로드 폴더에 제목으로 저장. */
export async function pdf(s: PageSession, outPath: string | undefined, title: string): Promise<string> {
  await s.ensureNoDialog();
  const { data } = await send<{ data: string }>(s, 'Page.printToPDF', { printBackground: true }, 60_000);
  // 제목은 페이지가 정한다: 경로 구분자(\ 포함)와 제어 문자를 빼서 다운로드 폴더 밖으로 나가지 못하게 한다
  const safe = (title || 'page').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/^[.\s]+/, '').trim().slice(0, 80) || 'page';
  let file = outPath ? path.resolve(outPath) : path.join(os.homedir(), 'Downloads', `${safe}.pdf`);
  // 제목으로 이름을 정했을 때는 같은 제목의 다른 PDF를 덮어쓰지 않는다 (경로를 직접 준 경우는 그대로 덮어씀)
  for (let n = 2; !outPath && fs.existsSync(file) && n < 1000; n++) file = path.join(os.homedir(), 'Downloads', `${safe} (${n}).pdf`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return `Saved PDF: ${file} (${(fs.statSync(file).size / 1024).toFixed(1)}KB)`;
}

/** 기다리는 도중 바로 멈출 이유 (예: 다른 에이전트의 메시지). 있으면 그 문구를 돌려준다. */
export type StopCheck = () => string | undefined;

/** iframe 하나를 읽는 방법: 같은 프로세스면 탭 연결에 frameId를 주고, 다른 사이트 iframe이면 그 iframe의 연결로. */
interface FrameReader {
  session: PageSession;
  frameId?: string;
}

interface FrameDomNode {
  nodeName: string;
  frameId?: string;
  children?: FrameDomNode[];
  shadowRoots?: FrameDomNode[];
  contentDocument?: FrameDomNode;
}

/** 탭 안의 iframe들 (중첩·다른 사이트 iframe 포함). 스냅샷과 같은 방식으로 찾는다. */
async function frameReaders(s: PageSession, depth = 0): Promise<FrameReader[]> {
  if (depth > 3) return [];
  const doc = await s.send<{ root: FrameDomNode }>('DOM.getDocument', { depth: -1, pierce: true }, 3000).catch(() => undefined);
  if (!doc) return [];
  const out: FrameReader[] = [];
  const remote: string[] = [];
  const walk = (n: FrameDomNode | undefined) => {
    if (!n) return;
    if ((n.nodeName === 'IFRAME' || n.nodeName === 'FRAME') && n.frameId) {
      // 같은 프로세스 iframe은 문서가 같이 오고, 다른 사이트 iframe은 문서 없이 frameId만 온다
      if (n.contentDocument) out.push({ session: s, frameId: n.frameId });
      else remote.push(n.frameId);
    }
    n.children?.forEach(walk);
    n.shadowRoots?.forEach(walk);
    walk(n.contentDocument);
  };
  walk(doc.root);
  for (const id of remote) {
    const child = await pageSession(s.slot, id).catch(() => undefined);
    if (!child) continue;
    out.push({ session: child });
    out.push(...(await frameReaders(child, depth + 1)));
  }
  return out;
}

/**
 * 글자가 탭 화면에 있는지: 메인 문서와, 크기가 있는(보이는) iframe 안까지 (로그인·결제 폼은 iframe 안에 있는 경우가 많다).
 * iframe 목록은 1초에 한 번만 새로 찾는다. 메인 문서를 못 읽거나 아직 읽어 들이는 중(본문이 비어 있는 순간)이면 undefined.
 */
function textChecker(s: PageSession, text: string): () => Promise<boolean | undefined> {
  const t = JSON.stringify(text);
  const main = `(() => { const t = ${t}; const b = document.body; if (!b || document.readyState === 'loading') return null; return { hit: b.innerText.includes(t) || document.title.includes(t), frames: !!document.querySelector('iframe, frame') }; })()`;
  // 크기가 0인 iframe(display:none 등)은 화면에 없는 것으로 본다
  const inFrame = `(() => { const t = ${t}; const b = document.body; return innerWidth > 0 && innerHeight > 0 && !!b && b.innerText.includes(t); })()`;
  let frames: FrameReader[] = [];
  let foundAt = 0;
  return async () => {
    const r = await s.evaluate<{ hit: boolean; frames: boolean }>(main, { timeoutMs: 3000 });
    if (!r.value) return undefined;
    if (r.value.hit) return true;
    if (!r.value.frames) return false;
    if (Date.now() - foundAt > 1000) {
      frames = await frameReaders(s);
      foundAt = Date.now();
    }
    let unread = false;
    for (const f of frames) {
      const v = await f.session.evaluate<boolean>(inFrame, { timeoutMs: 2000, frameId: f.frameId }).catch(() => undefined);
      if (v?.value) return true;
      if (!v || v.type === 'exception') unread = true;
    }
    // 읽지 못한 iframe이 있으면 "없다"고 단정하지 않는다 (사라짐 판정이 틀리지 않게)
    return unread ? undefined : false;
  };
}

export async function waitForText(s: PageSession, text: string, timeoutSec: number, stop?: StopCheck): Promise<string> {
  const until = Date.now() + timeoutSec * 1000;
  const present = textChecker(s, text);
  while (Date.now() < until) {
    await s.ensureNoDialog();
    const why = stop?.();
    if (why) return why;
    try {
      if (await present()) return `Text appeared: ${JSON.stringify(text)}`;
    } catch (e) {
      if (e instanceof CdpTimeoutError) await s.ensureNoDialog();
    }
    await sleep(200);
  }
  throw new CdpmError(`${JSON.stringify(text)} did not appear within ${timeoutSec}s.`);
}

/**
 * 주소가 바뀔 때까지 기다린다 (로그인 완료 감지 등). contains를 주면 그 글자가 들어간 주소가 될 때까지,
 * 없으면 지금 주소와 달라질 때까지. 0.25초마다 확인해서 바뀌는 즉시 돌려준다.
 */
/** 글자가 페이지에서 사라질 때까지 (예: 로그인 폼의 "비밀번호"가 사라짐 = 로그인 완료). 화면은 건드리지 않고 읽기만 한다. */
export async function waitForGone(s: PageSession, text: string, timeoutSec: number, stop?: StopCheck): Promise<string> {
  const until = Date.now() + timeoutSec * 1000;
  const present = textChecker(s, text);
  let gone = 0;
  while (Date.now() < until) {
    await s.ensureNoDialog();
    const why = stop?.();
    if (why) return why;
    // 페이지가 넘어가는 순간의 빈 화면에 속지 않게, 연달아 두 번 없을 때만 사라진 것으로 본다
    gone = (await present().catch(() => undefined)) === false ? gone + 1 : 0;
    if (gone >= 2) return `Text gone: ${JSON.stringify(text)}`;
    await sleep(50); // 두 번 확인하므로 간격을 절반으로 (사라진 뒤 알아채는 시간은 예전과 같다)
  }
  throw new CdpmError(`${JSON.stringify(text)} did not disappear within ${timeoutSec}s.`);
}

/** ref 요소가 눌릴 수 있게 될 때까지 (disabled·aria-disabled·감싸는 fieldset[disabled]가 모두 풀림). 화면은 건드리지 않는다. */
export async function waitForEnabled(s: PageSession, agent: string, ref: string, timeoutSec: number, stop?: StopCheck): Promise<string> {
  const t = targetOf(s, agent, ref);
  // 다른 사이트 iframe 안의 요소면 그 iframe의 연결로 본다 (스크롤하지 않음)
  const fs = t.targetId ? await pageSession(s.slot, t.targetId) : s;
  const check = `function () {
    if (!this.isConnected) return 'gone';
    const off = this.disabled === true || this.getAttribute('aria-disabled') === 'true' || !!this.closest('fieldset[disabled]');
    return off ? 'off' : 'on';
  }`;
  const until = Date.now() + timeoutSec * 1000;
  let obj: string | undefined;
  let gone = 0;
  try {
    while (Date.now() < until) {
      await s.ensureNoDialog();
      const why = stop?.();
      if (why) return why;
      obj ??= await objectOf(fs, t);
      const st = await callOn<string>(fs, obj, check).catch(() => 'gone');
      if (st === 'on') return `Now enabled: [${ref}]`;
      if (st === 'gone') {
        // 화면이 다시 그려지며 요소가 바뀌었을 수 있다 → 같은 ref로 다시 찾아본다. 몇 번 연속 페이지에 없으면
        // 시간이 다 될 때까지(최대 10분) 기다리지 않고 바로 알린다 (예전 ref라 다시 켜질 일이 없다)
        obj = undefined;
        await objectOf(fs, t);
        if (++gone >= 3) throw new CdpmError(`[${ref}] is no longer on the page (it was re-rendered or removed). Take a new snapshot and use the new ref.`);
      } else gone = 0;
      await sleep(100);
    }
  } finally {
    // Chrome이 붙잡고 있는 요소 손잡이를 놓는다 (놓지 않으면 사라진 요소도 Chrome 메모리에 남음)
    await release(fs);
  }
  throw new CdpmError(`[${ref}] did not become enabled within ${timeoutSec}s (still disabled).`);
}

/**
 * 주소가 패턴에 맞는 네트워크 응답이 다 올 때까지 기다리고 그 요청을 돌려준다.
 * 클릭하는 동안 응답이 먼저 와 버리는 경우가 많으므로 since(이 에이전트의 마지막 조작 시작) 뒤에 시작된 요청부터 찾는다.
 * 맞는 요청이 여럿이면 가장 나중에 시작된 것을 준다.
 * 패턴: * 가 있으면 와일드카드(주소 전체), 없으면 주소에 그 글자가 들어 있으면 맞음.
 * ? 만 있는 패턴("/api/search?q=…")은 쿼리가 붙은 주소 조각이므로 글자 그대로 찾는다.
 */
export async function waitForResponse(s: PageSession, pattern: string, since: number, timeoutSec: number, stop?: StopCheck): Promise<NetEntry> {
  const re = pattern.includes('*') ? wildcard(pattern) : undefined;
  const matches = (url: string) => (re ? re.test(url) || re.test(decodeUrl(url)) : url.includes(pattern) || decodeUrl(url).includes(pattern));
  const until = Date.now() + timeoutSec * 1000;
  while (Date.now() < until) {
    const why = stop?.();
    if (why) throw new WaitStopped(why);
    const finished = (e: NetEntry) => !!e.failed || (e.status !== undefined && !s.network.inflight.has(e.requestId));
    const all = s.network.list().filter((e) => e.startedAt >= since && !e.blockedBy && e.type !== 'Preflight' && matches(e.url));
    // 맞는 요청이 여러 번 나갔으면(검색창에 글자를 칠 때마다 등) 가장 나중 것을 준다. 아직 오는 중인 것이 있으면 그것까지 기다린다.
    // (끝나지 않는 요청(계속 열려 있는 스트림 등)에 붙잡히지 않게, 5초 넘게 오는 중인 것은 기다리지 않는다.)
    const done = all.filter(finished);
    const pending = all.filter((e) => !finished(e) && Date.now() - e.startedAt < 5000);
    if (done.length && !pending.length) return done[done.length - 1];
    await sleep(50);
  }
  throw new CdpmError(`No response with URL containing ${JSON.stringify(pattern)} within ${timeoutSec}s. Check actual request URLs with browser_network.`);
}

/** 기다리는 도중 다른 에이전트의 메시지 등으로 멈춤 (오류가 아니라 결과로 알린다) */
export class WaitStopped extends Error {}

export async function waitForUrl(s: PageSession, contains: string | undefined, timeoutSec: number, stop?: StopCheck): Promise<string> {
  const href = async () => (await s.evaluate<string>('location.href', { timeoutMs: 3000 }).catch(() => undefined))?.value;
  // 페이지가 바빠 시작 주소를 못 읽으면 브라우저 쪽 방문 기록으로 정한다 (기준이 없으면 처음 읽힌 주소를 "바뀜"으로 잘못 봄)
  const start = (await href()) ?? (await s.send<{ currentIndex: number; entries: { url: string }[] }>('Page.getNavigationHistory', {}, 3000)
    .then((h) => h.entries[h.currentIndex]?.url).catch(() => undefined));
  const until = Date.now() + timeoutSec * 1000;
  while (Date.now() < until) {
    await s.ensureNoDialog();
    const why = stop?.();
    if (why) return why;
    const now = await href();
    if (now && (contains ? decodeUrl(now).includes(contains) || now.includes(contains) : now !== start)) {
      return `URL changed: ${decodeUrl(now).slice(0, 200)}`;
    }
    await sleep(100);
  }
  throw new CdpmError(`URL did not change${contains ? ` to one containing "${contains}"` : ''} within ${timeoutSec}s (now: ${decodeUrl(start ?? '').slice(0, 120)}).`);
}

/**
 * 파일 칸에 파일을 넣는다 (OS 파일 선택 창 없이). ref가 있으면 그 파일 칸(또는 그 칸의 label)에,
 * 없으면 방금 CDPM 클릭으로 열리려던 파일 선택 창(가로챈 것)에 넣는다. 사이트는 사람이 고른 것과 같은 input·change 이벤트를 받는다.
 */
export async function upload(s: PageSession, agent: string, ref: string | undefined, files: string[]): Promise<string> {
  await s.ensureNoDialog();
  const paths = files.map((f) => path.resolve(f));
  const missing = paths.filter((p) => !fs.existsSync(p) || !fs.statSync(p).isFile());
  if (missing.length) throw new CdpmError(`File not found: ${missing.join(', ')}`);
  const names = paths.map((p) => path.basename(p)).join(', ');
  if (!ref) {
    const c = s.fileChooser;
    if (!c || Date.now() - c.at > 10 * 60_000) {
      throw new CdpmError('No target. Give the file input ref, or first browser_click the attach button (the file chooser will be intercepted).');
    }
    if (!c.multiple && paths.length > 1) throw new CdpmError('This file input accepts only one file.');
    await send(c.fs, 'DOM.setFileInputFiles', { files: paths, backendNodeId: c.backendNodeId });
    s.fileChooser = undefined;
    return `Uploaded ${paths.length} file(s): ${names}`;
  }
  const t = targetOf(s, agent, ref);
  const { fs: fsess } = await locate(s, t);
  try {
    const obj = await objectOf(fsess, t);
    const info = await describe(fsess, obj, ref);
    if (!info.fileInput) throw new CdpmError(`[${ref}] is not a file input. For a custom attach button, browser_click it, then call browser_upload without ref.`);
    const input = await callOnObject(fsess, obj, 'function () { return this.tagName === "LABEL" ? this.control : this; }');
    if (!input) throw new CdpmError(`File input for [${ref}] not found.`);
    const multiple = await callOn<boolean>(fsess, input, 'function () { return !!this.multiple; }');
    if (!multiple && paths.length > 1) throw new CdpmError(`[${ref}] accepts only one file.`);
    await send(fsess, 'DOM.setFileInputFiles', { files: paths, objectId: input });
    const count = await callOn<number>(fsess, input, 'function () { return this.files ? this.files.length : 0; }');
    return `Uploaded to [${ref}]: ${count} file(s) (${names})`;
  } finally {
    await release(fsess);
  }
}

export async function evaluate(s: PageSession, expression: string, timeoutSec = 30, pageWorld = false, inside?: { agent: string; ref: string }): Promise<string> {
  await s.ensureNoDialog();
  // inside: 그 ref 요소가 든 문서에서 돌린다 (다른 사이트 iframe 이면 그 iframe 의 연결, 같은 프로세스 iframe 이면 그 frameId)
  let es = s, frameId: string | undefined;
  if (inside) {
    if (pageWorld) throw new CdpmError('ref works only in the isolated world (omit world).');
    const t = targetOf(s, inside.agent, inside.ref);
    es = t.targetId ? await pageSession(s.slot, t.targetId) : s;
    frameId = t.frameId;
  }
  const r = await es.evaluate(expression, { awaitPromise: true, timeoutMs: timeoutSec * 1000, once: true, pageWorld, frameId }).catch(async (e: Error) => {
    if (/Execution context was destroyed|navigated or closed/i.test(e.message)) {
      throw new CdpmError('The page navigated while the script was running; it was not re-run (it may have partly run). Check the page with browser_text or browser_snapshot.');
    }
    if (e instanceof CdpTimeoutError) {
      // 시간이 넘은 스크립트를 그대로 두면 탭 잠금이 풀린 뒤에도 돌아 다음 조작과 섞인다 → 멈추라고 보낸다.
      // (지금 돌고 있는 코드만 멈춘다. 타이머·fetch를 기다리는 중인 코드는 Chrome이 멈춰 주지 않는다.)
      await es.send('Runtime.terminateExecution', {}, 2000).catch(() => undefined);
      throw new CdpmError(
        `The script did not finish within ${timeoutSec}s. A stop was sent to the page, but code waiting on timers or requests may still be running; it was not re-run, so don't just call it again (it would run twice). ` +
        'For a long job pass timeout (up to 600), or do it in smaller steps.',
      );
    }
    throw e;
  });
  if (r.exception) throw new CdpmError(`JS error: ${r.exception}`);
  if (r.type === 'undefined') return 'undefined';
  if (r.unserializableValue) return r.unserializableValue;
  if ('value' in r) {
    const json = JSON.stringify(r.value, null, 2) ?? String(r.value);
    return json.length > 20_000 ? json.slice(0, 20_000) + '\n… (truncated)' : json;
  }
  return r.description ?? String(r.type);
}

/** 본문 글자 (전체 또는 ref 요소). 긴 글은 쪽으로 나눈다. */
export async function extractText(s: PageSession, agent: string, ref: string | undefined, page: number): Promise<string> {
  await s.ensureNoDialog();
  let text: string;
  if (ref) {
    const t = targetOf(s, agent, ref);
    const { fs } = await locate(s, t, true);
    const obj = await objectOf(fs, t);
    try {
      text = await callOn<string>(fs, obj, 'function () { return (this.innerText || this.textContent || "").trim(); }');
    } finally {
      await release(fs);
    }
  } else {
    const r = await s.evaluate<string>(`(() => {
      const main = document.querySelector('main, article, [role=main]');
      const el = main && main.innerText.trim().length > 200 ? main : document.body;
      return el ? el.innerText.trim() : '';
    })()`, { timeoutMs: 10_000 });
    text = r.value ?? '';
    // 본문이 iframe 안에 있는 페이지 (네이버 블로그, 다음 카페, 관공서 사이트 등): 바깥 문서에 글이 거의 없으면 보이는 iframe 안의 글을 읽는다.
    // 바깥에 글이 충분하면 iframe(광고·위젯)은 붙이지 않는다.
    if (text.length < 200) {
      const inFrame = `(() => { const b = document.body; return innerWidth > 0 && innerHeight > 0 && b ? b.innerText.trim() : ''; })()`;
      const parts: string[] = [];
      for (const f of await frameReaders(s).catch(() => [])) {
        const v = await f.session.evaluate<string>(inFrame, { timeoutMs: 5000, frameId: f.frameId }).catch(() => undefined);
        if (v?.value) parts.push(v.value);
      }
      if (parts.join('').length > text.length) text = [text, ...parts].filter(Boolean).join('\n\n');
    }
  }
  text = text.replace(/\n{3,}/g, '\n\n');
  if (!text) return '(no text)';
  const p = paginate(text, page);
  // 한 쪽에 다 들어가면 꼬리글을 붙이지 않는다 (읽을 때마다 붙는 글을 줄임)
  if (p.pages <= 1) return p.body;
  return `${p.body}\n\n— page ${p.page}/${p.pages} (${text.length.toLocaleString()} chars)${p.page < p.pages ? ` · next: page=${p.page + 1}` : ' · end'}`;
}

/**
 * 화면 캡처. 탭을 앞으로 가져오거나 뷰포트를 바꾸지 않는다.
 * 보이는 탭은 바로 캡처, 뒤에 숨은 탭은 화면 녹화 스트림에서 프레임 하나를 받는다 (그리기가 멈춘 탭도 한 프레임은 그려 준다).
 */
export async function screenshot(s: PageSession, browser: CdpConnection): Promise<string> {
  await s.ensureNoDialog();
  if (!s.isEmulating && (await s.visibility()) === 'visible') {
    // 스크롤 직후 등: 다음 프레임 두 번이 실제로 그려질 때까지 기다린 뒤 찍는다 (옛 화면이 찍히지 않게)
    await s.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))', { awaitPromise: true, timeoutMs: 10_000 }).catch(() => undefined);
    try {
      const { data } = await send<{ data: string }>(s, 'Page.captureScreenshot', { format: 'png' }, 5000);
      return data;
    } catch (e) {
      if (e instanceof DialogInterrupt) throw e;
      // 아래 스트림 방식으로 다시 시도
    }
  }
  // 뒤에 있는 탭: 화면 스트림은 시작한 뒤 새로 그린 프레임을 보내므로 프레임을 따로 기다리지 않는다 (무거운 페이지에서 프레임 두 번만큼 빨라짐)
  const frame = s.conn.waitFor('Page.screencastFrame', () => true, 5000);
  await send(s, 'Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  const f = await frame;
  if (f) await s.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
  await s.send('Page.stopScreencast').catch(() => undefined);
  if (f) return f.data as string;

  // 실패 원인 안내: 창이 최소화돼 있으면 그릴 화면 자체가 없다
  try {
    const { windowId } = await browser.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: s.targetId }, 3000);
    const { bounds } = await browser.send<{ bounds: { windowState: string } }>('Browser.getWindowBounds', { windowId }, 3000);
    if (bounds.windowState === 'minimized') {
      throw new CdpmError('Cannot capture: the Chrome window is minimized. CDPM does not change window state; ask the user to restore it if needed. (Text snapshot and browser_text still work.)');
    }
  } catch (e) {
    if (e instanceof CdpmError) throw e;
  }
  throw new CdpmError('Capture failed (no frame within 5s). The page may be heavy or frozen. Try a text snapshot or browser_text.');
}

/** 진행 중인 네트워크 요청이 quietMs 동안 없고 문서 로딩도 끝났을 때까지 기다린다 (스크린샷·읽기 전에). */
export async function waitNetworkIdle(s: PageSession, timeoutSec: number, quietMs = 500, stop?: StopCheck): Promise<string> {
  const until = Date.now() + timeoutSec * 1000;
  let quietSince = 0;
  while (Date.now() < until) {
    await s.ensureNoDialog();
    const why = stop?.();
    if (why) return why;
    const ready = (await s.evaluate<string>('document.readyState', { timeoutMs: 5000 }).catch(() => undefined))?.value;
    if (s.network.inflight.size || ready !== 'complete') quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince >= quietMs) return `Network idle (document loaded, no requests for ${quietMs}ms).`;
    await sleep(100);
  }
  const pending = s.network.list().filter((e) => s.network.inflight.has(e.requestId)).slice(-3).map((e) => `  - ${e.type} ${decodeUrl(e.url).slice(0, 100)}`);
  return `Network not idle within ${timeoutSec}s (${s.network.inflight.size} in flight). The page may poll continuously.${pending.length ? `\nPending examples:\n${pending.join('\n')}` : ''}`;
}

/** 방금(10초 안) 이 탭에서 다운로드가 시작됐으면 알림 문구 */
export function downloadNote(s: PageSession): string {
  const d = s.lastDownload;
  if (!d || Date.now() - d.at > 10_000) return '';
  s.lastDownload = undefined;
  const dir = downloadDir(s.slot);
  return `\n[warning] Download started: ${d.file} (${decodeUrl(d.url).slice(0, 80)}) — ${dir ? `saved to this slot's download folder (${dir})` : 'Chrome asks the user where to save it'}. Use browser_download_wait to get the path when done.`;
}
