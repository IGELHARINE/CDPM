// 휴먼 타자: 보낸 키 이벤트가 실제 키보드에서 나올 수 있는 순서인지, 칸에 들어간 글자가 맞는지 (Chrome 없이, 시계를 돌려서 확인)
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { PageSession } from '../../src/cdp/sessions.js';

type Ev = { t: number; method: string; p: Record<string, unknown> };
type Typer = (s: PageSession, send: (m: string, p: Record<string, unknown>) => Promise<unknown>, text: string) => Promise<void>;
type Send = (m: string, p: Record<string, unknown>) => Promise<unknown>;

/** 맥·윈도우 쪽 모듈을 각각 불러온다 (플랫폼은 모듈을 읽을 때 정해진다) */
async function load(platform: 'darwin' | 'win32'): Promise<Typer> {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    const m = await import(`../../src/page/human-keys.js?${platform}`);
    return m.humanTypeText as Typer;
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
}

let slotNo = 900;
/** 가짜 시계로 한 번 친다. 보낸 이벤트를 시각과 함께 돌려준다 */
async function typeOnce(typer: Typer, text: string, stall = 0): Promise<Ev[]> {
  const evs: Ev[] = [];
  const s = { slot: slotNo++, imeMode: 'en', composing: '' } as unknown as PageSession;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    let done = false, err: unknown;
    // stall: 이 비율만큼 보내기가 150ms 걸린다 (느린 연결·바쁜 페이지)
    const send: Send = async (method, p) => { evs.push({ t: Date.now(), method, p }); if (Math.random() < stall) await new Promise((r) => setTimeout(r, 150)); };
    typer(s, send, text).then(() => { done = true; }, (e) => { err = e; done = true; });
    for (let i = 0; !done && i < 200_000; i++) {
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(1);
    }
    if (err) throw err;
    assert.ok(done, '끝나지 않음');
  } finally {
    mock.timers.reset();
  }
  return evs;
}

/** 실제 키보드에서 나올 수 없는 순서를 찾는다. 문제가 없으면 빈 배열 */
function problems(evs: Ev[], win: boolean): string[] {
  const out: string[] = [];
  const held = new Set<string>();
  let shift = false;
  let lastUp = '';
  for (const [i, e] of evs.entries()) {
    if (e.method !== 'Input.dispatchKeyEvent') continue;
    const { type, code, key } = e.p as { type: string; code: string; key: string };
    const mods = Number(e.p.modifiers ?? 0);
    const where = `#${i} ${type} ${key}/${code} @${e.t}`;
    if (code === 'ShiftLeft') {
      if (type === 'keyUp') { if (!shift) out.push(`Shift를 누르지 않았는데 뗌 ${where}`); shift = false; }
      else { if (shift) out.push(`Shift를 두 번 누름 ${where}`); shift = true; }
      continue;
    }
    // 다른 키의 Shift 표시는 그 순간 Shift가 실제로 눌려 있는지와 같아야 한다
    if (((mods & 8) !== 0) !== shift) out.push(`Shift ${shift ? '눌린' : '떼진'} 중인데 Shift 표시 ${mods & 8 ? '있음' : '없음'} ${where}`);
    if (type === 'char') continue; // 입력기가 넣는 글자 (키 누름 없음)
    if (type === 'keyUp') {
      // 윈도우 한글: 'Process' 떼기 뒤에 같은 키의 영문 떼기가 하나 더 온다 (한 번 뗀 것)
      if (win && key !== 'Process' && lastUp === code && !held.has(code)) { lastUp = ''; continue; }
      if (!held.has(code)) out.push(`누르지 않은 키를 뗌 ${where}`);
      held.delete(code);
      lastUp = key === 'Process' ? code : '';
    } else {
      if (held.has(code)) out.push(`떼기 전에 같은 키를 또 누름 ${where}`);
      held.add(code);
      lastUp = '';
    }
  }
  if (held.size) out.push(`끝났는데 눌린 키: ${[...held].join(',')}`);
  if (shift) out.push('끝났는데 Shift가 눌려 있음');
  return out;
}

/** 칸에 들어간 글자 (Chrome이 하는 대로 단순화: 조합은 확정될 때 들어간다) */
function fieldValue(evs: Ev[]): string {
  let v = '';
  for (const e of evs) {
    if (e.method === 'Input.insertText') v += String(e.p.text);
    else if (e.method === 'Input.dispatchKeyEvent') {
      const { type, key, text } = e.p as { type: string; key: string; text?: string };
      if ((type === 'keyDown' || type === 'char') && text) v += text === '\r' ? '\n' : text;
      else if (type === 'rawKeyDown' && key === 'Backspace') v = [...v].slice(0, -1).join('');
    }
  }
  return v;
}

const TEXTS = [
  'Hello World Test Abc',
  '했어요 있다 썼다 갔다',
  'Password1! Abc@Def',
  'aAbBcC HELLO ll Mississippi',
  'ㅇㅇ 빠빠 따따 Hi 안녕 OK 좋아!',
  'A\nB? (Yes) "Q" ~_+{}|:<>',
  // 앞 글자에 다음 자모가 붙어 버리는 경우 (네+ㅋ → 넼): 조합을 끊고 친다
  '네ㅋㅋ 좋아ㅎㅎ 네ㅇㅇ 갑ㅅ 가ㄴ 고ㅏ 각ㅏ ㅘ ㅗㅏ',
];

for (const platform of ['darwin', 'win32'] as const) {
  describe(`휴먼 타자 키 순서 (${platform === 'darwin' ? '맥' : '윈도우'})`, () => {
    it('Shift가 눌린 동안의 키는 모두 Shift 표시가 있고, 같은 키를 떼기 전에 또 누르지 않으며, 끝에 눌린 키가 없다', async () => {
      const typer = await load(platform);
      const bad: string[] = [];
      for (let run = 0; run < 25; run++) {
        for (const text of TEXTS) {
          const evs = await typeOnce(typer, text);
          const p = problems(evs, platform === 'win32');
          if (p.length) bad.push(`${JSON.stringify(text)}: ${p.slice(0, 3).join(' | ')}`);
        }
      }
      assert.deepEqual(bad.slice(0, 5), [], `${bad.length}번 문제`);
    });

    it('칸에는 친 글자가 그대로 들어가고, 오타 흉내(지우기)는 하지 않는다', async () => {
      const typer = await load(platform);
      for (let run = 0; run < 15; run++) {
        for (const text of TEXTS) {
          const evs = await typeOnce(typer, text);
          assert.equal(fieldValue(evs), text);
          assert.ok(!evs.some((e) => e.p.key === 'Backspace'), 'Backspace를 누름');
        }
      }
    });

    it('보내기가 가끔 밀려도 뒤 키들이 몰려 나가지 않는다 (누르는 시간이 뭉개지지 않음)', async () => {
      const typer = await load(platform);
      const bad: string[] = [];
      for (let run = 0; run < 20; run++) {
        const evs = await typeOnce(typer, 'Hello World 했어요 abc', 0.05);
        const down = new Map<string, number>();
        for (const e of evs) {
          if (e.method !== 'Input.dispatchKeyEvent' || e.p.code === 'ShiftLeft') continue;
          const code = String(e.p.code);
          if (e.p.type === 'keyUp') { const d = down.get(code); if (d !== undefined && e.t - d < 40) bad.push(`${code} ${e.t - d}ms`); down.delete(code); }
          else if (e.p.type !== 'char') down.set(code, e.t);
        }
        if (fieldValue(evs) !== 'Hello World 했어요 abc') bad.push(`값 ${fieldValue(evs)}`);
      }
      assert.deepEqual(bad.slice(0, 5), [], `${bad.length}번`);
    });

    it('Shift는 대개 글자보다 먼저(수십~수백 ms) 누르고, 매번 같은 간격이 아니다', async () => {
      const typer = await load(platform);
      const leads: number[] = [];
      for (let run = 0; run < 30; run++) {
        const evs = await typeOnce(typer, 'ab Cd');
        const sd = evs.find((e) => e.p.code === 'ShiftLeft' && e.p.type === 'rawKeyDown')!;
        const c = evs.find((e) => e.p.code === 'KeyC' && e.p.type === 'keyDown')!;
        leads.push(c.t - sd.t);
      }
      assert.ok(leads.every((l) => l >= 30 && l <= 400), leads.join(','));
      assert.ok(new Set(leads).size > 10, leads.join(','));
    });
  });
}

describe('휴먼 타자로 칠 수 없는 글자', () => {
  it('탭 문자(진짜 Tab 키는 다음 칸으로 넘어감)와 두벌식 한 글자가 안 되는 낱자는 거절', async () => {
    const { unsupportedForHuman } = await import('../../src/page/human-keys.js');
    assert.deepEqual(unsupportedForHuman('a\tb'), ['\t']);
    assert.deepEqual(unsupportedForHuman('ㄳ'), ['ㄳ']);
    assert.deepEqual(unsupportedForHuman('네ㅋㅋ ㅘ 값 Hello!\n'), []);
  });
});
