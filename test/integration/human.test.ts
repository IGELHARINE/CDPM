// 휴먼 입력(human: true)과 좌표 클릭을 진짜 Chrome + 진짜 MCP 서버(stdio)로 시험한다.
// 이 맥에서는 창 있는 시험을 하지 않으므로 모두 헤드리스로 켠다. 휴먼 슬롯은 원래 헤드리스를 거절하지만
// 시험용 환경 변수 CDPM_TEST_HUMAN_HEADLESS=1을 준 서버(A)에서는 허용된다 (그 서버에선 browser_eval도 허용).
// 환경 변수 없는 서버(B)로는 "휴먼 슬롯은 헤드리스로 못 켬"·"휴먼 슬롯 browser_eval 거절"을 본다.
// 슬롯은 40~45번만 쓴다 (다른 실험이 다른 번호를 쓰는 중). 포트는 시험 전용 구간, 저장소는 임시 폴더.
// 시험 빌드(dist-test)의 서버를 띄운다 (dist는 건드리지 않음).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const CLI = path.resolve(import.meta.dirname, '..', '..', 'src', 'cli.js'); // dist-test/src/cli.js
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-human-it-'));
process.env.CDPM_HOME = HOME; // 이 시험 프로세스에서 읽는 저장소(휴먼 슬롯 목록·슬롯 기록)도 같은 임시 폴더
const BASE = { ...process.env, CDPM_HOME: HOME, CDPM_TEST_PORT_BASE: '29560' } as Record<string, string>;
delete BASE.CDPM_TEST_HUMAN_HEADLESS;
const ENV_A = { ...BASE, CDPM_TEST_HUMAN_HEADLESS: '1' };
const ENV_B = { ...BASE };

const HUMAN = 40; // 휴먼 슬롯 (A가 시험용으로 헤드리스 허용)
// CDPM_IT_WINDOWED=1: 휴먼 슬롯을 실제 창으로 띄워 시험한다 (창을 맨 앞으로 가져오는 확인·윈도우 실제 휠 메시지까지). 사용자가 쓰지 않는 PC에서만
const WINDOWED = process.env.CDPM_IT_WINDOWED === '1';
const EVAL = 41; // 휴먼 슬롯 browser_eval 거절 (B)
const MEMO = 42; // 휴먼 슬롯 기억 → 헤드리스 거절 → human: false로 풀기
const NOHEAD = 43; // 환경 변수 없이 헤드리스 슬롯에 human: true → 경고만, 기억 안 함
const COORD = 44; // 휴먼 아닌 슬롯의 좌표 클릭
const ALL = [40, 41, 42, 43, 44, 45];

const LONG = { timeout: 120_000 };
let refusedText = '';
let readOnlyDateText = '';

async function connect(env: Record<string, string>, name: string): Promise<Client> {
  const client = new Client({ name, version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI], env }));
  return client;
}

type Result = { text: string; isError: boolean };
async function call(c: Client, name: string, args: Record<string, unknown>): Promise<Result> {
  const r = (await c.callTool({ name, arguments: args })) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), isError: !!r.isError };
}

function ref(snapshot: string, pattern: RegExp): string {
  const m = snapshot.match(pattern);
  assert.ok(m, `스냅샷에서 ${pattern}를 찾지 못함:\n${snapshot}`);
  return m[1];
}

/** browser_eval(페이지 세계) 결과를 JSON으로 (A 서버에서만: 시험용 환경 변수가 있어 휴먼 슬롯에서도 허용) */
async function pageJson<T>(c: Client, slot: number, expression: string): Promise<T> {
  const r = await call(c, 'browser_eval', { slot, agent: `s${slot}`, expression, world: 'page' });
  assert.equal(r.isError, false, r.text);
  const m = r.text.match(/\[page content ([0-9a-f]{6}):[^\n]*\n([\s\S]*)\n\[end of page content \1\]/);
  assert.ok(m, r.text);
  return JSON.parse(m[2]) as T;
}

function humanSlotsFile(): number[] {
  try {
    return (JSON.parse(fs.readFileSync(path.join(HOME, 'human-slots.json'), 'utf8')) as { slots: number[] }).slots;
  } catch {
    return [];
  }
}

// ---------- 시험 페이지 ----------

// 이벤트 기록: 시각은 performance.timeOrigin + e.timeStamp (iframe과 섞어도 비교되게). 기록은 맨 위 문서(top.__log)에 모은다.
const LOGGER = `<script>
(function () {
  const top_ = window.top; top_.__log = top_.__log || [];
  const where = window === top_ ? 'top' : 'frame';
  // 기록은 짧게 (browser_eval 결과가 너무 길면 잘린다): 그 이벤트에 있는 값만
  const rec = (e) => {
    const o = { type: e.type, where, t: Math.round((performance.timeOrigin + e.timeStamp) * 10) / 10, trusted: e.isTrusted, id: e.target && e.target.id || '', sy: Math.round(window.scrollY) };
    if ('clientX' in e) { o.x = e.clientX; o.y = e.clientY; o.ox = e.offsetX; o.oy = e.offsetY; }
    if ('key' in e) { o.key = e.key; o.code = e.code; o.sh = e.shiftKey; o.ct = e.ctrlKey; o.rep = e.repeat; o.kc = e.keyCode; }
    if ('data' in e) o.data = e.data;
    top_.__log.push(o);
  };
  for (const t of ['mousemove', 'mousedown', 'mouseup', 'click', 'wheel', 'keydown', 'keyup', 'compositionstart', 'compositionupdate', 'compositionend', 'input']) addEventListener(t, rec, { capture: true, passive: true });
  addEventListener('scroll', rec, { capture: true, passive: true });
})();
</script>`;
const head = (title: string) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title>${LOGGER}</head>`;

const PAGES: Record<string, string> = {
  '/click': `${head('클릭')}<body style="margin:0">
<button id="b" style="position:absolute;left:301px;top:251px;width:201px;height:61px">누르기</button>
<canvas id="cv" width="300" height="150" style="position:absolute;left:40px;top:380px;border:0" aria-label="그림판"></canvas>
</body></html>`,
  '/scroll': `${head('스크롤')}<body style="margin:0">
<div style="height:3000px">위쪽</div>
<button id="far" style="width:200px;height:40px">멀리 있는 버튼</button>
<div style="height:3000px">아래쪽</div>
</body></html>`,
  '/frame': `${head('프레임')}<body style="margin:0">
<div style="height:1500px">바깥 여백</div>
<iframe src="/inner" title="안쪽 프레임" style="width:500px;height:300px;border:0"></iframe>
<div style="height:1500px">바깥 아래</div>
</body></html>`,
  '/inner': `${head('안쪽')}<body style="margin:0">
<div style="height:1700px">안쪽 여백</div>
<button id="deep" style="width:200px;height:40px">안쪽 깊은 버튼</button>
<div style="height:800px">안쪽 아래</div>
</body></html>`,
  '/type': `${head('타자')}<body style="margin:20px">
<p><label>이름 <input id="name" type="text"></label></p>
<p><label>짧은글 <input id="short" type="text" value="abc"></label></p>
<p><label>섞은글 <input id="mixed" type="text"></label></p>
<p><label>인증번호 <input id="otp" type="text" maxlength="6" autocomplete="one-time-code"></label></p>
<p><label>외국어 <input id="foreign" type="text" value="그대로"></label></p>
<p><label>예약일 <input id="picker" type="text" readonly value="2026-01-01"></label></p>
<p><label>날짜 <input id="d" type="date"></label></p>
<p><label>시간 <input id="tm" type="time"></label></p>
<p><label>오후시간 <input id="tm2" type="time"></label></p>
<p><label>주 <input id="wk" type="week"></label></p>
<p><label>달 <input id="mo" type="month"></label></p>
<p><label>잠긴날짜 <input id="rod" type="date" readonly value="2026-01-01"></label></p>
</body></html>`,
  '/coord': `${head('좌표')}<body style="margin:0">
<button id="box" style="position:absolute;left:100px;top:150px;width:200px;height:100px">상자</button>
<canvas id="cv" width="300" height="150" style="position:absolute;left:400px;top:150px;border:0" aria-label="그림판"></canvas>
<div style="height:2000px"></div>
</body></html>`,
};

let srv: http.Server;
let U = '';
function startServer(): Promise<void> {
  srv = http.createServer((q, r) => {
    const p = new URL(q.url ?? '/', 'http://x').pathname;
    const body = PAGES[p];
    if (!body) { r.writeHead(404); r.end('no'); return; }
    r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    r.end(body);
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => { U = `http://127.0.0.1:${(srv.address() as { port: number }).port}`; res(); }));
}

type Ev = { type: string; where: string; t: number; x: number; y: number; ox: number; oy: number; trusted: boolean; id: string; key?: string; data?: string; sy: number };
/** 이벤트 기록 읽기 (types를 주면 그 종류만). browser_eval 결과는 길면 잘리므로 80개씩 나눠 가져온다 */
async function readLog(c: Client, slot: number, types?: string[]): Promise<Ev[]> {
  const list = `(window.__log || [])${types ? `.filter((e) => ${JSON.stringify(types)}.includes(e.type))` : ''}`;
  const n = await pageJson<number>(c, slot, `${list}.length`);
  const out: Ev[] = [];
  for (let i = 0; i < n; i += 80) out.push(...await pageJson<Ev[]>(c, slot, `${list}.slice(${i}, ${i + 80})`));
  return out;
}
const RESET = 'window.__log = []; true';

describe('휴먼 입력·좌표 클릭 통합', { timeout: 1_500_000 }, () => {
  let a: Client; // CDPM_TEST_HUMAN_HEADLESS=1
  let b: Client; // 환경 변수 없음

  before(async () => {
    await startServer();
    a = await connect(ENV_A, 'human-a');
    b = await connect(ENV_B, 'human-b');
  });

  after(async () => {
    for (const slot of ALL) {
      await call(a, 'browser_close', { slot, agent: `cleanup${slot}` }).catch(() => undefined);
    }
    await a?.close();
    await b?.close();
    srv?.close();
    // 서버 프로세스가 끝나는 동안 저장소에 한 번 더 쓸 수 있어, 다시 생기지 않을 때까지 몇 번 지운다
    for (let i = 0; i < 8; i++) {
      fs.rmSync(HOME, { recursive: true, force: true });
      await new Promise((r) => setTimeout(r, 500));
      if (!fs.existsSync(HOME)) break;
    }
  });

  // ---------- 휴먼 슬롯 켜기 ----------

  it('시험용 환경 변수가 있으면 헤드리스 휴먼 슬롯이 켜지고 기억된다', LONG, async () => {
    const r = await call(a, 'browser_launch', { slot: HUMAN, agent: 'h', headless: !WINDOWED, human: true, url: `${U}/click` });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, WINDOWED ? /Started slot 40 Chrome/ : /Started slot 40 Chrome headless/);
    assert.match(r.text, /Human input on/);
    assert.ok(humanSlotsFile().includes(HUMAN), JSON.stringify(humanSlotsFile()));
    const st = await call(a, 'browser_status', {});
    assert.match(st.text, WINDOWED ? /\[Slot 40\] port 29600 · .*human input/ : /\[Slot 40\] port 29600 · headless · human input/);
    if (WINDOWED) assert.doesNotMatch(st.text.split('\n').find((l) => l.includes('[Slot 40]')) ?? '', /headless/, '창으로 떠야 함');
  });

  // ---------- 휴먼 클릭 ----------

  it('휴먼 클릭: 마우스가 여러 번 나눠 이동, 누르기 전 멈칫, 정가운데 아닌 정수 좌표, 진짜 이벤트', LONG, async () => {
    await call(a, 'browser_wait', { slot: HUMAN, agent: 'h', text: '누르기', timeout: 10 });
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const btn = ref(snap, /button "누르기" \[(e\d+)\]/);
    const box = await pageJson<{ l: number; t: number; r: number; b: number }>(a, HUMAN, "(() => { const r = document.getElementById('b').getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })()");
    const cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2; // 401.5, 281.5: 정가운데는 정수가 아니다
    const points: { x: number; y: number }[] = [];
    for (let k = 0; k < 3; k++) {
      await pageJson(a, HUMAN, RESET);
      const r = await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: btn });
      assert.equal(r.isError, false, r.text);
      const log = await readLog(a, HUMAN);
      const down = log.find((e) => e.type === 'mousedown');
      const click = log.find((e) => e.type === 'click');
      assert.ok(down && click, JSON.stringify(log.map((e) => e.type)));
      assert.equal(click.id, 'b');
      assert.ok(log.filter((e) => e.type !== 'scroll').every((e) => e.trusted), '모두 진짜 이벤트');
      // 첫 클릭은 페이지 위쪽 가장자리에서 들어오고, 다음 클릭도 같은 버튼 안 다른 자리로 옮긴다
      const moves = log.filter((e) => e.type === 'mousemove' && e.t <= down.t);
      if (k === 0) {
        assert.ok(moves.length >= 5, `이동 ${moves.length}번`);
        assert.ok(new Set(moves.map((e) => `${e.x},${e.y}`)).size >= 4, '여러 자리를 지나야 함');
      }
      // 누른 자리에 도착한 뒤 잠깐 멈칫하고 누른다 (0.18~1.5초)
      const arrived = moves.find((e) => e.x === down.x && e.y === down.y);
      if (arrived) assert.ok(down.t - arrived.t >= 150, `멈칫 ${Math.round(down.t - arrived.t)}ms`);
      else assert.equal(k > 0, true, '첫 클릭은 누를 자리까지 마우스가 와야 함');
      assert.ok(Number.isInteger(down.x) && Number.isInteger(down.y), `${down.x},${down.y}`);
      assert.ok(down.x > box.l && down.x < box.r && down.y > box.t && down.y < box.b, '버튼 안');
      assert.ok(down.x !== cx || down.y !== cy);
      points.push({ x: down.x, y: down.y });
    }
    assert.ok(new Set(points.map((p) => `${p.x},${p.y}`)).size >= 2, `매번 같은 자리: ${JSON.stringify(points)}`);
  });

  it('휴먼 슬롯의 좌표 클릭(캔버스): 휘어진 길로 다가가 정확한 자리(정수)를 누른다', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const cv = ref(snap, /Canvas[^\n]*\[(e\d+)\]/i);
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: cv, x: 30, y: 40 });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Clicked \[e\d+\] at \(30, 40\) on <canvas#cv>/);
    const log = await readLog(a, HUMAN);
    const click = log.find((e) => e.type === 'click');
    assert.ok(click, JSON.stringify(log.map((e) => e.type)));
    assert.equal(click.trusted, true);
    assert.equal(click.id, 'cv');
    assert.deepEqual({ x: click.ox, y: click.oy }, { x: 30, y: 40 });
    assert.ok(log.filter((e) => e.type === 'mousemove').length >= 3, '마우스가 나눠 움직여야 함');
  });

  // ---------- 휴먼 휠 스크롤 ----------

  it('휴먼 스크롤: 휠 이벤트가 스크롤보다 먼저, 휠 없이 일어난 스크롤 0', LONG, async () => {
    await call(a, 'browser_navigate', { slot: HUMAN, agent: 'h', url: `${U}/scroll` });
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_scroll', { slot: HUMAN, agent: 'h', dy: 600 });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /with the mouse wheel/);
    const log = await readLog(a, HUMAN, ['wheel', 'scroll']);
    const wheels = log.filter((e) => e.type === 'wheel');
    const scrolls = log.filter((e) => e.type === 'scroll');
    assert.ok(wheels.length > 0 && scrolls.length > 0, `휠 ${wheels.length}, 스크롤 ${scrolls.length}`);
    assert.ok(wheels.every((e) => e.trusted));
    assert.ok(wheels[0].t <= scrolls[0].t, '휠이 스크롤보다 먼저');
    assert.equal(scrolls.filter((e) => e.t < wheels[0].t).length, 0, '휠 없이 일어난 스크롤');
    const y = await pageJson<number>(a, HUMAN, 'scrollY');
    assert.ok(y > 300, `scrollY ${y}`);
  });

  it('휴먼 클릭: 화면 밖 버튼은 휠로 굴려 가져온 뒤 누른다 (DOM 스크롤로 순간이동하지 않음)', LONG, async () => {
    await call(a, 'browser_navigate', { slot: HUMAN, agent: 'h', url: `${U}/scroll` });
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const far = ref(snap, /button "멀리 있는 버튼" \[(e\d+)\]/);
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: far });
    assert.equal(r.isError, false, r.text);
    const log = await readLog(a, HUMAN, ['wheel', 'scroll', 'click']);
    const click = log.find((e) => e.type === 'click');
    assert.ok(click && click.id === 'far' && click.trusted, JSON.stringify(click));
    const wheels = log.filter((e) => e.type === 'wheel');
    const scrolls = log.filter((e) => e.type === 'scroll');
    assert.ok(wheels.length > 5, `휠 ${wheels.length}`);
    assert.ok(scrolls.length > 0);
    assert.equal(scrolls.filter((e) => e.t < wheels[0].t).length, 0, '휠 없이 일어난 스크롤');
    assert.ok(click.sy > 2000, `scrollY ${click.sy}`);
  });

  it('휴먼 클릭: iframe 안 화면 밖 버튼도 휠로 가져와 누른다', LONG, async () => {
    await call(a, 'browser_navigate', { slot: HUMAN, agent: 'h', url: `${U}/frame` });
    await call(a, 'browser_wait', { slot: HUMAN, agent: 'h', text: '안쪽 깊은 버튼', timeout: 10 });
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const deep = ref(snap, /button "안쪽 깊은 버튼" \[(e\d+)\]/);
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: deep });
    assert.equal(r.isError, false, r.text);
    const log = await readLog(a, HUMAN, ['wheel', 'scroll', 'click']);
    const click = log.find((e) => e.type === 'click');
    assert.ok(click && click.id === 'deep' && click.where === 'frame' && click.trusted, JSON.stringify(click));
    const topWheels = log.filter((e) => e.type === 'wheel' && e.where === 'top');
    const frameWheels = log.filter((e) => e.type === 'wheel' && e.where === 'frame');
    assert.ok(topWheels.length > 0, '바깥 페이지를 휠로 굴려 iframe을 화면에');
    assert.ok(frameWheels.length > 0, 'iframe 안을 휠로 굴려 버튼을 화면에');
    // 문서마다: 그 문서의 스크롤은 휠(바깥 또는 안쪽)이 시작된 뒤에만
    const firstWheel = Math.min(...log.filter((e) => e.type === 'wheel').map((e) => e.t));
    assert.equal(log.filter((e) => e.type === 'scroll' && e.t < firstWheel).length, 0, '휠 없이 일어난 스크롤');
    const frameFirstWheel = frameWheels[0].t;
    assert.equal(log.filter((e) => e.type === 'scroll' && e.where === 'frame' && e.t < frameFirstWheel).length, 0, 'iframe 안 스크롤은 iframe 휠 뒤에');
    assert.ok(click.sy > 1000, `iframe 안 scrollY ${click.sy}`);
  });

  // ---------- 휴먼 타자 ----------

  it('휴먼 타자: 한글은 조합 이벤트로 (ㄷ → 도 → 돗 → 서 → 성)', LONG, async () => {
    await call(a, 'browser_navigate', { slot: HUMAN, agent: 'h', url: `${U}/type` });
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const name = ref(snap, /textbox "이름" \[(e\d+)\]/);
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: name, text: '도성' });
    assert.equal(r.isError, false, r.text);
    const log = await readLog(a, HUMAN, ['compositionstart', 'compositionupdate', 'compositionend', 'mousedown', 'keydown', 'input']);
    // 조합 글자가 ㄷ → 도 → 돗 → 서 → 성 순으로 나온다 (글자를 확정할 때 Chrome이 확정 글자로 한 번 더 알리는 것은 사이에 끼어도 된다)
    const updates = log.filter((e) => e.type === 'compositionupdate').map((e) => e.data);
    let at = -1;
    for (const want of ['ㄷ', '도', '돗', '서', '성']) {
      const i = updates.indexOf(want, at + 1);
      assert.ok(i > at, `조합 순서: ${JSON.stringify(updates)}`);
      at = i;
    }
    // 사람처럼 마지막 글자는 따로 확정하지 않는다: 타자 직후 확정은 '도'뿐이고 '성'은 조합 중인 채 칸에 보인다
    assert.deepEqual(log.filter((e) => e.type === 'compositionend').map((e) => e.data), ['도'], '타자 직후 확정은 도');
    assert.ok(log.some((e) => e.type === 'compositionstart'));
    assert.ok(log.some((e) => e.type === 'mousedown' && e.id === 'name'), '칸은 마우스로 눌러 포커스');
    assert.ok(log.filter((e) => e.type === 'keydown').every((e) => e.trusted));
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('name').value"), '도성');
    // 다른 칸을 누르면 크롬이 조합을 끝낸다: compositionend '성' 하나만 (같은 글자 조합 갱신·입력이 한 번 더 찍히지 않음)
    const short = ref(snap, /textbox "짧은글" \[(e\d+)\]/);
    const n0 = log.length;
    assert.equal((await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: short })).isError, false);
    const after = (await readLog(a, HUMAN, ['compositionstart', 'compositionupdate', 'compositionend', 'mousedown', 'keydown', 'input'])).slice(n0);
    const ends = after.filter((e) => e.type === 'compositionend');
    assert.deepEqual(ends.map((e) => e.data), ['성'], JSON.stringify(after));
    assert.ok(!after.some((e) => e.type === 'compositionupdate' || e.type === 'input'), JSON.stringify(after));
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('name').value"), '도성');
  });

  it('휴먼 타자: 페이지가 받은 키 이벤트가 실제 키보드 순서 (Shift가 눌린 동안의 키만 Shift, 같은 키를 떼기 전에 또 누르지 않음, 지우기 없음)', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const fields: [RegExp, string, string][] = [
      [/textbox "섞은글" \[(e\d+)\]/, 'mixed', 'Hello World! 했어요 OK 빠빠 네ㅋㅋ 좋아ㅎㅎ Mississippi ABC'],
      [/textbox "인증번호" \[(e\d+)\]/, 'otp', '483920'],
    ];
    for (const [re, id, text] of fields) {
      await pageJson(a, HUMAN, RESET);
      const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: ref(snap, re), text });
      assert.equal(r.isError, false, r.text);
      await new Promise((res) => setTimeout(res, 400)); // 마지막 키를 떼는 이벤트까지
      const keys = (await readLog(a, HUMAN, ['keydown', 'keyup'])) as (Ev & { code: string; sh: boolean; rep: boolean })[];
      const bad: string[] = [];
      let shift = false;
      const held = new Set<string>();
      for (const e of keys) {
        if (!e.trusted) bad.push(`스크립트 이벤트 ${e.type} ${e.key}`);
        if (e.key === 'Shift') { shift = e.type === 'keydown'; continue; }
        if (e.sh !== shift) bad.push(`${e.type} ${e.key}/${e.code}: shiftKey ${e.sh}, 실제 Shift ${shift}`);
        if (e.key === 'Backspace') bad.push('지우기를 누름 (오타 흉내 없음)');
        if (e.type === 'keydown') { if (held.has(e.code) && !e.rep) bad.push(`떼기 전에 ${e.code}를 또 누름`); held.add(e.code); }
        else held.delete(e.code);
      }
      assert.deepEqual(bad, [], JSON.stringify(keys.map((e) => `${e.type[3]}${e.key}${e.sh ? '^' : ''}`)));
      assert.equal(held.size, 0, `눌린 채 남은 키: ${[...held]}`);
      assert.ok(!shift, 'Shift가 눌린 채 남음');
      await call(a, 'browser_click', { slot: HUMAN, agent: 'h', ref: ref(snap, /textbox "이름" \[(e\d+)\]/) }); // 조합 중인 마지막 글자를 끝낸다
      assert.equal(await pageJson<string>(a, HUMAN, `document.getElementById('${id}').value`), text);
    }
  });

  it('휴먼 키: 조합 중 Backspace는 마지막 자모만, Enter는 입력기가 먼저 받아 확정, 단축키의 Shift·Ctrl 표시는 눌린 키대로', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const mixed = ref(snap, /textbox "섞은글" \[(e\d+)\]/);
    type K = Ev & { code: string; sh: boolean; ct: boolean; kc: number };
    // 한 → Backspace → 하 (조합 중인 글자에서 ㄴ만 지움)
    assert.equal((await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: mixed, text: '한', clear: true })).isError, false);
    await pageJson(a, HUMAN, RESET);
    assert.equal((await call(a, 'browser_press_key', { slot: HUMAN, agent: 'h', key: 'Backspace' })).isError, false);
    const bs = (await readLog(a, HUMAN, ['keydown', 'compositionupdate', 'compositionend'])) as K[];
    assert.deepEqual(bs.filter((e) => e.type === 'keydown').map((e) => e.kc), [229], JSON.stringify(bs));
    assert.ok(bs.some((e) => e.type === 'compositionupdate' && e.data === '하'), JSON.stringify(bs));
    // Enter: 키 눌림(229) → 확정 → Enter
    await pageJson(a, HUMAN, RESET);
    assert.equal((await call(a, 'browser_press_key', { slot: HUMAN, agent: 'h', key: 'Enter' })).isError, false);
    const en = (await readLog(a, HUMAN, ['keydown', 'compositionend'])) as K[];
    assert.deepEqual(en.map((e) => `${e.type}:${e.type === 'keydown' ? e.kc : e.data}`), ['keydown:229', 'compositionend:하', 'keydown:13'], JSON.stringify(en));
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('mixed').value"), '하');
    // Control+Shift+ArrowLeft: Ctrl을 누를 때는 아직 Shift가 없고, 뗄 때는 남은 키만
    await pageJson(a, HUMAN, RESET);
    assert.equal((await call(a, 'browser_press_key', { slot: HUMAN, agent: 'h', key: 'Control+Shift+ArrowLeft' })).isError, false);
    assert.equal((await call(a, 'browser_press_key', { slot: HUMAN, agent: 'h', key: 'Shift+a' })).isError, false);
    const ks = ((await readLog(a, HUMAN, ['keydown', 'keyup'])) as K[]).map((e) => `${e.type === 'keydown' ? 'v' : '^'}${e.key}${e.ct ? 'C' : ''}${e.sh ? 'S' : ''}`);
    // 한글 상태에서 글자 키(Shift+a)를 누르면 사람처럼 한/영을 먼저 바꾼다 (맥 CapsLock, 윈도우 한/영은 페이지에 안 옴)
    assert.deepEqual(ks, ['vControlC', 'vShiftCS', 'vArrowLeftCS', '^ArrowLeftCS', '^ShiftC', '^Control', ...(process.platform === 'darwin' ? ['vCapsLock', '^CapsLock'] : []), 'vShiftS', 'vAS', '^AS', '^Shift'], JSON.stringify(ks));
  });

  it('휴먼 타자: 짧은 글 지우기는 Backspace 여러 번 (전체 선택 없이)', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const short = ref(snap, /textbox "짧은글" \[(e\d+)\]/);
    await pageJson(a, HUMAN, RESET);
    const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: short, text: 'xy', clear: true });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /cleared first/);
    const log = await readLog(a, HUMAN, ['keydown']);
    const keys = log.filter((e) => e.type === 'keydown').map((e) => e.key);
    const firstTyped = keys.findIndex((k) => k !== 'Backspace' && k !== 'Meta' && k !== 'ArrowRight' && k !== 'End' && k !== 'CapsLock' && k !== 'HangulMode');
    const backs = keys.slice(0, firstTyped < 0 ? keys.length : firstTyped).filter((k) => k === 'Backspace').length;
    assert.equal(backs, 3, `지우기 키: ${JSON.stringify(keys)}`);
    assert.ok(!keys.includes('a'), `전체 선택(⌘A)을 쓰면 안 됨: ${JSON.stringify(keys)}`);
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('short').value"), 'xy');
  });

  it('휴먼 타자: 일본어·이모지는 "Not typed (human input)"로 거절하고 칸을 건드리지 않음', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const foreign = ref(snap, /textbox "외국어" \[(e\d+)\]/);
    for (const text of ['こんにちは', '좋아요😀']) {
      const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: foreign, text, clear: true });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /Not typed \(human input\)/);
    }
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('foreign').value"), '그대로');
  });

  it('휴먼 날짜·시간·주·달 칸: 키로 쳐서 값이 정확', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    // 날짜 칸 자체에 ref가 없으면(Date) 그 안 첫 부분(연도 등)의 ref를 쓴다: 칸 안 부분 ref도 칸 전체로 다뤄진다
    const field = (label: string) => new RegExp(`(?:Date|DateTime|InputTime|date|time) "${label}"[^\\[]*\\[(e\\d+)\\]`);
    const cases: [RegExp, string, string, string][] = [
      [field('날짜'), 'd', '2026-10-08', 'date'],
      [field('시간'), 'tm', '09:05', 'time'],
      [field('오후시간'), 'tm2', '19:30', 'time'],
      [field('주'), 'wk', '2026-W41', 'week'],
      [field('달'), 'mo', '2026-03', 'month'],
    ];
    for (const [pat, id, value, type] of cases) {
      const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: ref(snap, pat), text: value });
      assert.equal(r.isError, false, `${id}: ${r.text}`);
      assert.match(r.text, new RegExp(`human input: typed into the ${type} field with keys`));
      assert.equal(await pageJson<string>(a, HUMAN, `document.getElementById('${id}').value`), value, id);
    }
  });

  it('휴먼 타자: 읽기 전용 칸(사이트 달력)은 "is read-only" 안내로 거절', LONG, async () => {
    const snap = (await call(a, 'browser_snapshot', { slot: HUMAN, agent: 'h' })).text;
    const picker = ref(snap, /textbox "예약일" \[(e\d+)\]/);
    const r = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: picker, text: '2026-10-08' });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /is read-only/);
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('picker').value"), '2026-01-01');
    // 읽기 전용 날짜 칸(<input type=date readonly>): 값은 바뀌지 않고 오류 (안내 문구는 아래 시험)
    const rod = await call(a, 'browser_type', { slot: HUMAN, agent: 'h', ref: ref(snap, /Date "잠긴날짜"[^\[]*\[(e\d+)\]/), text: '2026-10-08' });
    assert.equal(rod.isError, true, rod.text);
    readOnlyDateText = rod.text;
    assert.equal(await pageJson<string>(a, HUMAN, "document.getElementById('rod').value"), '2026-01-01');
  });

  it('휴먼 타자: 읽기 전용 날짜 칸도 "is read-only" 안내로 거절', () => {
    assert.match(readOnlyDateText, /is read-only/);
  });

  // ---------- browser_eval 거절 ----------

  it('휴먼 슬롯 browser_eval: 시험용 환경 변수 없으면 거절, 있으면 허용', LONG, async () => {
    const r = await call(a, 'browser_launch', { slot: EVAL, agent: 'ev', headless: true, human: true, url: `${U}/click` });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Human input on/);
    // 헤드리스 휴먼 슬롯은 시험용으로만 있을 수 있어, 환경 변수 없는 서버는 휴먼으로 보지 않는다.
    // 창 있는 휴먼 슬롯을 흉내 내려고 이 시험 저장소의 슬롯 기록에서 headless 표시만 잠깐 뺀다.
    const { updateRegistry } = await import('../../src/registry/store.js');
    await updateRegistry((reg) => { delete reg.slots[String(EVAL)].headless; });
    try {
      const refused = await call(b, 'browser_eval', { slot: EVAL, agent: 'ev', expression: '1 + 1' });
      assert.equal(refused.isError, true, refused.text);
      assert.match(refused.text, /Refused: slot 41 has human input on, so browser_eval is off there/);
    } finally {
      await updateRegistry((reg) => { const rec = reg.slots[String(EVAL)]; if (rec) rec.headless = true; });
    }
    // 시험용 환경 변수가 있으면 허용 (헤드리스 기록 그대로: 창 없는 슬롯은 OS 맨 앞 검사를 하지 않는다)
    const allowed = await call(a, 'browser_eval', { slot: EVAL, agent: 'ev', expression: '1 + 1' });
    assert.equal(allowed.isError, false, allowed.text);
    assert.match(allowed.text, /\n2\n/);
    // 휴먼 아닌 슬롯은 환경 변수 없어도 허용
    const off = await call(b, 'browser_launch', { slot: EVAL, agent: 'ev', human: false });
    assert.match(off.text, /Human input off/);
    const ok = await call(b, 'browser_eval', { slot: EVAL, agent: 'ev', expression: '1 + 1' });
    assert.equal(ok.isError, false, ok.text);
    await call(a, 'browser_close', { slot: EVAL, agent: 'ev' });
  });

  // ---------- 휴먼 슬롯 기억 ----------

  it('휴먼 슬롯은 기억되어, 시험용 환경 변수 없이 헤드리스로 켜면 거절되고 human: false로 풀린다', LONG, async () => {
    const on = await call(a, 'browser_launch', { slot: MEMO, agent: 'm', headless: true, human: true });
    assert.equal(on.isError, false, on.text);
    assert.ok(humanSlotsFile().includes(MEMO));
    await call(a, 'browser_close', { slot: MEMO, agent: 'm' });
    assert.ok(humanSlotsFile().includes(MEMO), '껐다 켜도 남아야 함');

    const refused = await call(b, 'browser_launch', { slot: MEMO, agent: 'm', headless: true });
    assert.equal(refused.isError, true, refused.text);
    refusedText = refused.text;
    const st = await call(b, 'browser_status', {});
    assert.doesNotMatch(st.text, /\[Slot 42\]/, '켜지지 않아야 함');

    const freed = await call(b, 'browser_launch', { slot: MEMO, agent: 'm', headless: true, human: false });
    assert.equal(freed.isError, false, freed.text);
    assert.match(freed.text, /Started slot 42 Chrome headless/);
    assert.match(freed.text, /Human input off/);
    assert.ok(!humanSlotsFile().includes(MEMO), JSON.stringify(humanSlotsFile()));
    const st2 = await call(b, 'browser_status', {});
    assert.match(st2.text, /\[Slot 42\] port 29602 · headless · /);
    assert.doesNotMatch(st2.text, /\[Slot 42\][^\n]*human input/);
    await call(b, 'browser_close', { slot: MEMO, agent: 'm' });
  });

  it('휴먼 슬롯 헤드리스 거절 문구가 결과에 보인다', () => {
    assert.match(refusedText, /Slot 42 is set to human input, so it can't be started headless/);
  });

  it('시험용 환경 변수 없이 헤드리스 슬롯에 human: true → 경고만, 기억하지 않음', LONG, async () => {
    const r = await call(b, 'browser_launch', { slot: NOHEAD, agent: 'n', headless: true, human: true });
    assert.equal(r.isError, false, r.text);
    assert.match(r.text, /Human input is not available on a headless slot/);
    assert.ok(!humanSlotsFile().includes(NOHEAD));
    const st = await call(b, 'browser_status', {});
    assert.doesNotMatch(st.text, /\[Slot 43\][^\n]*human input/);
    await call(b, 'browser_close', { slot: NOHEAD, agent: 'n' });
  });

  // ---------- 좌표 클릭 (휴먼 아닌 슬롯) ----------

  it('좌표 클릭: ref+x/y는 요소 왼쪽 위 기준, x/y만은 화면 기준, 캔버스는 ref(Canvas), 진짜 이벤트', LONG, async () => {
    const r0 = await call(b, 'browser_launch', { slot: COORD, agent: 'c', headless: true, url: `${U}/coord` });
    assert.equal(r0.isError, false, r0.text);
    assert.doesNotMatch(r0.text, /Human input/);
    await call(b, 'browser_wait', { slot: COORD, agent: 'c', text: '상자', timeout: 10 });
    const snap = (await call(b, 'browser_snapshot', { slot: COORD, agent: 'c' })).text;
    const box = ref(snap, /button "상자" \[(e\d+)\]/);
    const cv = ref(snap, /Canvas[^\n]*\[(e\d+)\]/i);

    // ref + x/y: 상자(100,150) 왼쪽 위에서 (10, 20) → 화면 (110, 170)
    await pageJson(b, COORD, RESET);
    const r1 = await call(b, 'browser_click', { slot: COORD, agent: 'c', ref: box, x: 10, y: 20 });
    assert.equal(r1.isError, false, r1.text);
    assert.match(r1.text, /Clicked \[e\d+\] at \(10, 20\) on <button#box>/);
    let log = await readLog(b, COORD);
    let click = log.find((e) => e.type === 'click');
    assert.ok(click, JSON.stringify(log));
    assert.deepEqual({ id: click.id, x: click.x, y: click.y, trusted: click.trusted }, { id: 'box', x: 110, y: 170, trusted: true });

    // x/y만: 화면 기준 (450, 200) → 캔버스(400,150) 안 (50, 50)
    await pageJson(b, COORD, RESET);
    const r2 = await call(b, 'browser_click', { slot: COORD, agent: 'c', x: 450, y: 200 });
    assert.equal(r2.isError, false, r2.text);
    assert.match(r2.text, /Clicked \(450, 200\) on <canvas#cv>/);
    log = await readLog(b, COORD);
    click = log.find((e) => e.type === 'click');
    assert.ok(click, JSON.stringify(log));
    assert.deepEqual({ id: click.id, x: click.x, y: click.y, ox: click.ox, oy: click.oy, trusted: click.trusted }, { id: 'cv', x: 450, y: 200, ox: 50, oy: 50, trusted: true });

    // 캔버스 ref + x/y
    await pageJson(b, COORD, RESET);
    const r3 = await call(b, 'browser_click', { slot: COORD, agent: 'c', ref: cv, x: 120, y: 75 });
    assert.equal(r3.isError, false, r3.text);
    log = await readLog(b, COORD);
    click = log.find((e) => e.type === 'click');
    assert.ok(click, JSON.stringify(log));
    assert.deepEqual({ id: click.id, ox: click.ox, oy: click.oy, trusted: click.trusted }, { id: 'cv', ox: 120, oy: 75, trusted: true });

    // 페이지를 내린 뒤에도 x/y만은 보이는 화면 기준 (스크롤 100px → 상자는 화면 (100,50)~(300,150))
    await pageJson(b, COORD, 'scrollTo(0, 100); true');
    await pageJson(b, COORD, RESET);
    const r4 = await call(b, 'browser_click', { slot: COORD, agent: 'c', x: 150, y: 60 });
    assert.equal(r4.isError, false, r4.text);
    log = await readLog(b, COORD);
    click = log.find((e) => e.type === 'click');
    assert.ok(click && click.id === 'box' && click.x === 150 && click.y === 60, JSON.stringify(click));
    await pageJson(b, COORD, 'scrollTo(0, 0); true');
  });

  it('좌표 클릭: 요소 밖·화면 밖 좌표와 x/y 하나만은 거절 (누르지 않음)', LONG, async () => {
    const snap = (await call(b, 'browser_snapshot', { slot: COORD, agent: 'c' })).text;
    const box = ref(snap, /button "상자" \[(e\d+)\]/);
    await pageJson(b, COORD, RESET);
    const outside = await call(b, 'browser_click', { slot: COORD, agent: 'c', ref: box, x: 250, y: 20 });
    assert.equal(outside.isError, true, outside.text);
    assert.match(outside.text, /Not clicked: \(250, 20\) is outside \[e\d+\] \(its [^)]*200×100 CSS px/);
    const neg = await call(b, 'browser_click', { slot: COORD, agent: 'c', ref: box, x: -1, y: 5 });
    assert.equal(neg.isError, true, neg.text);
    assert.match(neg.text, /is outside/);
    const offScreen = await call(b, 'browser_click', { slot: COORD, agent: 'c', x: 99999, y: 10 });
    assert.equal(offScreen.isError, true, offScreen.text);
    assert.match(offScreen.text, /is outside the visible area/);
    const half = await call(b, 'browser_click', { slot: COORD, agent: 'c', x: 10 });
    assert.equal(half.isError, true);
    assert.match(half.text, /Give both x and y/);
    const none = await call(b, 'browser_click', { slot: COORD, agent: 'c' });
    assert.equal(none.isError, true);
    assert.match(none.text, /Give ref/);
    const log = await readLog(b, COORD);
    assert.equal(log.filter((e) => e.type === 'mousedown' || e.type === 'click').length, 0, '거절된 좌표는 누르지 않음');
    await call(b, 'browser_close', { slot: COORD, agent: 'c' });
  });

  it('휴먼 슬롯 정리: 닫기', LONG, async () => {
    const r = await call(a, 'browser_close', { slot: HUMAN, agent: 'h' });
    assert.equal(r.isError, false, r.text);
  });
});
