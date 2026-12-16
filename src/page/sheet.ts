// browser_sheet: 구글 시트·웹용 엑셀을 한 번에 다룬다 (칸 좌표를 누르거나 화면을 찍어 가며 헤매지 않게).
// - 구글 시트: 범위는 주소의 #gid=..&range=.. 로 고르고, 쓰기·읽기는 페이지 안 가짜 붙여넣기·복사로 한다 (사용자 클립보드는 안 건드림).
//   툴바·메뉴·확인창은 언어와 상관없는 id·name 으로 찾아 진짜 마우스로 누른다.
// - 엑셀 웹: 칸이 다른 사이트 iframe 안에 있고 가짜 붙여넣기·복사를 받지 않는다 → 이름 상자는 진짜 키로,
//   나머지는 Office 스크립트(자동화 탭의 코드 편집기)에 코드를 넣고 실행해 결과를 출력 창에서 읽는다.
import { randomBytes } from 'node:crypto';
import { browserConnection, type PageSession, pageSession } from '../cdp/sessions.js';
import { listFrameTargets } from '../cdp/targets.js';
import { CdpmError } from '../errors.js';
import { sleep } from '../util.js';
import * as act from './actions.js';

const IS_MAC = process.platform === 'darwin';
const SELECT_ALL = IS_MAC ? 'Meta+A' : 'Control+A';
/** 엑셀 스크립트 첫 줄: 이 줄로 시작하는 스크립트만 CDPM이 고쳐 쓴다 (사용자 스크립트는 건드리지 않음) */
const SCRIPT_MARK = '// CDPM sheet tool';

export type SheetApp = 'google' | 'excel';
/** 한 문서(맨 위 또는 iframe). ox·oy: 그 문서의 화면 왼쪽 위가 탭 화면에서 어디인지 (진짜 마우스 좌표를 만들 때) */
interface Frame { s: PageSession; frameId?: string; ox: number; oy: number }
type Cell = string | number | boolean | null;

export interface SheetArgs {
  action: 'info' | 'select' | 'read' | 'write' | 'merge' | 'unmerge' | 'format' | 'filter' | 'sort' | 'sheet' | 'command' | 'script';
  keep?: string[];
  off?: boolean;
  descending?: boolean;
  range?: string;
  values?: Cell[][];
  html?: string;
  formulas?: boolean;
  how?: 'all' | 'rows' | 'columns';
  confirm?: boolean;
  replace_merged?: boolean;
  sheet_op?: 'list' | 'switch' | 'add' | 'rename' | 'delete';
  name?: string;
  new_name?: string;
  command?: string;
  code?: string;
  format?: SheetFormat;
  timeout?: number;
}

export interface SheetFormat {
  bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean;
  font?: string; size?: number; color?: string; fill?: string;
  align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom'; wrap?: boolean;
  number_format?: string; borders?: 'all' | 'outer' | 'none'; border_color?: string;
  col_width?: number; row_height?: number; gridlines?: boolean;
}

// ---------- 공통 ----------

async function ev<T>(f: Frame, expr: string, timeoutMs = 15_000): Promise<T> {
  const r = await f.s.evaluate<T>(expr, { awaitPromise: true, timeoutMs, frameId: f.frameId });
  if (r.exception) throw new CdpmError(`Sheet page script failed: ${String(r.exception).split('\n')[0]}`);
  return r.value as T;
}

interface DomNode { nodeName: string; backendNodeId: number; frameId?: string; attributes?: string[]; children?: DomNode[]; contentDocument?: DomNode; shadowRoots?: DomNode[] }

/** 한 문서 바로 아래의 iframe 들 (다른 사이트면 그 iframe 의 연결, 같은 프로세스면 frameId 로) */
async function childFrames(parent: Frame): Promise<Frame[]> {
  const doc = await parent.s.send<{ root: DomNode }>('DOM.getDocument', { depth: -1, pierce: true }).catch(() => undefined);
  if (!doc) return [];
  const found: DomNode[] = [];
  const walk = (n: DomNode | undefined, inside: boolean) => {
    if (!n) return;
    if ((n.nodeName === 'IFRAME' || n.nodeName === 'FRAME') && n.frameId) { found.push(n); return; }
    n.children?.forEach((c) => walk(c, inside));
    n.shadowRoots?.forEach((c) => walk(c, inside));
    if (n.contentDocument) walk(n.contentDocument, true);
  };
  walk(doc.root, false);
  const oopif = new Set((await listFrameTargets(parent.s.slot).catch(() => [])).map((t) => t.id));
  const out: Frame[] = [];
  for (const n of found) {
    const box = await parent.s.send<{ model: { content: number[] } }>('DOM.getBoxModel', { backendNodeId: n.backendNodeId }).catch(() => undefined);
    if (!box) continue; // 숨은 iframe
    const ox = parent.ox + box.model.content[0], oy = parent.oy + box.model.content[1];
    if (oopif.has(n.frameId!)) {
      const s = await pageSession(parent.s.slot, n.frameId!).catch(() => undefined);
      if (s) out.push({ s, ox, oy });
    } else {
      out.push({ s: parent.s, frameId: n.frameId, ox, oy });
    }
  }
  return out;
}

/** 그 문서에서 식이 가리키는 요소를 진짜 마우스로 누른다 */
async function clickIn(s: PageSession, agent: string, f: Frame, selectorExpr: string, what: string, double = false) {
  // 메뉴 항목은 감싼 요소의 가운데가 항목 밖일 수 있다 (실측: 엑셀 "최근 스크립트") → 메뉴 항목 자체의 왼쪽 안쪽을 누른다
  const p = await ev<{ x: number; y: number; menu?: boolean } | null>(f, `(() => { let e = ${selectorExpr}; if (!e) return null;
    const mi = e.closest && e.closest('[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]'); if (mi) e = mi;
    const b0 = e.getBoundingClientRect(); if (b0.bottom < 0 || b0.top > innerHeight || b0.right < 0 || b0.left > innerWidth) e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const b = e.getBoundingClientRect(); if (!b.width || !b.height) return null;
    return mi ? { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2, menu: true } : { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  if (!p) throw new CdpmError(`${what} is not on the page (or has no size).${traceNote()}`);
  const x = Math.round(p.x + f.ox), y = Math.round(p.y + f.oy);
  // 엑셀 메뉴 항목은 마우스가 먼저 올라가 있어야 누름을 받는다 (실측: 바로 누르면 메뉴만 닫힘)
  if ((p as { menu?: boolean }).menu) { await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }); await sleep(250); }
  const r = await act.clickAt(s, 'cdpm-sheet', undefined, x, y, double);
  trace.push(`${what} → (${x},${y}) ${r.replace(/^Clicked \(\d+, \d+\)/, '').trim().slice(0, 60)}`);
  if (trace.length > 12) trace.shift();
  void agent;
}

/** 최근 클릭 기록 (오류에 붙여 어디를 눌렀는지 알 수 있게) */
const trace: string[] = [];
function traceNote(): string { return trace.length ? `\n[recent clicks] ${trace.slice(-5).join(' | ')}` : ''; }

async function typeText(s: PageSession, text: string) {
  await s.send('Input.insertText', { text });
}

async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms: number, step = 120): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v as T;
    if (Date.now() >= end) return undefined;
    await sleep(step);
  }
}

/** "시트1!B2:C3", "'My sheet'!A1" → 시트와 주소 */
export function splitRange(range: string): { sheet?: string; addr: string } {
  const m = /^\s*(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/.exec(range);
  if (!m) return { addr: range.trim().toUpperCase() };
  return { sheet: (m[1] ?? m[2]).replace(/''/g, "'").trim(), addr: m[3].trim().toUpperCase() };
}

/** "C" → 3, 3 → "C" */
export function colNum(letters: string): number { let n = 0; for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
export function colName(n: number): string { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
export function parseCell(a1: string): { r: number; c: number } | undefined {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(a1.trim());
  return m ? { c: colNum(m[1]), r: Number(m[2]) } : undefined;
}
/** 시작 칸 + 행·열 수 → "B2:D5" */
export function rangeFrom(start: string, rows: number, cols: number): string {
  const p = parseCell(start);
  if (!p) throw new CdpmError(`range must start with a cell like "B2" for write (got "${start}").`);
  if (rows <= 1 && cols <= 1) return `${colName(p.c)}${p.r}`;
  return `${colName(p.c)}${p.r}:${colName(p.c + Math.max(cols, 1) - 1)}${p.r + Math.max(rows, 1) - 1}`;
}

/** R1C1 수식(구글 복사 데이터) → A1 수식. 기준은 그 수식이 든 칸 (r, c). 따옴표 안 글·시트 이름은 그대로 */
export function r1c1ToA1(f: string, r: number, c: number): string {
  const val = (spec: string | undefined, base: number) => spec === undefined ? { n: base, abs: false }
    : spec.startsWith('[') ? { n: base + Number(spec.slice(1, -1)), abs: false } : { n: Number(spec), abs: true };
  const quoted = (i: number, q: string) => { let j = i + 1; while (j < f.length) { if (f[j] === q) { if (f[j + 1] === q) { j += 2; continue; } break; } j++; } return j + 1; };
  let out = '', i = 0;
  while (i < f.length) {
    const ch = f[i];
    if (ch === '"' || ch === "'") { const e = quoted(i, ch); out += f.slice(i, e); i = e; continue; }
    const prev = i ? f[i - 1] : '';
    if ((ch === 'R' || ch === 'C') && !/[A-Za-z0-9_.$]/.test(prev)) {
      const rest = f.slice(i);
      const cell = /^R(\[-?\d+\]|\d+)?C(\[-?\d+\]|\d+)?(?![A-Za-z0-9_(.])/.exec(rest);
      if (cell) {
        const rr = val(cell[1], r), cc = val(cell[2], c);
        out += `${cc.abs ? '$' : ''}${colName(cc.n)}${rr.abs ? '$' : ''}${rr.n}`;
        i += cell[0].length; continue;
      }
      const row = /^R(\[-?\d+\]|\d+)(?![A-Za-z0-9_(.\[])/.exec(rest);
      if (row && (prev === ':' || rest[row[0].length] === ':')) { const rr = val(row[1], r); out += `${rr.abs ? '$' : ''}${rr.n}`; i += row[0].length; continue; }
      const col = /^C(\[-?\d+\]|\d+)(?![A-Za-z0-9_(.\[])/.exec(rest);
      if (col && (prev === ':' || rest[col[0].length] === ':')) { const cc = val(col[1], c); out += `${cc.abs ? '$' : ''}${colName(cc.n)}`; i += col[0].length; continue; }
    }
    out += ch; i++;
  }
  return out;
}

/** 구글 복사 데이터의 반복 줄임(-n, v → v 를 n 번) 풀기 */
export function unRle(a: unknown[] | undefined): unknown[] {
  if (!Array.isArray(a)) return [];
  const out: unknown[] = [];
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (typeof v === 'number' && v < 0 && i + 1 < a.length) { for (let k = 0; k < -v; k++) out.push(a[i + 1]); i++; } else out.push(v);
  }
  return out;
}

/** 탭 구분 글(따옴표로 감싼 칸 안 줄바꿈 포함) → 2차원 */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', i = 0, quoted = false, atStart = true;
  while (i <= text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      if (ch === undefined) { quoted = false; continue; }
      cell += ch; i++; continue;
    }
    if (atStart && ch === '"') { quoted = true; atStart = false; i++; continue; }
    if (ch === '\t') { row.push(cell); cell = ''; atStart = true; i++; continue; }
    if (ch === '\n' || ch === undefined) { row.push(cell); rows.push(row); row = []; cell = ''; atStart = true; i++; if (ch === undefined) break; continue; }
    if (ch === '\r') { i++; continue; }
    cell += ch; atStart = false; i++;
  }
  return rows;
}

export function toTsv(rows: Cell[][]): string {
  return rows.map((r) => r.map((v) => {
    const s = v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v);
    return /[\t\n\r]|^"/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join('\t')).join('\n');
}

const ERR_RE = /^#(REF!|NAME\?|DIV\/0!|VALUE!|N\/A|NUM!|NULL!|ERROR!|SPILL!|CALC!|GETTING_DATA|BUSY!)/;

/** 읽은 표를 에이전트가 보기 쉬운 글로: 열 머리(B C D…)와 행 번호를 붙이고, 칸 안 탭·줄바꿈은 \t \n 으로 */
function renderGrid(cells: string[][], top: number, left: number, maxChars = 12_000): { text: string; truncated: boolean } {
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n');
  const width = Math.max(0, ...cells.map((r) => r.length));
  const lines = [['', ...Array.from({ length: width }, (_, k) => colName(left + k))].join('\t')];
  let len = lines[0].length, truncated = false;
  for (let i = 0; i < cells.length; i++) {
    const line = [String(top + i), ...Array.from({ length: width }, (_, k) => esc(cells[i][k] ?? ''))].join('\t');
    if (len + line.length > maxChars) { truncated = true; lines.push(`… (${cells.length - i} more rows not shown; read a smaller range)`); break; }
    lines.push(line);
    len += line.length + 1;
  }
  return { text: lines.join('\n'), truncated };
}

function trimEmpty(cells: string[][]): string[][] {
  let rows = cells.length;
  while (rows > 0 && cells[rows - 1].every((v) => v === '')) rows--;
  const out = cells.slice(0, rows);
  let cols = Math.max(0, ...out.map((r) => r.length));
  while (cols > 0 && out.every((r) => (r[cols - 1] ?? '') === '')) cols--;
  return out.map((r) => r.slice(0, cols));
}

// ---------- 앱 알아내기 ----------

export interface SheetCtx { app: SheetApp; s: PageSession; top: Frame; x?: Frame }

export async function detectSheet(s: PageSession): Promise<SheetCtx> {
  const top: Frame = { s, ox: 0, oy: 0 };
  const g = await ev<string>(top, `location.host === 'docs.google.com' && location.pathname.startsWith('/spreadsheets/') ? (document.querySelector('#waffle-rich-text-editor') ? 'ready' : 'loading') : ''`);
  if (g === 'ready') return { app: 'google', s, top };
  if (g === 'loading') throw new CdpmError('This Google Sheets tab is still loading (no sheet grid yet). Wait a moment and call again.');
  const isExcel = (f: Frame) => ev<boolean>(f, `!!document.querySelector('#FormulaBar-NameBox-input')`, 5000).catch(() => false);
  if (await isExcel(top)) return { app: 'excel', s, top, x: top };
  for (const f of await childFrames(top)) if (await isExcel(f)) return { app: 'excel', s, top, x: f };
  throw new CdpmError('This tab is not an open Google Sheets file or Excel for the web workbook, so browser_sheet does not apply here (open the file first; for other sites use the normal tools).');
}

// ---------- 구글 시트 ----------

interface GState { title: string; sheets: { name: string; active: boolean }[]; gid: string; sel: string; editing: boolean; grid: boolean; dialog: { text: string; buttons: string[] } | null; panel: string | null; menuOpen: boolean; status: string; zoom: string }

const G_STATE = `(() => {
  const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const ed = document.querySelector('#waffle-rich-text-editor');
  const nb = document.querySelector('#t-name-box');
  const dlg = [...document.querySelectorAll('.modal-dialog, [role=dialog], [role=alertdialog]')].find((d) => vis(d) && d.getBoundingClientRect().width > 150 && !d.closest('[role=complementary]'));
  const side = [...document.querySelectorAll('.waffle-sidebar-container, [role=complementary]')].find((e) => vis(e) && e.getBoundingClientRect().width > 100);
  const panel = side ? { getAttribute: () => ((side.querySelector('.waffle-sidebar-title, [role=heading]') || {}).textContent || side.getAttribute('aria-label') || '').trim() || 'side panel' } : null;
  const st = [...document.querySelectorAll('[role=navigation] [role=listbox] [role=option]')].find((o) => o.getAttribute('aria-selected') === 'true');
  const z = document.querySelector('#t-zoom input, #t-zoom .goog-toolbar-combo-button-input');
  return {
    title: document.title.replace(/ - Google[^-]*$/, ''),
    sheets: [...document.querySelectorAll('.docs-sheet-tab')].map((t) => ({ name: (t.querySelector('.docs-sheet-tab-name') || {}).textContent || '', active: t.classList.contains('docs-sheet-active-tab') })),
    gid: ((location.hash.match(/gid=(\\d+)/) || location.search.match(/gid=(\\d+)/) || [])[1]) || '0',
    sel: nb ? nb.value : '',
    grid: !!nb && vis(nb),
    editing: !!ed && ed.getBoundingClientRect().y > -1000,
    dialog: dlg ? { text: dlg.innerText.replace(/\\s+/g, ' ').trim().slice(0, 300), buttons: [...dlg.querySelectorAll('button, [role=button], .jfk-button, .docs-material-button')].filter(vis).map((b) => b.getAttribute('name') || b.textContent.trim() || b.getAttribute('aria-label') || '').filter(Boolean) } : null,
    panel: panel ? panel.getAttribute('aria-label') : null,
    menuOpen: [...document.querySelectorAll('.goog-menu')].some((m) => vis(m)),
    status: st ? st.textContent.trim() : '',
    zoom: z ? z.value : '',
  };
})()`;

async function gState(c: SheetCtx): Promise<GState> { return ev<GState>(c.top, G_STATE); }

/** 칸 편집 중이거나 메뉴가 열려 있으면 닫는다 (그 상태에서 붙여넣으면 칸 안 글자로 들어가거나 메뉴가 눌린다) */
async function gCalm(c: SheetCtx): Promise<GState> {
  let st = await gState(c);
  for (let i = 0; i < 3 && (st.editing || st.menuOpen); i++) {
    await act.pressKey(c.s, 'Escape');
    await sleep(150);
    st = await gState(c);
  }
  return st;
}

function gDialogNote(st: GState): string {
  return st.dialog ? `\n[dialog open] "${st.dialog.text}" (buttons: ${st.dialog.buttons.join(', ')}). Answer it with action "command" is not possible; use browser_snapshot + browser_click on its buttons, or call this tool with confirm.` : '';
}

async function gSwitchSheet(c: SheetCtx, name: string): Promise<GState> {
  let st = await gState(c);
  const tab = st.sheets.find((t) => t.name === name) ?? st.sheets.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (!tab) throw new CdpmError(`No sheet named "${name}". Sheets: ${st.sheets.map((t) => t.name).join(', ')}`);
  if (tab.active && st.grid) return st;
  await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.docs-sheet-tab')].find((t) => ((t.querySelector('.docs-sheet-tab-name') || {}).textContent || '') === ${JSON.stringify(tab.name)})`, `Sheet tab "${tab.name}"`);
  st = (await waitFor(async () => { const x = await gState(c); return x.sheets.find((t) => t.active)?.name === tab.name ? x : undefined; }, 5000)) ?? await gState(c);
  if (st.sheets.find((t) => t.active)?.name !== tab.name) throw new CdpmError(`Could not switch to sheet "${tab.name}".`);
  return st;
}

/** 범위를 고른다. 시트 이름이 붙어 있으면 그 시트로 바꾼 뒤. 돌려주는 값: 이름 상자에 보이는 실제 선택 (병합 때문에 넓어질 수 있음) */
async function gSelect(c: SheetCtx, range: string): Promise<{ sel: string; st: GState }> {
  const { sheet, addr } = splitRange(range);
  let st = sheet ? await gSwitchSheet(c, sheet) : await gState(c);
  if (!st.grid) throw new CdpmError(`The active sheet "${st.sheets.find((t) => t.active)?.name}" has no cell grid (a chart sheet?). Name a sheet: "Sheet1!${addr}".`);
  st = await gCalm(c);
  if (st.dialog) throw new CdpmError(`A dialog is open on the sheet: "${st.dialog.text}" (buttons: ${st.dialog.buttons.join(', ')}). Close it first (browser_snapshot, then browser_click).`);
  if (!/^\$?[A-Z]{0,3}\$?\d*(:\$?[A-Z]{0,3}\$?\d*)?$/.test(addr.replace(/\$/g, '')) || addr === '') throw new CdpmError(`Not a cell range: "${addr}". Use A1 style like B2, B2:D9, B:D or 3:5 (optionally "Sheet1!B2:D9").`);
  const before = st.sel;
  await ev(c.top, `location.replace('#gid=' + ${JSON.stringify(st.gid)} + '&range=' + ${JSON.stringify(encodeURIComponent(addr))} + '&cdpm=' + Date.now())`);
  const sel = await waitFor(async () => { const v = (await gState(c)).sel; return v && (v.toUpperCase() === addr || v !== before) ? v : undefined; }, 3000) ?? (await gState(c)).sel;
  return { sel, st: await gState(c) };
}

interface GCopy { text: string; merges: [number, number, number, number][]; json: string }

/** 지금 선택을 페이지 안에서 복사해 읽는다 (사용자 클립보드는 그대로) */
async function gCopy(c: SheetCtx): Promise<GCopy> {
  const r = await ev<{ text: string; html: string; json: string }>(c.top, `(() => {
    const ed = document.querySelector('#waffle-rich-text-editor');
    const dt = new DataTransfer();
    ed.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { text: dt.getData('text/plain'), html: dt.getData('text/html'), json: dt.getData('application/x-vnd.google-spreadsheet-compact-table+json') };
  })()`);
  return { text: r.text, json: r.json, merges: htmlMerges(r.html) };
}

/** 복사한 HTML 표의 병합 칸 [행, 열, 행 수, 열 수] (0부터). 페이지에서 HTML 해석기는 막혀 있어(Trusted Types) 여기서 읽는다 */
export function htmlMerges(html: string): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  if (!/(rowspan|colspan)="(?!1")/.test(html)) return out;
  const body = html.replace(/<style[\s\S]*?<\/style>/gi, '');
  const taken = new Set<string>();
  let r = 0;
  for (const tr of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    let c = 0;
    for (const td of tr[1].matchAll(/<td\b([^>]*)>/gi)) {
      while (taken.has(`${r}:${c}`)) c++;
      const rs = Number(/rowspan="(\d+)"/i.exec(td[1])?.[1] ?? 1), cs = Number(/colspan="(\d+)"/i.exec(td[1])?.[1] ?? 1);
      for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) taken.add(`${r + i}:${c + k}`);
      if (rs > 1 || cs > 1) out.push([r, c, rs, cs]);
      c += cs;
    }
    r++;
  }
  return out;
}

async function gPaste(c: SheetCtx, text: string, html?: string) {
  await ev(c.top, `(() => {
    const ed = document.querySelector('#waffle-rich-text-editor');
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(text)});
    ${html ? `dt.setData('text/html', ${JSON.stringify(html)});` : ''}
    ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  })()`);
}

/** 선택 범위의 왼쪽 위 칸 (이름 상자 "B2:D5" → B2) */
function topLeft(sel: string): { r: number; c: number } {
  const first = sel.split(':')[0];
  const p = parseCell(first);
  if (p) return p;
  const col = /^([A-Z]+)$/.exec(first); if (col) return { r: 1, c: colNum(col[1]) };
  const row = /^(\d+)$/.exec(first); if (row) return { r: Number(row[1]), c: 1 };
  return { r: 1, c: 1 };
}

function gFormulas(json: string, top: number, left: number): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const j = JSON.parse(json);
    const rows = j['15']?.['1'], cols = j['15']?.['2'];
    const kinds = unRle(j['2']) as number[];
    const which = unRle(j['9']) as number[];
    const list: string[] = j['8'] ?? [];
    if (!rows || !cols || kinds.length !== rows * cols) return out;
    let k = 0;
    for (let i = 0; i < kinds.length; i++) {
      if ((kinds[i] & 8) === 0) continue;
      const f = list[which[k++] ?? -1];
      if (typeof f !== 'string') continue;
      const r = top + Math.floor(i / cols), c = left + (i % cols);
      out.set(`${colName(c)}${r}`, r1c1ToA1(f, r, c));
    }
  } catch {
    // 형식이 바뀌었으면 수식 없이
  }
  return out;
}

function mergeAddrs(merges: [number, number, number, number][], top: number, left: number): string[] {
  return merges.map(([r, c, rs, cs]) => `${colName(left + c)}${top + r}:${colName(left + c + cs - 1)}${top + r + rs - 1}`);
}

async function gRead(c: SheetCtx, range: string | undefined, formulas: boolean): Promise<string> {
  let sel: string;
  if (range) ({ sel } = await gSelect(c, range));
  else {
    await gCalm(c);
    await act.pressKey(c.s, SELECT_ALL);
    sel = (await waitFor(async () => (await gState(c)).sel, 1500)) ?? '';
  }
  const st = await gState(c);
  const cp = await gCopy(c);
  const tl = topLeft(sel);
  let cells = parseTsv(cp.text);
  if (!range) cells = trimEmpty(cells);
  const grid = renderGrid(cells, tl.r, tl.c);
  const merged = mergeAddrs(cp.merges, tl.r, tl.c);
  const fm = formulas ? gFormulas(cp.json, tl.r, tl.c) : new Map<string, string>();
  const errors: string[] = [];
  cells.forEach((row, i) => row.forEach((v, k) => { if (ERR_RE.test(v)) errors.push(`${colName(tl.c + k)}${tl.r + i} ${v}`); }));
  const sheet = st.sheets.find((t) => t.active)?.name ?? '';
  const size = cells.length ? `${cells.length} row(s) × ${Math.max(...cells.map((r) => r.length))} col(s)` : 'empty';
  return [
    `Google Sheets "${st.title}" · sheet "${sheet}" · ${range ? sel : `used area from ${colName(tl.c)}${tl.r}`} (${size}; values as displayed)`,
    merged.length ? `merged: ${merged.join(', ')} (a merged range shows its value in its first cell only)` : '',
    errors.length ? `errors: ${errors.join(', ')}` : '',
    grid.text,
    fm.size ? `formulas:\n${[...fm].map(([a, f]) => `${a} ${f}`).join('\n')}` : formulas ? 'formulas: none' : '',
  ].filter(Boolean).join('\n');
}

async function gWrite(c: SheetCtx, range: string, values: Cell[][] | undefined, html: string | undefined, replaceMerged: boolean): Promise<string> {
  if (!values?.length && !html) throw new CdpmError('write needs values (rows of cells) or html.');
  const { sheet, addr } = splitRange(range);
  const start = addr.split(':')[0];
  const rows = values?.length ?? 0, cols = Math.max(0, ...(values ?? []).map((r) => r.length));
  const prefix = sheet ? `'${sheet.replace(/'/g, "''")}'!` : '';
  // 쓰려는 자리에 병합이 있으면 구글은 아무 말 없이 병합을 풀어 버린다 → 먼저 알린다
  if (values?.length && (rows > 1 || cols > 1)) {
    const target = rangeFrom(start, rows, cols);
    await gSelect(c, prefix + target);
    const cp = await gCopy(c);
    const tl = parseCell(start)!;
    const merged = mergeAddrs(cp.merges, tl.r, tl.c);
    if (merged.length && !replaceMerged) throw new CdpmError(`Not written: ${target} has merged cells (${merged.join(', ')}); pasting there silently unmerges them. Write elsewhere, or call again with replace_merged: true.`);
  }
  const { sel } = await gSelect(c, prefix + start);
  const before = (await gState(c)).sel;
  await gPaste(c, values?.length ? toTsv(values) : '', html);
  const expect = values?.length ? rangeFrom(start, rows, cols) : '';
  const after = await waitFor(async () => { const x = await gState(c); return x.sel !== before || (expect && x.sel === expect) ? x.sel : undefined; }, 5000) ?? (await gState(c)).sel;
  await sleep(300);
  const st = await gState(c);
  if (st.dialog) return `Pasted at ${sel}, but a dialog opened: "${st.dialog.text}" (buttons: ${st.dialog.buttons.join(', ')}). Check it with browser_snapshot.`;
  // 다시 읽어 확인
  const cp = await gCopy(c);
  const got = parseTsv(cp.text);
  const tl = topLeft(after);
  const diffs: string[] = [], errors: string[] = [];
  (values ?? []).forEach((row, i) => row.forEach((v, k) => {
    const shown = got[i]?.[k] ?? '';
    const a = `${colName(tl.c + k)}${tl.r + i}`;
    if (ERR_RE.test(shown)) { errors.push(`${a} ${shown}`); return; }
    const want = v === null || v === undefined ? '' : String(v);
    if (want.startsWith('=')) return; // 수식은 결과가 보인다
    const norm = (x: string) => x.replace(/^'/, '').replace(/[\s,]/g, '');
    if (norm(want) !== norm(shown)) diffs.push(`${a} "${want}" → shown "${shown}"`);
  }));
  const cells = values?.length ? `${rows}×${cols} cell(s)` : 'HTML table';
  return [
    `Google Sheets: wrote ${cells} at ${after} on sheet "${st.sheets.find((t) => t.active)?.name}" (read back to check).`,
    errors.length ? `[formula errors] ${errors.join(', ')} (read with formulas: true to see the formulas)` : '',
    diffs.length ? `[shown differently] ${diffs.slice(0, 20).join('; ')}${diffs.length > 20 ? ` … +${diffs.length - 20}` : ''} (Sheets converts input: "00123" → 123, "1,234" → number; to keep text as typed start it with ')` : '',
  ].filter(Boolean).join('\n');
}

/** 병합하면 사라질 값 (왼쪽 위 말고 다른 칸의 값) */
function lostByMerge(cells: string[][], how: 'all' | 'rows' | 'columns', top: number, left: number): string[] {
  const lost: string[] = [];
  cells.forEach((row, i) => row.forEach((v, k) => {
    if (!v) return;
    const keep = how === 'all' ? i === 0 && k === 0 : how === 'rows' ? k === 0 : i === 0;
    if (!keep) lost.push(`${colName(left + k)}${top + i} "${v.slice(0, 30)}"`);
  }));
  return lost;
}

async function gMerge(c: SheetCtx, range: string, how: 'all' | 'rows' | 'columns' | 'unmerge', confirm: boolean): Promise<string> {
  const { sel } = await gSelect(c, range);
  const tl = topLeft(sel);
  let expectBox = false;
  if (how !== 'unmerge') {
    const cp = await gCopy(c);
    const lost = lostByMerge(parseTsv(cp.text), how, tl.r, tl.c);
    expectBox = lost.length > 0;
    if (lost.length && !confirm) throw new CdpmError(`Not merged: merging ${sel} keeps only the top-left value${how === 'all' ? '' : ' of each ' + (how === 'rows' ? 'row' : 'column')} and deletes ${lost.length} other value(s): ${lost.slice(0, 10).join(', ')}${lost.length > 10 ? ' …' : ''}. Unmerging does not bring them back. Call again with confirm: true to merge anyway.`);
  }
  await clickIn(c.s, '', c.top, `document.querySelector('#t-merge-menu')`, 'Merge menu button');
  const idx = { all: 0, columns: 1, rows: 2, unmerge: 3 }[how];
  const item = await waitFor(() => ev<{ dis: boolean; text: string } | null>(c.top, `(() => { const m = [...document.querySelectorAll('.goog-menu')].find((x) => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden' && x.querySelectorAll('.goog-menuitem').length === 4); if (!m) return null; const it = m.querySelectorAll('.goog-menuitem')[${idx}]; return { dis: it.classList.contains('goog-menuitem-disabled'), text: it.textContent.trim() }; })()`), 3000);
  if (!item) { await act.pressKey(c.s, 'Escape'); throw new CdpmError('The merge menu did not open.'); }
  if (item.dis) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`"${item.text}" is not available for ${sel} (e.g. a vertical merge needs 2+ rows, unmerge needs a merged range).`); }
  await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.goog-menu')].find((x) => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden' && x.querySelectorAll('.goog-menuitem').length === 4).querySelectorAll('.goog-menuitem')[${idx}]`, `Menu item "${item.text}"`);
  // 값이 여러 칸이면 "왼쪽 위 값만 남는다" 확인창이 조금 늦게 뜬다
  const dlg = await waitFor(async () => (await gState(c)).dialog, how === 'unmerge' || !expectBox ? 700 : 2500);
  if (dlg) {
    if (!dlg.buttons.includes('ok')) return `A dialog opened after "${item.text}": "${dlg.text}". Check it with browser_snapshot.`;
    await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.modal-dialog')].find((d) => d.getClientRects().length).querySelector('button[name=ok]')`, 'OK button');
    await waitFor(async () => !(await gState(c)).dialog, 3000);
  }
  await gSelect(c, sel.includes(':') ? sel : range);
  const cp = await gCopy(c);
  const merged = mergeAddrs(cp.merges, tl.r, tl.c);
  return `Google Sheets: ${item.text.replace(/\(.\)$/, '').trim()} on ${sel}. Merged ranges there now: ${merged.length ? merged.join(', ') : 'none'}.`;
}

async function gSheet(c: SheetCtx, op: NonNullable<SheetArgs['sheet_op']>, name?: string, newName?: string, confirm?: boolean): Promise<string> {
  let st = await gState(c);
  const list = () => st.sheets.map((t) => (t.active ? `*${t.name}` : t.name)).join(', ');
  if (op === 'list') return `Google Sheets "${st.title}" sheets (* = active): ${list()}`;
  if (op === 'switch') { if (!name) throw new CdpmError('sheet_op switch needs name.'); st = await gSwitchSheet(c, name); return `Switched to sheet "${name}". Sheets: ${list()}`; }
  if (op === 'add') {
    const n0 = st.sheets.length;
    await gCalm(c);
    await clickIn(c.s, '', c.top, `document.querySelector('.docs-sheet-add, .docs-sheet-add-button, [aria-label][class*=sheet-add]')`, 'Add sheet button');
    st = (await waitFor(async () => { const x = await gState(c); return x.sheets.length > n0 ? x : undefined; }, 5000)) ?? await gState(c);
    if (st.sheets.length <= n0) throw new CdpmError('No sheet was added.');
    const added = st.sheets.find((t) => t.active)?.name ?? '';
    if (name && name !== added) { await gRename(c, added, name); st = await gState(c); }
    return `Added sheet "${name ?? added}". Sheets: ${list()}`;
  }
  if (op === 'rename') {
    const from = name ?? st.sheets.find((t) => t.active)?.name;
    if (!from || !newName) throw new CdpmError('sheet_op rename needs name (current) and new_name.');
    await gRename(c, from, newName);
    st = await gState(c);
    return `Renamed sheet "${from}" → "${newName}". Sheets: ${list()}`;
  }
  if (op === 'delete') {
    if (!name) throw new CdpmError('sheet_op delete needs name.');
    if (!st.sheets.some((t) => t.name === name)) throw new CdpmError(`No sheet named "${name}". Sheets: ${list()}`);
    if (!confirm) throw new CdpmError(`Not deleted: deleting sheet "${name}" removes all its data. Call again with confirm: true.`);
    if (st.sheets.length < 2) throw new CdpmError('A file must keep at least one sheet.');
    await gSwitchSheet(c, name);
    await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.docs-sheet-tab')].find((t) => t.classList.contains('docs-sheet-active-tab')).querySelector('.docs-sheet-tab-dropdown')`, 'Sheet tab menu');
    const ok = await waitFor(() => ev<boolean>(c.top, `(() => { const m = [...document.querySelectorAll('.goog-menu')].find((x) => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden'); return !!m && [...m.querySelectorAll('.goog-menuitem')].some((i) => /^(삭제|Delete)$/.test(i.textContent.trim())); })()`), 3000);
    if (!ok) { await act.pressKey(c.s, 'Escape'); throw new CdpmError('The sheet tab menu did not show a Delete item (UI language other than Korean/English?). Delete it with browser_snapshot + browser_click.'); }
    await clickIn(c.s, '', c.top, `[...[...document.querySelectorAll('.goog-menu')].find((x) => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden').querySelectorAll('.goog-menuitem')].find((i) => /^(삭제|Delete)$/.test(i.textContent.trim()))`, 'Delete item');
    const dlg = await waitFor(async () => (await gState(c)).dialog, 2500);
    if (dlg?.buttons.includes('ok')) await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.modal-dialog')].find((d) => d.getClientRects().length).querySelector('button[name=ok]')`, 'OK button');
    st = (await waitFor(async () => { const x = await gState(c); return x.sheets.some((t) => t.name === name) ? undefined : x; }, 4000)) ?? await gState(c);
    if (st.sheets.some((t) => t.name === name)) throw new CdpmError(`Sheet "${name}" is still there.`);
    return `Deleted sheet "${name}". Sheets: ${list()}`;
  }
  throw new CdpmError(`Unknown sheet_op "${op}".`);
}

async function gRename(c: SheetCtx, from: string, to: string) {
  await gSwitchSheet(c, from);
  await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.docs-sheet-tab')].find((t) => t.classList.contains('docs-sheet-active-tab'))`, `Sheet tab "${from}"`, true);
  const editing = await waitFor(() => ev<boolean>(c.top, `(() => { const s = document.querySelector('.docs-sheet-active-tab .docs-sheet-tab-name'); return !!s && s.getAttribute('contenteditable') === 'true' && document.activeElement === s; })()`), 3000);
  if (!editing) throw new CdpmError(`Could not start renaming sheet "${from}".`);
  await act.pressKey(c.s, SELECT_ALL);
  await typeText(c.s, to);
  await act.pressKey(c.s, 'Enter');
  const ok = await waitFor(async () => (await gState(c)).sheets.some((t) => t.name === to), 3000);
  if (!ok) throw new CdpmError(`Rename to "${to}" did not stick (a sheet with that name may already exist).`);
}

/** 메뉴 검색(Option+/ 의 검색칸)으로 명령을 찾아, 이름이 정확히 같은 것만 누른다 (엉뚱한 "휴지통으로 이동" 같은 걸 누르지 않게) */
async function gCommand(c: SheetCtx, command: string): Promise<string> {
  await gCalm(c);
  await clickIn(c.s, '', c.top, `document.querySelector('.docs-omnibox-input')`, 'Menu search box');
  await act.pressKey(c.s, SELECT_ALL);
  await typeText(c.s, command);
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim().toLowerCase();
  const want = norm(command);
  const listExpr = `[...document.querySelectorAll('[role=listbox] [role=option]')].filter((o) => o.getClientRects().length && o.closest('[role=listbox]').getBoundingClientRect().top < 300)`;
  const found = await waitFor(async () => {
    const opts = await ev<string[]>(c.top, `${listExpr}.map((o) => (o.innerText || '').split('\\n')[0].trim())`);
    return opts.some((o) => norm(o) === want) ? opts : undefined;
  }, 4000);
  if (!found) {
    const opts = await ev<string[]>(c.top, `${listExpr}.map((o) => (o.innerText || '').split('\\n')[0].trim())`).catch(() => []);
    await act.pressKey(c.s, 'Escape');
    throw new CdpmError(`No menu command exactly named "${command}". The search offered: ${opts.length ? opts.map((o) => `"${o}"`).join(', ') : 'nothing'}. Call again with one of these names (in the sheet's UI language).`);
  }
  await clickIn(c.s, '', c.top, `${listExpr}.find((o) => (o.innerText || '').split('\\n')[0].replace(/\\s+/g, ' ').trim().toLowerCase() === ${JSON.stringify(want)})`, `Menu command "${command}"`);
  // 대화상자·측면 패널은 조금 늦게 뜬다
  const st = (await waitFor(async () => { const x = await gState(c); return x.dialog || x.panel ? x : undefined; }, 1500)) ?? await gState(c);
  return [
    `Google Sheets: ran menu command "${command}" on ${st.sel || 'the sheet'}.`,
    st.dialog ? `Dialog open now: "${st.dialog.text}" (buttons: ${st.dialog.buttons.join(', ')}). Fill/answer it with browser_snapshot + browser_type/browser_click.` : '',
    st.panel ? `Side panel open now: "${st.panel}". Use browser_snapshot to see its fields (refs change after each snapshot of a dialog).` : '',
  ].filter(Boolean).join('\n');
}

// ---------- 구글 시트: 서식 ----------

async function gToggle(c: SheetCtx, id: string, want: boolean) {
  const on = await ev<boolean | null>(c.top, `(() => { const b = document.querySelector('#${id}'); return b ? b.getAttribute('aria-pressed') === 'true' || b.classList.contains('goog-toolbar-button-checked') : null; })()`);
  if (on === null) throw new CdpmError(`Toolbar button #${id} not found (the toolbar may be collapsed; close side panels).`);
  if (on !== want) await clickIn(c.s, '', c.top, `document.querySelector('#${id}')`, `#${id}`);
}

async function gColor(c: SheetCtx, buttonId: string, hex: string, what: string, openFirst?: string) {
  const want = hex.toLowerCase().replace(/^#?/, '#');
  if (!/^#[0-9a-f]{6}$/.test(want)) throw new CdpmError(`${what}: give a color as #RRGGBB (got "${hex}").`);
  const rgb = `rgb(${parseInt(want.slice(1, 3), 16)}, ${parseInt(want.slice(3, 5), 16)}, ${parseInt(want.slice(5, 7), 16)})`;
  if (openFirst) {
    await clickIn(c.s, '', c.top, `document.querySelector('#${openFirst}')`, what);
    if (!(await waitFor(() => ev<boolean>(c.top, `(() => { const e = document.querySelector('#${buttonId}'); return !!e && e.getClientRects().length > 0; })()`), 2500))) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`${what}: #${buttonId} did not appear.`); }
  }
  await clickIn(c.s, '', c.top, `document.querySelector('#${buttonId}')`, what);
  const open = await waitFor(() => ev<boolean>(c.top, `[...document.querySelectorAll('.docs-material-colorpalette-cell')].some((e) => e.getClientRects().length)`), 2500);
  if (!open) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`${what} palette did not open.`); }
  // 팔레트 칸 이름은 언어마다 다르다("검은색") → 칸 색(background-color)으로 찾는다
  const cell = `[...document.querySelectorAll('.docs-material-colorpalette-cell')].find((e) => e.getClientRects().length && !e.closest('.docs-colormenuitems-custom-palette') && [e, ...e.querySelectorAll('*')].some((x) => x.style && x.style.backgroundColor === ${JSON.stringify(rgb)}))`;
  if (await ev<boolean>(c.top, `!!(${cell})`)) { await clickIn(c.s, '', c.top, cell, `${what} ${want}`); return; }
  // 팔레트에 없는 색: 맞춤(+) → 16진수 입력 → 확인
  await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.docs-customcolorpalette-add-custom-color-button')].find((e) => e.getClientRects().length)`, `${what} custom color (+)`);
  const input = `[...document.querySelectorAll('.color-dialog input')].find((e) => e.getClientRects().length)`;
  if (!(await waitFor(() => ev<boolean>(c.top, `!!(${input})`), 3000))) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`${what}: the custom color dialog did not open.`); }
  await clickIn(c.s, '', c.top, input, 'Hex color box');
  await act.pressKey(c.s, SELECT_ALL);
  // 한꺼번에 넣기(insertText)는 이 칸이 받지 않는다 → 진짜 키로 친다 (실측)
  await act.typeKeys(c.s, want);
  // 입력칸을 벗어나야 값이 반영된다 (바로 확인을 누르면 예전 색 #ffffff 가 들어감: 실측)
  await act.pressKey(c.s, 'Tab');
  const took = await waitFor(() => ev<boolean>(c.top, `(() => { const i = ${input}; return !!i && i.value.toLowerCase() === ${JSON.stringify(want)}; })()`), 1500);
  if (!took) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`${what}: the color box did not take ${want}.`); }
  await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.color-dialog .docs-material-button-fill-primary')].find((e) => e.getClientRects().length)`, 'OK');
  await waitFor(async () => !(await ev<boolean>(c.top, `!!${input}`)), 2000);
}

/** 툴바 버튼을 눌러 뜬 팔레트에서 id 로 고른다 (맞춤·줄바꿈·테두리: 언어와 상관없는 id) */
async function gPalettePick(c: SheetCtx, buttonId: string, itemId: string, what: string) {
  await clickIn(c.s, '', c.top, `document.querySelector('#${buttonId}')`, what);
  const ok = await waitFor(() => ev<boolean>(c.top, `(() => { const e = document.querySelector('#${itemId}'); return !!e && e.getClientRects().length > 0; })()`), 2500);
  if (!ok) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`${what}: menu item #${itemId} did not appear.`); }
  await clickIn(c.s, '', c.top, `document.querySelector('#${itemId}').closest('.goog-palette-cell') || document.querySelector('#${itemId}')`, what);
}

async function gFormat(c: SheetCtx, range: string, f: SheetFormat): Promise<string> {
  const { sel } = await gSelect(c, range);
  await sleep(350); // 툴바(굵게 등 눌림 상태)가 새 선택에 맞게 바뀔 때까지
  const done: string[] = [];
  if (f.bold !== undefined) { await gToggle(c, 't-bold', f.bold); done.push(`bold ${f.bold}`); }
  if (f.italic !== undefined) { await gToggle(c, 't-italic', f.italic); done.push(`italic ${f.italic}`); }
  if (f.strikethrough !== undefined) { await gToggle(c, 't-strikethrough', f.strikethrough); done.push(`strikethrough ${f.strikethrough}`); }
  if (f.underline !== undefined) { await act.pressKey(c.s, IS_MAC ? 'Meta+U' : 'Control+U'); done.push('underline toggled (Sheets has no underline state to read; check with a screenshot)'); }
  if (f.size !== undefined) {
    await clickIn(c.s, '', c.top, `document.querySelector('#fontSizeSelect input, #fontSizeSelect .goog-toolbar-combo-button-input')`, 'Font size box');
    await act.pressKey(c.s, SELECT_ALL); await typeText(c.s, String(f.size)); await act.pressKey(c.s, 'Enter');
    done.push(`size ${f.size}`);
  }
  if (f.font) {
    await clickIn(c.s, '', c.top, `document.querySelector('#docs-font-family')`, 'Font menu');
    const item = `[...document.querySelectorAll('.goog-menuitem')].find((i) => i.getClientRects().length && (i.innerText || '').trim().split('\\n')[0].trim().toLowerCase() === ${JSON.stringify(f.font.toLowerCase())})`;
    const ok = await waitFor(() => ev<boolean>(c.top, `!!(${item})`), 2500);
    if (!ok) {
      const fonts = await ev<string[]>(c.top, `[...document.querySelectorAll('.goog-menuitem.goog-option')].filter((i) => i.getClientRects().length).map((i) => (i.innerText || '').trim().split('\\n')[0])`).catch(() => [] as string[]);
      await act.pressKey(c.s, 'Escape');
      throw new CdpmError(`Font "${f.font}" is not in the font menu. Fonts there: ${fonts.filter((x) => x && !/\(/.test(x)).join(', ')} (others must first be added by hand via "More fonts").`);
    }
    await clickIn(c.s, '', c.top, item, `Font ${f.font}`);
    done.push(`font ${f.font}`);
  }
  if (f.color) { await gColor(c, 't-text-color', f.color, 'Text color'); done.push(`color ${f.color}`); }
  if (f.fill) { await gColor(c, 't-cell-color', f.fill, 'Fill color'); done.push(`fill ${f.fill}`); }
  if (f.align) { await gPalettePick(c, 't-align', `t-align-${f.align}`, 'Horizontal align'); done.push(`align ${f.align}`); }
  if (f.valign) { await gPalettePick(c, 't-valign', `t-align-${f.valign}`, 'Vertical align'); done.push(`valign ${f.valign}`); }
  if (f.wrap !== undefined) { await gPalettePick(c, 't-textwrap', f.wrap ? 't-textwrap-wrap' : 't-textwrap-overflow', 'Text wrapping'); done.push(`wrap ${f.wrap}`); }
  if (f.borders) {
    if (f.border_color && f.borders !== 'none') { await gColor(c, 't-border-color', f.border_color, 'Border color', 't-border'); await sleep(200); }
    const item = { all: 't-border-all', outer: 't-border-outer', none: 't-border-off' }[f.borders];
    // 색을 고른 뒤에도 테두리 팔레트가 열려 있으면 바로 고르고, 닫혔으면 다시 연다
    if (await ev<boolean>(c.top, `(() => { const e = document.querySelector('#${item}'); return !!e && e.getClientRects().length > 0; })()`)) await clickIn(c.s, '', c.top, `document.querySelector('#${item}').closest('.goog-palette-cell') || document.querySelector('#${item}')`, 'Borders');
    else await gPalettePick(c, 't-border', item, 'Borders');
    await act.pressKey(c.s, 'Escape');
    done.push(`borders ${f.borders}${f.border_color ? ` ${f.border_color}` : ''}`);
  }
  if (f.number_format) {
    await gSelect(c, range);
    const names = ['맞춤 숫자 형식', 'Custom number format'];
    let opened = false;
    for (const n of names) { try { await gCommand(c, n); opened = true; break; } catch { /* 다른 언어 이름 */ } }
    if (!opened) throw new CdpmError('Could not open the custom number format dialog (UI language other than Korean/English?). Use action "command" with that command\'s name.');
    const input = `[...document.querySelectorAll('.nfd-dialog input[type=text]')].find((e) => e.getClientRects().length)`;
    if (!(await waitFor(() => ev<boolean>(c.top, `!!(${input})`), 3000))) throw new CdpmError('The custom number format dialog did not open.');
    await clickIn(c.s, '', c.top, input, 'Number format box');
    await act.pressKey(c.s, SELECT_ALL); await typeText(c.s, f.number_format);
    await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.nfd-dialog .nfd-apply, .nfd-dialog .jfk-button-action')].find((e) => e.getClientRects().length)`, 'Apply');
    await waitFor(async () => !(await ev<boolean>(c.top, `!!${input}`)), 3000);
    done.push(`number format ${f.number_format}`);
  }
  if (f.col_width !== undefined || f.row_height !== undefined) done.push(...await gResize(c, range, f));
  if (f.gridlines !== undefined) {
    const ok = await gCheckable(c, ['눈금선 표시', 'Gridlines', 'Show gridlines'], f.gridlines);
    done.push(`gridlines ${ok}`);
  }
  await sleep(300);
  const check = await gCheckStyle(c, range, f);
  const st = await gState(c);
  return `Google Sheets: formatted ${sel}: ${done.join(', ') || 'nothing (no format fields given)'}.${check}${gDialogNote(st)}`;
}

/** 서식이 정말 들어갔는지 왼쪽 위 칸의 복사 HTML 스타일로 확인 (보이는 스타일만) */
async function gCheckStyle(c: SheetCtx, range: string, f: SheetFormat): Promise<string> {
  const { addr, sheet } = splitRange(range);
  const first = addr.split(':')[0];
  if (!parseCell(first)) return '';
  await gSelect(c, (sheet ? `'${sheet.replace(/'/g, "''")}'!` : '') + first);
  const html = await ev<string>(c.top, `(() => { const ed = document.querySelector('#waffle-rich-text-editor'); const dt = new DataTransfer(); ed.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); return dt.getData('text/html'); })()`);
  const style = (/<td[^>]*style="([^"]*)"/.exec(html)?.[1] ?? /<span[^>]*style="([^"]*)"/.exec(html)?.[1] ?? '').toLowerCase();
  const has = (re: RegExp) => re.test(style);
  const bad: string[] = [];
  const hexOf = (x: string) => x.toLowerCase().replace(/^#?/, '#');
  if (f.bold !== undefined && has(/font-weight:\s*bold/) !== f.bold) bad.push('bold');
  if (f.italic !== undefined && has(/font-style:\s*italic/) !== f.italic) bad.push('italic');
  if (f.strikethrough !== undefined && has(/line-through/) !== f.strikethrough) bad.push('strikethrough');
  if (f.font && !style.includes(`font-family:${f.font.toLowerCase()}`)) bad.push('font');
  if (f.size !== undefined && !has(new RegExp(`font-size:\\s*${f.size}pt`))) bad.push('size');
  if (f.color && !has(new RegExp(`(^|;)color:\\s*${hexOf(f.color)}`))) bad.push('color');
  if (f.fill && !style.includes(`background-color:${hexOf(f.fill)}`)) bad.push('fill');
  if (f.align && f.align !== 'left' && !style.includes(`text-align:${f.align}`)) bad.push('align');
  if (f.valign && f.valign !== 'bottom' && !style.includes(`vertical-align:${f.valign}`)) bad.push('valign');
  if (f.wrap !== undefined && has(/wrap-strategy:\s*4/) !== f.wrap) bad.push('wrap');
  if (f.borders === 'all' && !has(/border-top:[^;]*solid/)) bad.push('borders');
  if (f.borders && f.border_color && f.borders !== 'none' && !style.includes(hexOf(f.border_color))) bad.push('border_color');
  const checked = ['bold', 'italic', 'strikethrough', 'font', 'size', 'color', 'fill', 'align', 'valign', 'wrap', 'borders'].filter((k) => (f as Record<string, unknown>)[k] !== undefined);
  if (!checked.length) return '';
  return bad.length ? `\n[not applied?] ${bad.join(', ')} on ${first} (read back from the cell style). Check with browser_screenshot.` : ` Checked ${first}: applied.`;
}

/** 열 너비·행 높이: 열(행) 전체를 고르고 메뉴 검색의 "크기 조절" 명령 → 대화상자에 숫자 */
async function gResize(c: SheetCtx, range: string, f: SheetFormat): Promise<string[]> {
  const out: string[] = [];
  const { sheet, addr } = splitRange(range);
  const prefix = sheet ? `'${sheet.replace(/'/g, "''")}'!` : '';
  const [a, b] = addr.split(':');
  const pa = parseCell(a) ?? topLeft(a), pb = b ? (parseCell(b) ?? topLeft(b)) : pa;
  const jobs: [string, number, RegExp][] = [];
  if (f.col_width !== undefined) jobs.push([`${colName(pa.c)}:${colName(pb.c)}`, f.col_width, /열|column/i]);
  if (f.row_height !== undefined) jobs.push([`${pa.r}:${pb.r}`, f.row_height, /행|row/i]);
  for (const [sel, px, kind] of jobs) {
    await gSelect(c, prefix + sel);
    await gCalm(c);
    await clickIn(c.s, '', c.top, `document.querySelector('.docs-omnibox-input')`, 'Menu search box');
    await act.pressKey(c.s, SELECT_ALL);
    let picked = '';
    for (const q of ['크기 조', 'Resize']) {
      await act.pressKey(c.s, SELECT_ALL);
      await typeText(c.s, q);
      picked = (await waitFor(() => ev<string>(c.top, `(() => { const o = [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.getClientRects().length && ${kind.toString()}.test(o.innerText) && /(크기|Resize)/i.test(o.innerText)); return o ? o.innerText.split('\\n')[0].trim() : ''; })()`), 2500)) ?? '';
      if (picked) break;
    }
    if (!picked) { await act.pressKey(c.s, 'Escape'); throw new CdpmError('Could not find the resize command in the menu search.'); }
    await clickIn(c.s, '', c.top, `[...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.getClientRects().length && o.innerText.split('\\n')[0].trim() === ${JSON.stringify(picked)})`, picked);
    const input = `[...document.querySelectorAll('.modal-dialog input[type=text], [role=dialog] input[type=text]')].find((e) => e.getClientRects().length)`;
    if (!(await waitFor(() => ev<boolean>(c.top, `!!(${input})`), 3000))) throw new CdpmError('The resize dialog did not open.');
    await clickIn(c.s, '', c.top, input, 'Size box');
    await act.pressKey(c.s, SELECT_ALL); await typeText(c.s, String(px));
    await clickIn(c.s, '', c.top, `[...document.querySelectorAll('.modal-dialog')].find((d) => d.getClientRects().length).querySelector('button[name=ok], .goog-buttonset-default')`, 'OK');
    await waitFor(async () => !(await gState(c)).dialog, 3000);
    out.push(`${kind.source.includes('열') ? 'column width' : 'row height'} ${px}px (${sel})`);
  }
  return out;
}

/** 메뉴 검색으로 켜고 끄는 항목(격자선 등): 지금 상태를 보고 다를 때만 누른다 */
async function gCheckable(c: SheetCtx, names: string[], want: boolean): Promise<string> {
  for (const n of names) {
    await gCalm(c);
    await clickIn(c.s, '', c.top, `document.querySelector('.docs-omnibox-input')`, 'Menu search box');
    await act.pressKey(c.s, SELECT_ALL);
    await typeText(c.s, n);
    const opt = `[...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.getClientRects().length && o.innerText.split('\\n')[0].trim() === ${JSON.stringify(n)})`;
    const st = await waitFor(() => ev<string>(c.top, `(() => { const o = ${opt}; return o ? (o.getAttribute('aria-checked') || o.getAttribute('aria-selected') || 'unknown') : ''; })()`), 2500);
    if (!st) continue;
    const on = st === 'true';
    if (st !== 'unknown' && on === want) { await act.pressKey(c.s, 'Escape'); return `${want ? 'on' : 'off'} (already)`; }
    await clickIn(c.s, '', c.top, opt, n);
    return want ? 'on' : 'off';
  }
  await act.pressKey(c.s, 'Escape');
  throw new CdpmError(`Menu command ${names.map((n) => `"${n}"`).join(' / ')} not found.`);
}

/** 필터가 없으면 만들고, 그 열 머리 칸 오른쪽 끝의 필터 단추를 눌러 열 필터 메뉴를 연다 (단추는 그림이라 칸 테두리 위치로 누른다) */
async function gOpenFilterMenu(c: SheetCtx, cell: string): Promise<boolean> {
  const { sel } = await gSelect(c, cell);
  if (sel.includes(':')) throw new CdpmError(`Give one header cell of the column (got a range ${sel}).`);
  let created = false;
  const pressed = () => ev<boolean>(c.top, `(() => { const b = document.querySelector('#t-autofilter-toggle'); return !!b && (b.getAttribute('aria-pressed') === 'true' || b.classList.contains('goog-toolbar-button-checked')); })()`);
  if (!(await pressed())) {
    await clickIn(c.s, '', c.top, `document.querySelector('#t-autofilter-toggle')`, 'Create a filter button');
    if (!(await waitFor(pressed, 3000))) throw new CdpmError('Could not create a filter here.');
    created = true;
    await gSelect(c, cell);
  }
  const box = await ev<{ r: number; t: number; b: number } | null>(c.top, `(() => { const bs = [...document.querySelectorAll('.active-cell-border')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect()); if (!bs.length) return null; return { r: Math.max(...bs.map((b) => b.right)), t: Math.min(...bs.map((b) => b.top)), b: Math.max(...bs.map((b) => b.bottom)) }; })()`);
  if (!box) throw new CdpmError('Could not find the header cell on screen.');
  await act.clickAt(c.s, 'cdpm-sheet', undefined, Math.round(box.r - 12), Math.round((box.t + box.b) / 2));
  const open = await waitFor(() => ev<boolean>(c.top, `[...document.querySelectorAll('.waffle-filterbox-container')].some((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')`), 2500);
  if (!open) throw new CdpmError(`No filter menu opened at ${cell}: is it the header (first) row of the filtered range? Read the sheet to find the header row.`);
  return created;
}

const FILTER_BOX = `[...document.querySelectorAll('.waffle-filterbox-container')].find((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')`;

async function gFilter(c: SheetCtx, cell: string, keep: string[] | undefined, off: boolean): Promise<string> {
  if (off) {
    const st0 = await gSelect(c, cell);
    void st0;
    const on = await ev<boolean>(c.top, `(() => { const b = document.querySelector('#t-autofilter-toggle'); return !!b && (b.getAttribute('aria-pressed') === 'true' || b.classList.contains('goog-toolbar-button-checked')); })()`);
    if (!on) return 'Google Sheets: there is no filter on this sheet.';
    await clickIn(c.s, '', c.top, `document.querySelector('#t-autofilter-toggle')`, 'Remove filter button');
    return 'Google Sheets: removed the filter (all rows show again).';
  }
  await gOpenFilterMenu(c, cell);
  const items = () => ev<{ t: string; on: boolean }[]>(c.top, `[...(${FILTER_BOX}).querySelectorAll('[role=menuitemcheckbox]')].filter((e) => e.getClientRects().length && !e.classList.contains('goog-submenu')).map((e) => ({ t: e.textContent.trim(), on: e.getAttribute('aria-checked') === 'true' }))`);
  const list = await items();
  if (!keep) {
    await act.pressKey(c.s, 'Escape');
    return `Google Sheets: filter values in column of ${cell} (✓ = shown): ${list.map((x) => `${x.on ? '✓' : '·'}${x.t}`).join(', ')}. Pass keep: [values] to show only those, or off: true to remove the filter.`;
  }
  const missing = keep.filter((k) => !list.some((x) => x.t === k));
  if (missing.length) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`Not in this column's values: ${missing.join(', ')}. Values: ${list.map((x) => x.t).join(', ')}`); }
  // 지우기(두 번째 링크 단추)로 모두 끈 뒤 원하는 값만 켠다
  await clickIn(c.s, '', c.top, `(${FILTER_BOX}).querySelectorAll('.goog-link-button')[1]`, 'Clear (uncheck all)');
  for (const k of keep) {
    await clickIn(c.s, '', c.top, `[...(${FILTER_BOX}).querySelectorAll('[role=menuitemcheckbox]')].find((e) => e.textContent.trim() === ${JSON.stringify(k)} && !e.classList.contains('goog-submenu'))`, `Value "${k}"`);
  }
  const now = await items();
  const wrong = now.filter((x) => x.on !== keep.includes(x.t));
  if (wrong.length) { await act.pressKey(c.s, 'Escape'); throw new CdpmError(`The checkboxes did not end up as asked (${wrong.map((x) => x.t).join(', ')}); nothing applied.`); }
  await clickIn(c.s, '', c.top, `(${FILTER_BOX}).querySelector('.jfk-button-action')`, 'OK');
  await waitFor(async () => !(await ev<boolean>(c.top, `!!(${FILTER_BOX})`)), 2000);
  return `Google Sheets: filtered the column of ${cell} to show only ${keep.map((k) => `"${k}"`).join(', ')} (other rows hidden, not deleted). Remove with filter off: true.`;
}

async function gSort(c: SheetCtx, cell: string, descending: boolean): Promise<string> {
  const created = await gOpenFilterMenu(c, cell);
  await clickIn(c.s, '', c.top, `[...(${FILTER_BOX}).querySelectorAll('[role=menuitem]')][${descending ? 1 : 0}]`, descending ? 'Sort descending' : 'Sort ascending');
  await sleep(500);
  const st = await gState(c);
  if (st.dialog) return `A message appeared instead of sorting: "${st.dialog.text}"`;
  if (created) { await gSelect(c, cell); await clickIn(c.s, '', c.top, `document.querySelector('#t-autofilter-toggle')`, 'Remove the temporary filter'); }
  return `Google Sheets: sorted the table under ${cell} by that column (${descending ? 'descending' : 'ascending'}); the header row stays on top. Formulas that point at the row above (like =F5/F4-1) now point at different rows: read the table again to check.`;
}

// ---------- 엑셀 웹 ----------

interface XState { sheets: { name: string; active: boolean }[]; sel: string; status: string[]; dialog: string | null; editing: boolean }

const X_STATE = `(() => {
  const vis = (e) => !!e && e.getClientRects().length > 0;
  const tabs = [...document.querySelectorAll('[role=tab]')].filter((t) => !t.id && vis(t) && t.closest('[role=tablist]') && !t.closest('#RibbonContainer, [role=toolbar]'));
  const dlg = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].find((d) => vis(d) && d.innerText.trim());
  return {
    sheets: tabs.map((t) => ({ name: (t.innerText || '').trim(), active: t.getAttribute('aria-selected') === 'true' })),
    sel: (document.querySelector('#FormulaBar-NameBox-input') || {}).value || '',
    status: [...document.querySelectorAll('[role=status]')].filter(vis).map((e) => e.innerText.replace(/[\\u2066-\\u2069]/g, '').trim()).filter(Boolean),
    dialog: dlg ? dlg.innerText.replace(/\\s+/g, ' ').trim().slice(0, 300) : null,
    editing: !!document.querySelector('[aria-label="cancel edit"]:not([disabled])') && !!document.querySelector('#formulaBarTextDivId_textElement:focus, #gridKeyboardContentEditable_textElement[contenteditable=true]:focus'),
  };
})()`;

async function xState(c: SheetCtx): Promise<XState> { return ev<XState>(c.x!, X_STATE); }

async function xSelect(c: SheetCtx, range: string): Promise<string> {
  const { sheet, addr } = splitRange(range);
  const target = sheet ? `'${sheet.replace(/'/g, "''")}'!${addr}` : addr;
  await clickIn(c.s, '', c.x!, `document.querySelector('#FormulaBar-NameBox-input')`, 'Name Box');
  await act.pressKey(c.s, SELECT_ALL);
  await typeText(c.s, target);
  await act.pressKey(c.s, 'Enter');
  const sel = await waitFor(async () => { const v = (await xState(c)).sel; return v && v.toUpperCase().replace(/\$/g, '') === addr.replace(/\$/g, '') ? v : undefined; }, 3000);
  const st = await xState(c);
  if (st.dialog) throw new CdpmError(`Excel showed a message: "${st.dialog}" (bad range or sheet name?).`);
  return sel ?? st.sel;
}

/** 문서 안 iframe 들을 주소로 크롬의 iframe 대상과 짝지어 연결한다 (DOM 트리로 못 찾을 때) */
async function childFramesBySrc(parent: Frame): Promise<Frame[]> {
  const frames = await ev<{ src: string; x: number; y: number }[]>(parent, `[...document.querySelectorAll('iframe')].filter((f) => f.getClientRects().length && f.src).map((f) => { const b = f.getBoundingClientRect(); return { src: f.src, x: b.x + f.clientLeft, y: b.y + f.clientTop }; })`).catch(() => []);
  const targets = await listFrameTargets(parent.s.slot).catch(() => []);
  const out: Frame[] = [];
  for (const f of frames) {
    const t = targets.find((x) => x.url === f.src) ?? targets.find((x) => f.src.startsWith(x.url) || x.url.startsWith(f.src.split('#')[0]));
    if (!t) continue;
    const s = await pageSession(parent.s.slot, t.id).catch(() => undefined);
    if (s) out.push({ s, ox: parent.ox + f.x, oy: parent.oy + f.y });
  }
  return out;
}

/**
 * 편집기 1번 줄. 화면 맨 위 줄을 1번 줄로 보면 안 된다: 창이 좁아 긴 코드가 접히고, 붙여넣은 뒤에는 아래로 스크롤돼 있어
 * 가운데 줄("Workbook) {")을 읽고 우리 스크립트를 사용자 스크립트로 착각했다 (실측). 줄 번호 "1" 과 같은 높이의 줄을 읽고, 안 보이면 맨 위로 올린다
 */
async function xFirstLine(c: SheetCtx, e: Frame): Promise<string> {
  const read = () => ev<string | null>(e, `(() => {
    const n = [...document.querySelectorAll('.monaco-editor .margin-view-overlays .line-numbers')].find((x) => x.textContent.trim() === '1');
    if (!n) return null;
    let row = n; while (row && row.parentElement && !row.parentElement.classList.contains('margin-view-overlays')) row = row.parentElement;
    const top = row && row.style.top;
    const v = top && [...document.querySelectorAll('.monaco-editor .view-lines .view-line')].find((l) => l.style.top === top);
    return v ? v.textContent.replace(/\u00a0/g, ' ').trim() : null;
  })()`);
  let t = await read();
  if (t !== null) return t;
  // 1번 줄이 안 그려져 있다(아래로 스크롤됨). 뒤 탭에서는 화면 그리기가 멈춰 있어 스크롤해도 줄이 다시 그려지지 않는다 (실측: 가짜·진짜 휠, Ctrl+Home 모두 화면은 그대로).
  // 대신 커서를 1번 줄에 두면 편집기의 입력칸(textarea)이 1번 줄부터 담는다 → 그 첫 줄을 읽는다. 먼저 편집기 코드 줄을 진짜로 한 번 누른다 (편집기가 포커스를 갖게)
  // 누를 점이 정말 코드 줄 위인지 확인한다 (위쪽 고정 줄·아래 출력 창 같은 덮개를 피해서)
  const at = await ev<{ x: number; y: number } | null>(e, `(() => {
    for (const l of [...document.querySelectorAll('.monaco-editor .view-lines .view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)) {
      const b = l.getBoundingClientRect();
      if (!b.height || b.top < 0 || b.bottom > innerHeight) continue;
      const x = b.left + Math.min(40, b.width / 2), y = b.top + b.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (hit && hit.closest('.view-lines')) return { x, y };
    }
    return null;
  })()`);
  if (!at) return '';
  const r = await act.clickAt(c.s, 'cdpm-sheet', undefined, Math.round(at.x + e.ox), Math.round(at.y + e.oy));
  trace.push(`Script editor (to read line 1) ${r.slice(0, 60)}`);
  // 진짜 키는 보내지 않는다: 실행 직후 엑셀이 포커스를 칸으로 가져가 Ctrl+Home 이 칸 선택을 A1 로 옮길 수 있다.
  // 편집기 입력칸에 직접 Ctrl+Home 을 보낸다 (전체 선택·붙여넣기와 같은 방식: 편집기가 받는다)
  await ev(e, `(() => {
    const ta = document.querySelector('.monaco-editor textarea');
    if (!ta) return;
    ta.focus();
    const mac = /Mac/.test(navigator.platform);
    ta.dispatchEvent(new KeyboardEvent('keydown', mac ? { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, which: 38, metaKey: true, bubbles: true, cancelable: true } : { key: 'Home', code: 'Home', keyCode: 36, which: 36, ctrlKey: true, bubbles: true, cancelable: true }));
  })()`);
  const lineFromTa = () => ev<string | null>(e, `(() => { const ta = document.querySelector('.monaco-editor textarea'); return ta && ta.selectionStart === 0 && ta.value ? ta.value.split('\\n')[0].replace(/\\u00a0/g, ' ').trim() : null; })()`);
  // 뒤 탭은 타이머가 1초에 한 번꼴로 느려져 입력칸이 늦게 바뀐다 → 커서가 맨 앞(0)에 올 때까지 기다린다
  const got = await waitFor(() => lineFromTa().then((v) => v ?? undefined), 4000, 300);
  if (got === undefined) trace.push(`line 1 not read (focus ${await ev<string>(e, `(document.activeElement && document.activeElement.tagName) || '-'`).catch(() => '?')})`);
  return got ?? '';
}

/** CDPM 스크립트 이름: 매번 새 스크립트를 만들지 않고 이 하나를 찾아 다시 쓴다 (OneDrive 에 스크립트가 쌓이지 않게) */
const TOOL_SCRIPT = 'CDPM sheet tool';
const PANE_SEL = `document.querySelector('[data-testid=testId-CodeEditor], [data-testid=testId-Backstage], [data-testid=testId-EditorHeaderCardRunButton]')`;

/**
 * 스크립트 창 안 입력칸(이름·거르기)에 값을 넣는다. 키보드로 치면 안 된다: 스크립트를 돌린 뒤 엑셀이 키보드 포커스를
 * 칸(격자)으로 가져가서, 친 글이 시트 칸에 들어갔다 (실측). React 입력칸이라 값 setter + input 이벤트로 넣고, enter 면 Enter 키 이벤트도.
 */
async function xSetInput(f: Frame, inputExpr: string, value: string, enter: boolean): Promise<string> {
  return ev<string>(f, `(() => {
    const i = ${inputExpr};
    if (!i) return '(no input)';
    i.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)});
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
    ${enter ? `for (const t of ['keydown', 'keypress', 'keyup']) i.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));` : ''}
    return i.value;
  })()`);
}

/** 창이 열리며 미끄러져 들어오는 중에는 위치가 바뀐다 → 두 번 재서 같을 때까지 기다린 창 (눌러야 할 때) */
async function xSettledPane(c: SheetCtx): Promise<Frame | undefined> {
  let prev: Frame | undefined;
  for (let i = 0; i < 12; i++) {
    const f = await xPaneFrame(c);
    if (f && prev && Math.abs(f.ox - prev.ox) < 1 && Math.abs(f.oy - prev.oy) < 1) return f;
    prev = f;
    await sleep(250);
  }
  return prev;
}

/** Office 스크립트 창 iframe (목록이든 편집기든) */
async function xPaneFrame(c: SheetCtx): Promise<Frame | undefined> {
  const seen = new Set<string>();
  for (const f of [...await childFrames(c.x!), ...await childFramesBySrc(c.x!)]) {
    const key = `${f.s.targetId}:${f.frameId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (await ev<boolean>(f, `!!${PANE_SEL}`, 4000).catch(() => false)) return f;
  }
  return undefined;
}
const isEditorView = (f: Frame) => ev<boolean>(f, `!!document.querySelector('[data-testid=testId-EditorHeaderCardRunButton]') && !!document.querySelector('.monaco-editor textarea')`, 4000).catch(() => false);
const isListView = (f: Frame) => ev<boolean>(f, `!![...document.querySelectorAll('[data-testid=testId-Backstage]')].find((e) => e.getClientRects().length)`, 4000).catch(() => false);

/** 리본의 스크립트 보기 → 최근 스크립트 로 스크립트 목록 창을 연다 */
async function xOpenList(c: SheetCtx): Promise<Frame> {
  const sel = await ev<string>(c.x!, `(document.querySelector('#Automate') || {}).getAttribute ? document.querySelector('#Automate').getAttribute('aria-selected') : 'missing'`);
  if (sel === 'missing') throw new CdpmError('This Excel has no Automate tab (Office Scripts are not available for this account/file), so CDPM cannot run scripts here. Use the normal tools (browser_snapshot, browser_click, browser_type) instead.');
  if (sel !== 'true') await clickIn(c.s, '', c.x!, `document.querySelector('#Automate')`, 'Automate tab');
  if (!(await waitFor(() => ev<boolean>(c.x!, `!!document.querySelector('#AutomateGroupViewScripts')`), 4000))) throw new CdpmError('The "View Scripts" button did not appear on the Automate tab.');
  // 키보드(↓ Enter)는 쓰지 않는다: 포커스가 메뉴에 없으면 Enter 가 리본의 "새 스크립트"를 눌러 스크립트 파일이 생겼다 (실측).
  // 보이는 메뉴 항목만 마우스로 누르고(같은 표시의 숨은 복사본이 화면 왼쪽 위에도 있다), 목록이 뜰 때까지 확인한다
  const RECENT = `[...document.querySelectorAll('[data-unique-id=Ribbon-AutomateRecentScripts]')].find((e) => e.getClientRects().length && e.getBoundingClientRect().top > 60)`;
  const menuOpen = () => ev<boolean>(c.x!, `!!(${RECENT})`);
  const listed = () => waitFor(async () => { const x = await xPaneFrame(c); return x && await isListView(x) ? x : undefined; }, 6000, 400);
  for (let i = 0; i < 3; i++) {
    if (!(await menuOpen())) {
      await clickIn(c.s, '', c.x!, `document.querySelector('#AutomateGroupViewScripts')`, 'View Scripts');
      if (!(await waitFor(menuOpen, 4000))) continue;
      await sleep(400);
    }
    await clickIn(c.s, '', c.x!, RECENT, 'Recent scripts');
    if (await listed()) break;
  }
  const f = await waitFor(async () => { const x = await xPaneFrame(c); return x && await isListView(x) ? x : undefined; }, 30_000, 500);
  if (!f) throw new CdpmError(`The Office Scripts list did not open within 30s.${traceNote()}`);
  return f;
}

/** CDPM 이 쓰는 스크립트 편집기를 연다. 이미 만든 "CDPM sheet tool" 을 찾아 다시 쓰고, 없을 때만 한 번 만든다. 사용자 스크립트는 건드리지 않는다 */
async function xOpenEditor(c: SheetCtx): Promise<Frame> {
  let p = await xPaneFrame(c);
  if (p && await isEditorView(p)) {
    const line1 = await xFirstLine(c, p);
    if (line1.startsWith(SCRIPT_MARK)) return p;
    // 사용자 스크립트가 열려 있다: 저장 안 한 변경이 있으면 건드리지 않고 멈춘다
    const dirty = await ev<boolean>(p, `(() => { const b = document.querySelector('[data-testid=testId-EditorHeaderCardSaveButton]'); return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'; })()`).catch(() => false);
    if (dirty) throw new CdpmError(`The Office Scripts pane shows one of the user's scripts with unsaved changes (its first line: "${line1.slice(0, 50)}"), so CDPM left it alone. Ask the user to save or close it, then call again.${traceNote()}`);
    await clickIn(c.s, '', p, `document.querySelector('[data-testid=testId-DetailsPageBackButton]')`, 'Back to all scripts');
    p = (await waitFor(async () => { const x = await xPaneFrame(c); return x && await isListView(x) ? x : undefined; }, 10_000, 400)) ?? undefined;
  }
  if (!p || !(await isListView(p))) await xOpenList(c);
  p = await xSettledPane(c);
  if (!p || !(await isListView(p))) throw new CdpmError('The Office Scripts list is not showing.');
  // 목록(최근 스크립트)의 이름은 믿을 수 없다: 이름을 바꿔도, 지워도 옛 이름으로 남는다 (실측). 항목마다 OneDrive 항목 ID 가 붙어 있으니 ID 로 찾는다.
  // 거르기 칸은 쓰지 않는다 (이름으로 거르면 옛 이름으로 남은 우리 항목이 숨는다)
  await xSetInput(p, `[...document.querySelectorAll('[data-testid=testId-Backstage] input')].find((e) => e.getClientRects().length)`, '', false).catch(() => undefined);
  await sleep(500);
  if (toolItemId) { const e = await xTryOpen(c, cardsById(toolItemId)); if (e) return e; }
  const od = await odOpen(c);
  try {
    const files = await od.files();
    const mine = files.find((f) => f.name === `${TOOL_SCRIPT}.osts`);
    if (mine) {
      toolItemId = await od.itemId(mine);
      const e = await xTryOpen(c, cardsById(toolItemId));
      if (e) return e;
      // 있는데 목록에 없다 (다른 PC·브라우저에서 만든 경우 등): 새로 만들지 않는다
      throw new CdpmError(`The "${TOOL_SCRIPT}" script is in the user's OneDrive but not in this Excel's Office Scripts list. Ask the user to open it once (Automate → View Scripts → ${TOOL_SCRIPT}), then call again. CDPM does not make a second copy.`);
    }
    return await xCreateTool(c, od, files);
  } finally { await od.close(); }
}

/** 이 프로세스에서 알아낸 CDPM 스크립트의 OneDrive 항목 ID (다음부터는 파일 API 없이 목록에서 바로 찾는다) */
let toolItemId: string | undefined;
const cardsById = (id: string) => `[...document.querySelectorAll('[data-testid^="testId-scriptItem_"]')].filter((e) => e.getClientRects().length && decodeURIComponent(e.getAttribute('data-testid')).endsWith('/' + ${JSON.stringify(id)}))`;

/** 목록에서 그 항목의 편집을 눌러 편집기를 연다. 지운 스크립트(목록에 남아 있음)면 "찾을 수 없습니다" 알림 → 다음 항목. 없으면 undefined */
async function xTryOpen(c: SheetCtx, cards: string): Promise<Frame | undefined> {
  for (let k = 0; k < 4; k++) {
    const p = await xSettledPane(c);
    if (!p || !(await isListView(p)) || !(await ev<boolean>(p, `${cards}.length > 0`))) return undefined;
    await clickIn(c.s, '', p, `${cards}[0].querySelector('[data-testid=testId-DetailsPageEditButton]')`, `Edit "${TOOL_SCRIPT}"`);
    const got = await waitFor(async () => {
      const x = await xPaneFrame(c);
      if (!x) return undefined;
      if (await isEditorView(x)) return 'editor';
      return (await ev<boolean>(x, `(() => { const m = document.querySelector('[data-testid=testId-MainReduxMessageBar]'); return !!m && m.innerText.trim().length > 0; })()`).catch(() => false)) ? 'missing' : undefined;
    }, 40_000, 500);
    if (got === 'editor') return (await xSettledPane(c)) ?? p;
    if (got !== 'missing') throw new CdpmError(`Found the "${TOOL_SCRIPT}" script but it did not open in the editor. Call again.${traceNote()}`);
    await sleep(800);
  }
  return undefined;
}

/** 새 스크립트를 하나 만들고 OneDrive 파일 이름을 CDPM sheet tool 로 */
async function xCreateTool(c: SheetCtx, od: OneDrive, before: OdFile[]): Promise<Frame> {
  let p = (await xPaneFrame(c))!;
  p = (await xSettledPane(c)) ?? p;
  // 없으면 한 번만 만든다: 창의 새 스크립트 → 코드 편집기에서 만들기
  await clickIn(c.s, '', p, `document.querySelector('[data-testid=testId-BackstageHeaderCreateNewButton]')`, 'New script (pane)');
  const first = `[...document.querySelectorAll('[role=menu] [role=menuitem]')].find((e) => e.getClientRects().length)`;
  if (!(await waitFor(() => ev<boolean>(p!, `!!(${first})`), 3000))) throw new CdpmError(`The new-script menu did not open.${traceNote()}`);
  await sleep(300);
  await clickIn(c.s, '', p, first, 'Create in Code Editor');
  const e = await waitFor(async () => { const x = await xPaneFrame(c); return x && await isEditorView(x) ? x : undefined; }, 30_000, 500);
  if (!e) throw new CdpmError(`The Office Scripts code editor did not open within 30s.${traceNote()}`);
  toolItemId = await xNameNewScript(od, before);
  return e;
}

interface OdFile { id: number; name: string; list: string }
interface OneDrive { files(): Promise<OdFile[]>; rename(f: OdFile, name: string): Promise<string>; itemId(f: OdFile): Promise<string>; close(): Promise<void> }

/** OneDrive(개인 사이트) 문서에서 돌릴 파일 API 코드. BASE = /personal/… 경로 */
const OD_FILES = `(async () => {
  const H = { accept: 'application/json;odata=nometadata' };
  const lists = await (await fetch(BASE + "/_api/web/lists?$filter=BaseTemplate eq 700&$select=Id", { headers: H })).json();
  if (!lists.value) throw new Error('OneDrive lists: ' + JSON.stringify(lists).slice(0, 150));
  const out = [];
  for (const l of lists.value) {
    const r = await (await fetch(BASE + "/_api/web/lists(guid'" + l.Id + "')/items?$select=Id,FileLeafRef&$filter=File_x0020_Type eq 'osts'&$top=5000", { headers: H })).json();
    for (const i of r.value || []) out.push({ id: i.Id, name: i.FileLeafRef, list: l.Id });
  }
  return out;
})()`;
const odRename = (f: OdFile, name: string) => `(async () => {
  const H = { accept: 'application/json;odata=nometadata' };
  const digest = (await (await fetch(BASE + '/_api/contextinfo', { method: 'POST', headers: H })).json()).FormDigestValue;
  const r = await fetch(BASE + "/_api/web/lists(guid'${f.list}')/items(${f.id})/ValidateUpdateListItem", { method: 'POST', headers: { ...H, 'content-type': 'application/json;odata=nometadata', 'X-RequestDigest': digest }, body: JSON.stringify({ formValues: [{ FieldName: 'FileLeafRef', FieldValue: ${JSON.stringify(name)} }], bNewDocumentUpdate: false }) });
  const j = await r.json().catch(() => ({}));
  const v = (j.value || [])[0];
  return r.ok && v && !v.HasException ? 'ok' : 'HTTP ' + r.status + ' ' + ((v && v.ErrorMessage) || '');
})()`;

/** 목록 항목에 붙는 OneDrive 항목 ID (01… 형식) */
const odItemId = (f: OdFile) => `(async () => {
  const r = await fetch(BASE + "/_api/v2.0/sites/root/lists/${f.list}/items/${f.id}/driveItem?$select=id", { headers: { accept: 'application/json' } });
  const j = await r.json();
  if (!j.id) throw new Error('driveItem: HTTP ' + r.status);
  return j.id;
})()`;

/**
 * 사용자 OneDrive 의 파일 API 를 쓸 곳을 연다 (Office 스크립트는 OneDrive 의 .osts 파일).
 * 엑셀 파일이 그 OneDrive 에 있으면 그 페이지에서 바로. 팀 사이트 파일이면 OneDrive 는 다른 주소라(…-my.sharepoint.com) 페이지에서 부를 수 없다
 * (다른 출처, 틀에 넣기도 막힘: 실측) → OneDrive 주소를 뒤 탭으로 잠깐 열어 거기서 부르고 닫는다 (포커스·화면은 그대로)
 */
async function odOpen(c: SheetCtx): Promise<OneDrive> {
  const where = await ev<{ host: string; personal: string | null }>(c.top, `({ host: location.hostname, personal: (location.pathname.match(new RegExp('/personal/[^/]+')) || [null])[0] })`);
  if (where.host.endsWith('-my.sharepoint.com') && where.personal) {
    const run = <T>(js: string) => ev<T>(c.top, js.replace('(async () => {', `(async () => { const BASE = ${JSON.stringify(where.personal)};`), 20_000);
    return { files: () => run<OdFile[]>(OD_FILES), rename: (f, n) => run<string>(odRename(f, n)), itemId: (f) => run<string>(odItemId(f)), close: async () => {} };
  }
  if (!where.host.endsWith('.sharepoint.com')) throw new CdpmError(`This Excel is not on SharePoint/OneDrive (${where.host}), so CDPM cannot keep its Office script tidy here. Do it by hand.`);
  const me = await ev<string>(c.top, `(async () => { const r = await fetch('/_api/SP.UserProfiles.PeopleManager/GetMyProperties?$select=PersonalUrl', { headers: { accept: 'application/json;odata=nometadata' } }); return (await r.json()).PersonalUrl || ''; })()`, 15_000).catch(() => '');
  const u = me ? new URL(me) : undefined;
  if (!u || !u.hostname.endsWith('-my.sharepoint.com')) throw new CdpmError('Could not find the user\'s OneDrive address (where Office scripts are kept).');
  const personal = u.pathname.replace(/\/$/, '');
  const browser = await browserConnection(c.s.slot);
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', background: true }, 5000);
  const close = async () => { await browser.send('Target.closeTarget', { targetId }, 5000).catch(() => undefined); };
  try {
    const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }, 5000);
    // 가벼운 API 주소 (앱 화면이 아니라 글 한 줄): 문서의 출처만 OneDrive 면 된다
    await browser.send('Page.navigate', { url: `${u.origin}${personal}/_api/web/title` }, 10_000, sessionId);
    const evalIn = async <T>(js: string, ms = 20_000): Promise<T> => {
      const r = await browser.send<{ result?: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true }, ms, sessionId);
      if (r.exceptionDetails) throw new CdpmError(`OneDrive file API failed: ${(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).split('\n')[0]}`);
      return r.result?.value as T;
    };
    const ready = await waitFor(() => evalIn<boolean>(`location.hostname === ${JSON.stringify(u.hostname)} && document.readyState === 'complete'`, 3000).catch(() => false), 15_000, 300);
    if (!ready) throw new CdpmError('Could not open the user\'s OneDrive (where Office scripts are kept).');
    const run = <T>(js: string) => evalIn<T>(js.replace('(async () => {', `(async () => { const BASE = ${JSON.stringify(personal)};`));
    return { files: () => run<OdFile[]>(OD_FILES), rename: (f, n) => run<string>(odRename(f, n)), itemId: (f) => run<string>(odItemId(f)), close };
  } catch (err) { await close(); throw err; }
}

/**
 * 방금 만든 스크립트("스크립트 N")를 OneDrive 파일 API 로 "CDPM sheet tool" 로 바꾼다.
 * 스크립트 창의 이름 바꾸기는 쓰지 않는다: 새 이름으로 사본을 만들고 옛 파일을 남긴다 (실측: 스크립트가 쌓였다). 파일 API 는 같은 파일의 이름만 바꾼다
 */
async function xNameNewScript(od: OneDrive, before: OdFile[]): Promise<string | undefined> {
  const old = new Set(before.map((f) => `${f.list}:${f.id}`));
  const added = await waitFor(async () => {
    const a = (await od.files()).filter((f) => !old.has(`${f.list}:${f.id}`));
    return a.length ? a : undefined;
  }, 20_000, 1000);
  if (!added || added.length !== 1) throw new CdpmError(`Made a new Office script but could not tell which OneDrive file it is (${added ? added.map((f) => f.name).join(', ') : 'none appeared'}), so it was not renamed to "${TOOL_SCRIPT}". Tell the user.`);
  const f = added[0];
  const res = await od.rename(f, TOOL_SCRIPT).catch((err) => String(err));
  if (res !== 'ok') throw new CdpmError(`Made a new Office script ("${f.name}") but could not rename it to "${TOOL_SCRIPT}": ${res}. Tell the user.`);
  trace.push(`new script ${f.name} → ${TOOL_SCRIPT}.osts`);
  return od.itemId(f).catch(() => undefined);
}

/** 편집기 내용을 통째로 바꾼다 (가짜 전체 선택 + 붙여넣기: 자동 괄호·들여쓰기가 끼어들지 않음) */
async function xSetCode(c: SheetCtx, e: Frame, code: string) {
  // 편집기를 막 연 직후에는 줄이 아직 안 그려져 있다
  if (!(await waitFor(() => ev<boolean>(e, `[...document.querySelectorAll('.monaco-editor .view-line')].some((l) => { const b = l.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight; })`), 15_000, 300))) throw new CdpmError('The script editor did not finish loading.');
  // 편집기가 진짜 포커스를 가져야 붙여넣기를 받는다 (스크립트로 focus 만 하면 다른 사이트 iframe 이라 안 먹음: 실측) → 한 번 진짜로 누른다
  await clickIn(c.s, '', e, `[...document.querySelectorAll('.monaco-editor .view-line')].filter((l) => { const b = l.getBoundingClientRect(); return b.height && b.top >= 0 && b.bottom <= innerHeight; }).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0] || document.querySelector('.monaco-editor .view-lines')`, 'Script editor');
  await sleep(200);
  await ev(e, `(async () => {
    const ta = document.querySelector('.monaco-editor textarea');
    ta.focus();
    const mac = /Mac/.test(navigator.platform);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', keyCode: 65, which: 65, ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 150));
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(code)});
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 400));
  })()`);
  const first = await xFirstLine(c, e);
  if (!first.startsWith(SCRIPT_MARK)) throw new CdpmError(`The script code did not go into the editor (first line is "${first.slice(0, 60)}").`);
}

const LOG_EXPR = `[...document.querySelectorAll('[class*=LogItem__LogEntry], [role=listitem]')].filter((e) => e.getClientRects().length && e.closest('[class*=Console], [class*=BottomPanel]')).map((e) => e.innerText.trim())`;

/** 엑셀 스크립트를 돌리고 main 이 돌려준 값을 받는다 (본문은 workbook 을 쓰고 return 한 값을 JSON 으로 돌려줌) */
async function xRun(c: SheetCtx, body: string, timeoutSec: number): Promise<{ value: unknown; logs: string[] }> {
  const e = await xOpenEditor(c);
  const nonce = `CDPM${randomBytes(4).toString('hex')}`;
  const code = `${SCRIPT_MARK} (CDPM이 만든 스크립트입니다. CDPM이 다시 덮어씁니다)
// 본문은 이름 있는 함수에 둔다: Office 스크립트는 엑셀 API 를 부르는 함수를 비동기로 바꾸는데, 익명 함수를 바로 부르면 Promise 가 나와 결과가 {} 가 된다 (실측)
function cdpmBody(workbook: ExcelScript.Workbook) {
${body}
}
function main(workbook: ExcelScript.Workbook) {
  const __n = "${nonce}";
  try {
    const __json: string = JSON.stringify(cdpmBody(workbook) ?? null);
    for (let i = 0; i < __json.length; i += 3000) console.log(__n + " P " + __json.slice(i, i + 3000));
    console.log(__n + " OK");
  } catch (e) {
    console.log(__n + " ERR " + String((e as Error).message ?? e));
  }
}
`;
  await xSetCode(c, e, code);
  const before = await ev<string[]>(e, LOG_EXPR).catch(() => []);
  await clickIn(c.s, '', e, `document.querySelector('[data-testid=testId-EditorHeaderCardRunButton], [data-automation-id=testId-EditorHeaderCardRunButton]')`, 'Run button');
  const started = Date.now();
  let quietSince = 0, lastSig = JSON.stringify(before);
  for (;;) {
    const logs = await ev<string[]>(e, LOG_EXPR).catch(() => [] as string[]);
    const mine = logs.filter((l) => l.includes(nonce));
    const err = mine.find((l) => l.includes(`${nonce} ERR `));
    if (err) throw new CdpmError(`Excel script error: ${err.slice(err.indexOf(' ERR ') + 5)}`);
    if (mine.some((l) => l.endsWith(`${nonce} OK`))) {
      const json = mine.filter((l) => l.includes(`${nonce} P `)).map((l) => l.slice(l.indexOf(' P ') + 3)).join('');
      let value: unknown = null;
      try { value = JSON.parse(json || 'null'); } catch { value = json; }
      return { value, logs: logs.filter((l) => !l.includes(nonce)) };
    }
    const sig = JSON.stringify(logs);
    if (sig !== lastSig) { lastSig = sig; quietSince = Date.now(); }
    // 우리 표시 없이 출력이 바뀌고 잠잠해지면 = 문법 오류 등으로 시작도 못 함
    if (quietSince && !mine.length && Date.now() - quietSince > 2500 && logs.length) throw new CdpmError(`Excel script did not run: ${logs.slice(-3).join(' | ')}`);
    if (Date.now() - started > timeoutSec * 1000) throw new CdpmError(`Excel script did not finish within ${timeoutSec}s (it may still be running; check the Office Scripts pane).`);
    await sleep(400);
  }
}

const jsArr = (v: unknown) => JSON.stringify(v);
function xSheetExpr(sheet?: string) {
  return sheet ? `const ws = workbook.getWorksheet(${JSON.stringify(sheet)}); if (!ws) throw new Error("No sheet named " + ${JSON.stringify(sheet)} + ". Sheets: " + workbook.getWorksheets().map((w) => w.getName()).join(", "));`
    : 'const ws = workbook.getActiveWorksheet();';
}

async function xRead(c: SheetCtx, range: string | undefined, formulas: boolean, timeout: number): Promise<string> {
  const { sheet, addr } = range ? splitRange(range) : { sheet: undefined, addr: '' };
  const { value } = await xRun(c, `${xSheetExpr(sheet)}
const r = ${addr ? `ws.getRange(${JSON.stringify(addr)})` : 'ws.getUsedRange(true)'};
if (!r) return { sheet: ws.getName(), empty: true };
const merged: string[] = [];
try { const m: ExcelScript.RangeAreas = r.getMergedAreas(); if (m) merged.push(m.getAddress()); } catch (e) { }
return { sheet: ws.getName(), address: r.getAddress(), texts: r.getTexts(), formulas: ${formulas} ? r.getFormulas() : null, merged: merged };`, timeout);
  const v = value as { sheet: string; empty?: boolean; address?: string; texts?: string[][]; formulas?: unknown[][] | null; merged?: string[] };
  if (v.empty) return `Excel: sheet "${v.sheet}" has no data.`;
  const a = (v.address ?? '').split('!').pop() ?? '';
  const tl = topLeft(a);
  const cells = (v.texts ?? []).map((r) => r.map((x) => String(x ?? '')));
  const grid = renderGrid(cells, tl.r, tl.c);
  const errors: string[] = [];
  cells.forEach((row, i) => row.forEach((x, k) => { if (ERR_RE.test(x)) errors.push(`${colName(tl.c + k)}${tl.r + i} ${x}`); }));
  const fm: string[] = [];
  (v.formulas ?? []).forEach((row, i) => row.forEach((f, k) => { if (typeof f === 'string' && f.startsWith('=')) fm.push(`${colName(tl.c + k)}${tl.r + i} ${f}`); }));
  return [
    `Excel · sheet "${v.sheet}" · ${a} (${cells.length} row(s); values as displayed)`,
    v.merged?.length ? `merged ranges start at: ${v.merged.flatMap((m) => m.split(',')).map((m) => m.split('!').pop()!.trim()).join(', ')} (Excel scripts give only the top-left cell of each; a merged range shows its value there)` : '',
    errors.length ? `errors: ${errors.join(', ')}` : '',
    grid.text,
    formulas ? (fm.length ? `formulas:\n${fm.join('\n')}` : 'formulas: none') : '',
  ].filter(Boolean).join('\n');
}

async function xWrite(c: SheetCtx, range: string, values: Cell[][], replaceMerged: boolean, timeout: number): Promise<string> {
  const { sheet, addr } = splitRange(range);
  const start = addr.split(':')[0];
  const rows = values.length, cols = Math.max(...values.map((r) => r.length));
  const target = rangeFrom(start, rows, cols);
  const grid = values.map((r) => Array.from({ length: cols }, (_, k) => { const v = r[k]; return v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v); }));
  const { value } = await xRun(c, `${xSheetExpr(sheet)}
const r = ws.getRange(${JSON.stringify(target)});
${replaceMerged ? '' : `let mergedAt: string = ""; try { const m: ExcelScript.RangeAreas = r.getMergedAreas(); if (m) mergedAt = m.getAddress(); } catch (e) { } if (mergedAt) throw new Error("MERGED " + mergedAt);`}
const data: string[][] = ${jsArr(grid)};
r.setFormulas(data);
return { sheet: ws.getName(), address: r.getAddress(), texts: r.getTexts() };`, timeout).catch((e: Error) => {
    if (/MERGED /.test(e.message)) throw new CdpmError(`Not written: ${target} has merged cells (${e.message.replace(/^.*MERGED /, '')}). Write elsewhere, or call again with replace_merged: true.`);
    throw e;
  });
  const v = value as { sheet: string; address: string; texts: string[][] };
  const diffs: string[] = [], errors: string[] = [];
  const tl = parseCell(start)!;
  grid.forEach((row, i) => row.forEach((w, k) => {
    const shown = v.texts?.[i]?.[k] ?? '';
    const a = `${colName(tl.c + k)}${tl.r + i}`;
    if (ERR_RE.test(shown)) { errors.push(`${a} ${shown}`); return; }
    const want = String(w);
    if (want.startsWith('=')) return;
    const norm = (x: string) => x.replace(/^'/, '').replace(/[\s,]/g, '');
    if (norm(want) !== norm(shown)) diffs.push(`${a} "${want}" → shown "${shown}"`);
  }));
  return [
    `Excel: wrote ${rows}×${cols} cell(s) at ${v.address.split('!').pop()} on sheet "${v.sheet}" (read back to check).`,
    errors.length ? `[formula errors] ${errors.join(', ')}` : '',
    diffs.length ? `[shown differently] ${diffs.slice(0, 20).join('; ')}${diffs.length > 20 ? ` … +${diffs.length - 20}` : ''} (Excel converts input like "00123" → 123; start text with ' to keep it as typed)` : '',
  ].filter(Boolean).join('\n');
}

async function xMerge(c: SheetCtx, range: string, how: 'all' | 'rows' | 'columns' | 'unmerge', confirm: boolean, timeout: number): Promise<string> {
  const { sheet, addr } = splitRange(range);
  if (how !== 'unmerge' && !confirm) {
    const { value } = await xRun(c, `${xSheetExpr(sheet)}\nconst r = ws.getRange(${JSON.stringify(addr)});\nreturn { address: r.getAddress(), texts: r.getTexts() };`, timeout);
    const v = value as { address: string; texts: string[][] };
    const tl = topLeft(v.address.split('!').pop() ?? addr);
    const lost = lostByMerge(v.texts.map((r) => r.map(String)), how, tl.r, tl.c);
    if (lost.length) throw new CdpmError(`Not merged: merging ${addr} keeps only the top-left value${how === 'all' ? '' : ' of each ' + (how === 'rows' ? 'row' : 'column')} and deletes ${lost.length} other value(s): ${lost.slice(0, 10).join(', ')}${lost.length > 10 ? ' …' : ''}. Call again with confirm: true to merge anyway.`);
  }
  const op = how === 'unmerge' ? 'r.unmerge();'
    : how === 'all' ? 'r.merge(false);'
    : how === 'rows' ? 'r.merge(true);'
    : 'for (let i = 0; i < r.getColumnCount(); i++) r.getColumn(i).merge(false);';
  const { value } = await xRun(c, `${xSheetExpr(sheet)}\nconst r = ws.getRange(${JSON.stringify(addr)});\n${op}\nconst m: ExcelScript.RangeAreas = r.getMergedAreas();\nreturn { sheet: ws.getName(), merged: m ? m.getAddress() : "" };`, timeout);
  const v = value as { sheet: string; merged: string };
  const starts = v.merged ? v.merged.split(',').map((x) => x.split('!').pop()!.trim()).join(', ') : 'none';
  return `Excel: ${how === 'unmerge' ? 'unmerged' : how === 'all' ? 'merged' : how === 'rows' ? 'merged each row of' : 'merged each column of'} ${addr} on sheet "${v.sheet}". Merged ranges there now start at: ${starts}.`;
}

async function xFormat(c: SheetCtx, range: string, f: SheetFormat, timeout: number): Promise<string> {
  const { sheet, addr } = splitRange(range);
  const L: string[] = [];
  const hex = (x: string) => { const h = x.replace(/^#?/, '#'); if (!/^#[0-9a-fA-F]{6}$/.test(h)) throw new CdpmError(`Give colors as #RRGGBB (got "${x}").`); return JSON.stringify(h); };
  if (f.bold !== undefined) L.push(`fmt.getFont().setBold(${f.bold});`);
  if (f.italic !== undefined) L.push(`fmt.getFont().setItalic(${f.italic});`);
  if (f.underline !== undefined) L.push(`fmt.getFont().setUnderline(${f.underline ? 'ExcelScript.RangeUnderlineStyle.single' : 'ExcelScript.RangeUnderlineStyle.none'});`);
  if (f.strikethrough !== undefined) L.push(`fmt.getFont().setStrikethrough(${f.strikethrough});`);
  if (f.font) L.push(`fmt.getFont().setName(${JSON.stringify(f.font)});`);
  if (f.size !== undefined) L.push(`fmt.getFont().setSize(${Number(f.size)});`);
  if (f.color) L.push(`fmt.getFont().setColor(${hex(f.color)});`);
  if (f.fill) L.push(`fmt.getFill().setColor(${hex(f.fill)});`);
  if (f.align) L.push(`fmt.setHorizontalAlignment(ExcelScript.HorizontalAlignment.${f.align});`);
  if (f.valign) L.push(`fmt.setVerticalAlignment(ExcelScript.VerticalAlignment.${({ top: 'top', middle: 'center', bottom: 'bottom' } as const)[f.valign]});`);
  if (f.wrap !== undefined) L.push(`fmt.setWrapText(${f.wrap});`);
  // 콜백 안에서 엑셀 API 를 부르면 Office 스크립트가 그 콜백을 비동기로 바꿔 값이 깨진다 → 개수는 먼저 받아 반복문으로
  if (f.number_format) L.push(`{ const nr: number = r.getRowCount(); const nc: number = r.getColumnCount(); const nf: string[][] = []; for (let i = 0; i < nr; i++) { const row: string[] = []; for (let k = 0; k < nc; k++) row.push(${JSON.stringify(f.number_format)}); nf.push(row); } r.setNumberFormats(nf); }`);
  if (f.borders) {
    const edges = f.borders === 'outer' ? ['edgeTop', 'edgeBottom', 'edgeLeft', 'edgeRight'] : ['edgeTop', 'edgeBottom', 'edgeLeft', 'edgeRight', 'insideHorizontal', 'insideVertical'];
    L.push(`for (const e of [${edges.map((x) => `ExcelScript.BorderIndex.${x}`).join(', ')}]) { const b = fmt.getRangeBorder(e); b.setStyle(ExcelScript.BorderLineStyle.${f.borders === 'none' ? 'none' : 'continuous'}); ${f.borders !== 'none' && f.border_color ? `b.setColor(${hex(f.border_color)});` : ''} }`);
  }
  if (f.col_width !== undefined) L.push(`fmt.setColumnWidth(${Number(f.col_width) * 0.75});`);
  if (f.row_height !== undefined) L.push(`fmt.setRowHeight(${Number(f.row_height) * 0.75});`);
  if (f.gridlines !== undefined) L.push(`ws.setShowGridlines(${f.gridlines});`);
  if (!L.length) return 'Excel: nothing to format (no format fields given).';
  const { value } = await xRun(c, `${xSheetExpr(sheet)}\nconst r = ws.getRange(${JSON.stringify(addr)});\nconst fmt = r.getFormat();\n${L.join('\n')}\nreturn { sheet: ws.getName(), address: r.getAddress() };`, timeout);
  const v = value as { sheet: string; address: string };
  return `Excel: formatted ${v.address.split('!').pop()} on sheet "${v.sheet}": ${Object.entries(f).map(([k, x]) => `${k} ${x}`).join(', ')}.`;
}

async function xSheet(c: SheetCtx, op: NonNullable<SheetArgs['sheet_op']>, name: string | undefined, newName: string | undefined, confirm: boolean, timeout: number): Promise<string> {
  if (op === 'list') {
    const st = await xState(c);
    return `Excel sheets (* = active): ${st.sheets.map((t) => (t.active ? `*${t.name}` : t.name)).join(', ')}`;
  }
  if (op === 'delete' && !confirm) throw new CdpmError(`Not deleted: deleting sheet "${name}" removes all its data. Call again with confirm: true.`);
  if (op !== 'add' && !name) throw new CdpmError(`sheet_op ${op} needs name.`);
  const body = op === 'switch' ? `const ws = workbook.getWorksheet(${JSON.stringify(name)}); if (!ws) throw new Error("No sheet named ${name}"); ws.activate();`
    : op === 'add' ? `if (${JSON.stringify(name ?? '')} && workbook.getWorksheet(${JSON.stringify(name ?? '')})) throw new Error("A sheet named ${name} already exists"); const ws = workbook.addWorksheet(${name ? JSON.stringify(name) : ''}); ws.activate();`
    : op === 'rename' ? `const ws = workbook.getWorksheet(${JSON.stringify(name)}); if (!ws) throw new Error("No sheet named ${name}"); ws.setName(${JSON.stringify(newName ?? '')});`
    : `const ws = workbook.getWorksheet(${JSON.stringify(name)}); if (!ws) throw new Error("No sheet named ${name}"); if (workbook.getWorksheets().length < 2) throw new Error("A workbook must keep one sheet"); ws.delete();`;
  const { value } = await xRun(c, `${body}\nreturn workbook.getWorksheets().map((w) => w.getName());`, timeout);
  return `Excel: ${op} done. Sheets: ${(value as string[]).join(', ')}`;
}

async function xFilter(c: SheetCtx, cell: string, keep: string[] | undefined, off: boolean, timeout: number): Promise<string> {
  const { sheet, addr } = splitRange(cell);
  if (off) {
    await xRun(c, `${xSheetExpr(sheet)}\nws.getAutoFilter().remove();\nreturn null;`, timeout);
    return 'Excel: removed the filter (all rows show again).';
  }
  const { value } = await xRun(c, `${xSheetExpr(sheet)}
const h = ws.getRange(${JSON.stringify(addr)});
const table = h.getSurroundingRegion();
const col = h.getColumnIndex() - table.getColumnIndex();
const keep: string[] = ${JSON.stringify(keep ?? [])};
const texts: string[][] = table.getColumn(col).getTexts();
const vals: string[] = [];
for (let i = 1; i < texts.length; i++) vals.push(texts[i][0]);
if (keep.length) {
  const missing: string[] = keep.filter((k) => !vals.includes(k));
  if (missing.length) throw new Error("Not in this column's values: " + missing.join(", ") + ". Values: " + [...new Set(vals)].join(", "));
  ws.getAutoFilter().apply(table, col, { filterOn: ExcelScript.FilterOn.values, values: keep });
}
return { table: table.getAddress(), values: [...new Set(vals)] };`, timeout);
  const v = value as { table: string; values: string[] };
  if (!keep) return `Excel: values in that column of ${v.table.split('!').pop()}: ${v.values.join(', ')}. Pass keep: [values] to show only those.`;
  return `Excel: filtered ${v.table.split('!').pop()} by the column of ${addr} to show only ${keep.map((k) => `"${k}"`).join(', ')} (other rows hidden). Remove with filter off: true.`;
}

async function xSort(c: SheetCtx, cell: string, descending: boolean, timeout: number): Promise<string> {
  const { sheet, addr } = splitRange(cell);
  const { value } = await xRun(c, `${xSheetExpr(sheet)}
const h = ws.getRange(${JSON.stringify(addr)});
const table = h.getSurroundingRegion();
const body = table.getOffsetRange(1, 0).getResizedRange(-1, 0);
body.getSort().apply([{ key: h.getColumnIndex() - table.getColumnIndex(), ascending: ${!descending} }]);
return table.getAddress();`, timeout);
  return `Excel: sorted ${String(value).split('!').pop()} by the column of ${addr} (${descending ? 'descending' : 'ascending'}), header row kept. Formulas that point at the row above now point at different rows: read the table again to check.`;
}

// ---------- 입구 ----------

export async function sheetAction(s: PageSession, a: SheetArgs): Promise<string> {
  const c = await detectSheet(s);
  const timeout = Math.min(Math.max(a.timeout ?? 60, 5), 300);
  const need = (v: unknown, what: string) => { if (v === undefined || v === null || v === '') throw new CdpmError(`action "${a.action}" needs ${what}.`); };
  if (c.app === 'google') {
    switch (a.action) {
      case 'info': {
        const st = await gState(c);
        return [
          `App: Google Sheets · file "${st.title}"`,
          `Sheets (* = active): ${st.sheets.map((t) => (t.active ? `*${t.name}` : t.name)).join(', ')}`,
          `Selection: ${st.sel || '(none: chart sheet?)'}${st.editing ? ' · a cell is being edited (unsaved text in it)' : ''}`,
          st.status ? `Status bar: ${st.status}` : '',
          st.zoom ? `Zoom: ${st.zoom}` : '',
          st.dialog ? `Dialog open: "${st.dialog.text}" (buttons: ${st.dialog.buttons.join(', ')})` : '',
          st.panel ? `Side panel open: "${st.panel}"` : '',
        ].filter(Boolean).join('\n');
      }
      case 'select': { need(a.range, 'range'); const { sel, st } = await gSelect(c, a.range!); return `Google Sheets: selected ${sel} on sheet "${st.sheets.find((t) => t.active)?.name}".${sel.toUpperCase() !== splitRange(a.range!).addr ? ' (wider than asked: merged cells inside)' : ''}`; }
      case 'read': return gRead(c, a.range, a.formulas ?? false);
      case 'write': need(a.range, 'range (start cell, e.g. "B2" or "Sheet1!B2")'); return gWrite(c, a.range!, a.values, a.html, a.replace_merged ?? false);
      case 'merge': need(a.range, 'range'); return gMerge(c, a.range!, a.how ?? 'all', a.confirm ?? false);
      case 'unmerge': need(a.range, 'range'); return gMerge(c, a.range!, 'unmerge', true);
      case 'format': need(a.range, 'range'); return gFormat(c, a.range!, a.format ?? {});
      case 'filter': need(a.range, 'range (a header cell of the column)'); return gFilter(c, a.range!, a.keep, a.off ?? false);
      case 'sort': need(a.range, 'range (a header cell of the column to sort by)'); return gSort(c, a.range!, a.descending ?? false);
      case 'sheet': return gSheet(c, a.sheet_op ?? 'list', a.name, a.new_name, a.confirm);
      case 'command': need(a.command, 'command (the menu command name as shown in the sheet\'s language)'); if (a.range) await gSelect(c, a.range); return gCommand(c, a.command!);
      case 'script': throw new CdpmError('action "script" is for Excel for the web (Office Scripts). In Google Sheets use read/write/format/merge/command.');
    }
  } else {
    switch (a.action) {
      case 'info': {
        const st = await xState(c);
        const pane = await xPaneFrame(c).catch(() => undefined);
        const ed = pane && await isEditorView(pane) ? pane : undefined;
        return [
          'App: Excel for the web',
          `Sheets (* = active): ${st.sheets.map((t) => (t.active ? `*${t.name}` : t.name)).join(', ')}`,
          `Selection: ${st.sel}`,
          st.status.length ? `Status bar: ${st.status.join(' · ')}` : '',
          st.dialog ? `Dialog open: "${st.dialog}"` : '',
          ed ? 'Office Scripts editor: open' : '',
        ].filter(Boolean).join('\n');
      }
      case 'select': { need(a.range, 'range'); const sel = await xSelect(c, a.range!); return `Excel: selected ${sel}.`; }
      case 'read': return xRead(c, a.range, a.formulas ?? false, timeout);
      case 'write': need(a.range, 'range (start cell)'); if (!a.values?.length) throw new CdpmError('write needs values (rows of cells). (html is for Google Sheets only; in Excel set styles with action "format".)'); return xWrite(c, a.range!, a.values, a.replace_merged ?? false, timeout);
      case 'merge': need(a.range, 'range'); return xMerge(c, a.range!, a.how ?? 'all', a.confirm ?? false, timeout);
      case 'unmerge': need(a.range, 'range'); return xMerge(c, a.range!, 'unmerge', true, timeout);
      case 'format': need(a.range, 'range'); return xFormat(c, a.range!, a.format ?? {}, timeout);
      case 'filter': need(a.range, 'range (a header cell of the column)'); return xFilter(c, a.range!, a.keep, a.off ?? false, timeout);
      case 'sort': need(a.range, 'range (a header cell of the column to sort by)'); return xSort(c, a.range!, a.descending ?? false, timeout);
      case 'sheet': return xSheet(c, a.sheet_op ?? 'list', a.name, a.new_name, a.confirm ?? false, timeout);
      case 'command': throw new CdpmError('action "command" (menu search) is for Google Sheets. In Excel use action "script" (Office Scripts code) or the normal tools on the ribbon.');
      case 'script': {
        need(a.code, 'code (the body of main(workbook); return a value to get it back)');
        const { value, logs } = await xRun(c, a.code!, timeout);
        const out = JSON.stringify(value, null, 1) ?? 'null';
        return [`Excel script ran. Returned: ${out.length > 12_000 ? out.slice(0, 12_000) + ' … (truncated)' : out}`, logs.length ? `console: ${logs.join(' | ').slice(0, 2000)}` : ''].filter(Boolean).join('\n');
      }
    }
  }
  throw new CdpmError(`Unknown action "${a.action}".`);
}
