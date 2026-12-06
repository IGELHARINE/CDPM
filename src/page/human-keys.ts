// 휴먼 입력의 타자: 사람 기록처럼 키를 친다.
// - 한글은 두벌식 자판 키(ㄷ = E키)를 누르고 조합 이벤트(compositionstart/update/end)로 "ㄷ → 도 → 돗 → 서 → 성"처럼 조합한다.
// - 한글·영어가 바뀌면 한/영 전환 키(맥 CapsLock, 윈도우 한/영)를 먼저 누른다.
// - 키를 누르고 있는 시간·다음 키까지 간격이 무작위라 빠르게 칠 때는 앞 키를 떼기 전에 다음 키를 누른다(겹침).
// - Shift는 글자보다 먼저 누르고 늦게 뗀다 (앞뒤 키와는 겹치지 않게: 실제로는 그 키도 Shift가 걸린다).
import type { PageSession } from '../cdp/sessions.js';
import { charKey, macCommands, parseCombo, type KeyDef } from './keys.js';
import { clock, lognormal, rand } from './human.js';
import { CdpmError } from '../errors.js';

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;
const MAC = process.platform === 'darwin';

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const VOWEL_PAIRS: Record<string, string> = { 'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ' };
const FINAL_PAIRS: Record<string, string> = { 'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ' };
const split2 = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));
const VOWEL_SPLIT = split2(VOWEL_PAIRS), FINAL_SPLIT = split2(FINAL_PAIRS);
/** 두벌식 자판: 자모 → [키 글자, Shift] */
const KEYMAP: Record<string, [string, boolean]> = {
  ㅂ: ['q', false], ㅈ: ['w', false], ㄷ: ['e', false], ㄱ: ['r', false], ㅅ: ['t', false], ㅛ: ['y', false], ㅕ: ['u', false], ㅑ: ['i', false], ㅐ: ['o', false], ㅔ: ['p', false],
  ㅁ: ['a', false], ㄴ: ['s', false], ㅇ: ['d', false], ㄹ: ['f', false], ㅎ: ['g', false], ㅗ: ['h', false], ㅓ: ['j', false], ㅏ: ['k', false], ㅣ: ['l', false],
  ㅋ: ['z', false], ㅌ: ['x', false], ㅊ: ['c', false], ㅍ: ['v', false], ㅠ: ['b', false], ㅜ: ['n', false], ㅡ: ['m', false],
  ㅃ: ['q', true], ㅉ: ['w', true], ㄸ: ['e', true], ㄲ: ['r', true], ㅆ: ['t', true], ㅒ: ['o', true], ㅖ: ['p', true],
};
const isVowel = (j: string) => JUNG.includes(j) && j.length === 1;
const isSyllable = (ch: string) => ch >= '가' && ch <= '힣';
export const isHangul = (ch: string) => isSyllable(ch) || ch in KEYMAP || ch in VOWEL_SPLIT || ch in FINAL_SPLIT;

/** 글자 → 칠 자모 키 순서 (겹모음·겹받침은 두 번) */
export function jamoKeys(ch: string): string[] {
  if (!isSyllable(ch)) return (VOWEL_SPLIT[ch] ?? FINAL_SPLIT[ch] ?? ch).split('');
  const code = ch.charCodeAt(0) - 0xac00;
  const cho = CHO[Math.floor(code / 588)], jung = JUNG[Math.floor((code % 588) / 28)], jong = JONG[code % 28];
  return [cho, ...(VOWEL_SPLIT[jung] ?? jung).split(''), ...(jong ? (FINAL_SPLIT[jong] ?? jong).split('') : [])];
}

/** 두벌식 오토마타: 친 자모 순서 → 화면 글자 (마지막 글자가 아직 조합 중인 글자) */
export function compose(keys: string[]): string {
  let out = '';
  let cho = '', jung = '', jong = '';
  const cur = () => cho && jung ? String.fromCharCode(0xac00 + CHO.indexOf(cho) * 588 + JUNG.indexOf(jung) * 28 + JONG.indexOf(jong)) : cho || jung;
  const flush = () => { out += cur(); cho = jung = jong = ''; };
  for (const j of keys) {
    if (!isVowel(j)) {
      if (cho && jung) {
        if (!jong && JONG.includes(j)) jong = j;
        else if (jong && FINAL_PAIRS[jong + j]) jong = FINAL_PAIRS[jong + j];
        else { flush(); cho = j; }
      } else { flush(); cho = j; }
    } else if (jong) {
      // 받침이 다음 글자의 첫소리로 넘어간다 (겹받침이면 뒤쪽만)
      const [keep, move] = FINAL_SPLIT[jong] ? FINAL_SPLIT[jong].split('') : ['', jong];
      jong = keep;
      flush();
      cho = move;
      jung = j;
    } else if (jung && VOWEL_PAIRS[jung + j]) jung = VOWEL_PAIRS[jung + j];
    else if (cho && !jung) jung = j;
    else { flush(); jung = j; }
  }
  return out + cur();
}

type Stroke =
  | { kind: 'char'; ch: string; def: KeyDef; shift: boolean }
  | { kind: 'jamo'; jamo: string; def: KeyDef; shift: boolean }
  | { kind: 'toggle'; def: KeyDef; shift: false; to: 'en' | 'ko' }
  | { kind: 'commit'; def: KeyDef; shift: false };

const TOGGLE: KeyDef = MAC ? { key: 'CapsLock', code: 'CapsLock', keyCode: 20 } : { key: 'HangulMode', code: 'Lang1', keyCode: 21 };
/** 윈도우 한/영 키는 입력기가 가져가서 페이지에 키 이벤트가 안 간다 (실측) → 보내지 않고 시간만 쓴다 */
const TOGGLE_SILENT = !MAC;
/** 입력기가 처리 중인 키: 윈도우는 key가 'Process'(229), 맥은 자모 글자 (실측) */
const imeKey = (jamo: string) => (MAC ? jamo : 'Process');
const SHIFT = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 };
/** 조합 끊기: 앞 글자에 다음 자모가 붙어 버릴 때(네+ㅋ → 넼) 사람은 오른쪽 화살표로 조합을 끝내고 이어 친다 */
const COMMIT_KEY: KeyDef = { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 };
/** 맥 Chrome은 지우기 같은 편집 키에 편집 명령을 같이 줘야 실제로 지운다 */
const BACK_CMD = MAC ? macCommands(parseCombo('Backspace')!) : [];

/** 칠 글자를 사람이 누를 키 순서로 바꾼다 (한/영 전환 포함). 오타 흉내는 하지 않는다: 틀린 글자를 지우는 사이 멈추거나 글자 수 제한·인증번호 칸이면 값이 틀어진다 */
/** 한/영 상태는 탭이 아니라 사람(슬롯) 하나의 것이다. 전환 키를 실제로 누른 때에 바뀐다 (도중에 멈추면 누른 데까지만) */
const slotIme = new Map<number, 'en' | 'ko'>();
const imeOf = (s: PageSession) => slotIme.get(s.slot) ?? s.imeMode;
const setIme = (s: PageSession, m: 'en' | 'ko') => { s.imeMode = m; slotIme.set(s.slot, m); };
export const slotHumanIme = { get: (slot: number) => slotIme.get(slot), set: (slot: number, m: 'en' | 'ko') => { slotIme.set(slot, m); } };

function plan(s: PageSession, text: string): Stroke[] {
  const out: Stroke[] = [];
  let mode = imeOf(s);
  // 지금 조합으로 이어지는 한글 묶음 (친 자모, 나와야 할 글자): 다음 글자의 자모가 앞 글자에 붙어 버리면 먼저 조합을 끊는다
  let segKeys: string[] = s.composing ? jamoKeys(s.composing) : [], segWant = s.composing || '';
  const toMode = (m: 'en' | 'ko') => { if (mode !== m) { out.push({ kind: 'toggle', def: TOGGLE, shift: false, to: m }); mode = m; segKeys = []; segWant = ''; } };
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (isHangul(ch)) {
      toMode('ko');
      const ks = jamoKeys(ch);
      if (segKeys.length && compose([...segKeys, ...ks]) !== segWant + ch) { out.push({ kind: 'commit', def: COMMIT_KEY, shift: false }); segKeys = []; segWant = ''; }
      segKeys.push(...ks);
      segWant += ch;
      for (const j of ks) {
        const [k, shift] = KEYMAP[j] ?? [j, false];
        out.push({ kind: 'jamo', jamo: j, def: { key: j, code: `Key${k.toUpperCase()}`, keyCode: k.toUpperCase().charCodeAt(0) }, shift });
      }
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) toMode('en');
    segKeys = []; segWant = ''; // 한글 아닌 키는 조합을 끝낸다
    const { def, shift } = charKey(ch);
    out.push({ kind: 'char', ch, def, shift });
  }
  return out;
}

/**
 * 사람 박자로 친다. 키마다 누르는 시각·떼는 시각을 먼저 정하고(간격이 누르는 시간보다 짧으면 겹침),
 * 그 시각표대로 보낸다. 한글 조합은 누르는 순간 조합 글자를 바꾸고, 조합이 끝난 글자는 확정한다.
 * 끝에 조합 중인 글자는 확정해서 칸에 넣는다 (사람이 다른 곳을 누르거나 Enter를 칠 때와 같은 결과).
 */
/** 휴먼 입력으로 사람처럼 칠 수 있는 글자: 미국 자판 글자·기호, 한글, 줄바꿈 */
export function unsupportedForHuman(text: string): string[] {
  const bad = new Set<string>();
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (isHangul(ch) ? compose(jamoKeys(ch)) === ch : ch === '\n' || (ch >= ' ' && ch <= '~')) continue;
    bad.add(ch);
  }
  return [...bad];
}

/**
 * keepOpen: 끝에 조합 중인 글자를 확정하지 않고 열어 둘지 (true를 돌려주면 열어 둔다).
 * 사람은 마지막 글자를 따로 확정하지 않는다: 다른 곳을 누르거나 Tab을 치면 그때 크롬이 조합을 끝낸다(compositionend 하나).
 * 억지로 확정하면 같은 글자의 조합 갱신·입력 이벤트가 한 번 더 찍혀 사람 기록과 달라진다 (실측).
 */
export async function humanTypeText(s: PageSession, send: Send, text: string, opts: { keepOpen?: () => Promise<boolean> } = {}) {
  const bad = unsupportedForHuman(text);
  if (bad.length) {
    throw new CdpmError(`Not typed (human input): ${bad.slice(0, 10).map((c) => JSON.stringify(c)).join(' ')} can't be typed like a person here (other-language input methods such as Japanese/Chinese, emoji and other symbols are not emulated; they would arrive as non-human key events). Tell the user this text needs those characters and ask how to proceed (type it by hand, or turn human input off for this step).`);
  }
  const strokes = plan(s, text);
  // 지금 눌려 있는 키 (멈출 때 떼기 위해)
  const held = new Map<string, Record<string, unknown>>();
  const rawSend = send;
  send = async (method, params) => {
    const r = await rawSend(method, params); // 실제로 보낸 뒤에만 기록 (못 누른 키를 떼지 않게)
    if (method === 'Input.dispatchKeyEvent') {
      const code = String(params.code ?? params.key ?? '');
      if (params.type === 'keyDown' || params.type === 'rawKeyDown') held.set(code, { key: params.key, code: params.code, windowsVirtualKeyCode: params.windowsVirtualKeyCode, modifiers: 0 });
      else if (params.type === 'keyUp') held.delete(code);
    }
    return r;
  };
  type Ev = { t: number; seq: number; run: () => Promise<unknown> };
  const evs: Ev[] = [];
  let seq = 0;
  const at = (t: number, run: () => Promise<unknown>) => evs.push({ t, seq: seq++, run });
  // 조합 상태 (보낼 때 차례대로 바뀐다)
  // 앞 입력에서 열어 둔 조합이 있으면 이어서 조합한다 (사람이 같은 칸에 이어서 칠 때와 같음)
  let composing = s.composing;
  let keys: string[] = composing ? jamoKeys(composing) : [];
  s.composing = '';
  const commit = async () => {
    if (composing) await send('Input.insertText', { text: composing });
    keys = [];
    composing = '';
  };
  let t = 0;
  // Shift 상태: 실제 키보드에서는 Shift가 눌린 동안 친 키는 모두 Shift가 걸린다.
  // 그래서 Shift는 앞 키들을 다 뗀 뒤에 누르고, Shift 없는 다음 키를 누르기 전에 뗀다 (키마다 붙는 Shift 표시와 실제 상태가 늘 같게)
  let shiftHeld = false, shiftUpWant = 0, shiftUpMin = 0;
  const shiftUp = (u: number) => at(u, () => send('Input.dispatchKeyEvent', { type: 'keyUp', ...SHIFT, modifiers: 0 }));
  let lastUpAll = 0; // 지금까지 누른 키 중 가장 늦게 떼는 시각
  const lastUpOf = new Map<string, number>(); // 같은 키는 떼기 전에 다시 누를 수 없다
  for (let i = 0; i < strokes.length; i++) {
    const st = strokes[i], prev = strokes[i - 1];
    // 다음 키까지 간격 (로그정규, 대부분 80~400ms). 전환 키·띄어쓰기 뒤는 조금 더 쉰다
    let gap = i === 0 ? rand(40, 160) : lognormal(160, 0.42, 55, 900);
    if (prev?.kind === 'toggle' || st.kind === 'toggle') gap += rand(80, 320);
    if (prev?.kind === 'char' && prev.ch === ' ' && Math.random() < 0.3) gap += rand(100, 450);
    t += gap;
    const hold = st.kind === 'toggle' ? rand(40, 150) : lognormal(100, 0.22, 45, 200);
    // 같은 키(ll, ㅇㅇ 등): 앞에 누른 것을 뗀 뒤에야 다시 누른다
    const sameUp = lastUpOf.get(st.def.code);
    if (sameUp !== undefined && t < sameUp + 15) t = sameUp + rand(15, 45);
    if (shiftHeld && !st.shift) {
      // Shift는 앞 글자를 뗀 뒤 늦게 떼지만, Shift 없는 이 키를 누르기 전에는 뗀다
      let u = Math.min(shiftUpWant, t - rand(8, 30));
      if (u < shiftUpMin) { u = shiftUpMin; t = Math.max(t, u + rand(15, 45)); }
      shiftUp(u);
      shiftHeld = false;
    }
    if (st.shift && !shiftHeld) {
      // Shift는 글자보다 먼저 누른다. 다만 앞에 누른 키를 모두 뗀 뒤에 (아니면 그 키를 떼는 이벤트가 Shift 없이 찍힌다)
      let sd = t - rand(70, 240);
      const after = lastUpAll + rand(10, 40);
      if (sd < after) { sd = after; t = Math.max(t, sd + rand(40, 120)); }
      at(sd, () => send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...SHIFT, modifiers: 8 }));
      shiftHeld = true;
    }
    const down = t, up = t + hold;
    lastUpOf.set(st.def.code, up);
    lastUpAll = Math.max(lastUpAll, up);
    // 이어서 Shift 글자를 치면 계속 누르고 있다
    if (st.shift) { shiftUpMin = up + rand(8, 20); shiftUpWant = up + rand(20, 350); }
    const mods = st.shift ? 8 : 0;
    const d = st.def;
    if (st.kind === 'toggle') {
      const to = st.to;
      // 조합 중에 한/영을 바꾸면 입력기가 그 글자를 확정한다
      if (TOGGLE_SILENT) { at(down, async () => { await commit(); setIme(s, to); }); continue; }
      at(down, async () => {
        if (composing) { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: imeKey(d.key), code: d.code, windowsVirtualKeyCode: 229, modifiers: 0 }); await commit(); }
        else await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: 0 });
        setIme(s, to);
      });
      at(up, () => send('Input.dispatchKeyEvent', { type: 'keyUp', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: 0 }));
      continue;
    }
    if (st.kind === 'commit') {
      // 조합 중 화살표: 입력기가 받아 조합을 확정한다 (키 눌림은 입력기 처리 중 229)
      at(down, async () => {
        if (composing) { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: imeKey(d.key), code: d.code, windowsVirtualKeyCode: 229, modifiers: 0 }); await commit(); }
        else await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: 0 });
      });
      at(up, () => send('Input.dispatchKeyEvent', { type: 'keyUp', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: 0 }));
      continue;
    }
    if (st.kind === 'jamo') {
      at(down, async () => {
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: imeKey(d.key), code: d.code, windowsVirtualKeyCode: 229, modifiers: mods });
        keys.push(st.jamo);
        const shown = compose(keys);
        if (shown.length > 1) {
          // 앞 글자 조합이 끝났다 → 확정하고 남은 글자로 새 조합
          composing = shown.slice(0, -1);
          await commit();
          keys = jamoKeys(shown.slice(-1));
          composing = shown.slice(-1);
        } else composing = shown;
        await send('Input.imeSetComposition', { text: composing, selectionStart: composing.length, selectionEnd: composing.length });
      });
    } else {
      at(down, async () => {
        if (composing) {
          // 조합 중에 다른 키(띄어쓰기·영어·전환)를 치면 입력기가 그 키를 받아 조합을 확정하고 글자를 넣는다:
          // 키 눌림(입력기 처리 중, 229) → 확정 → 그 키의 글자 (키 누르기 전에 따로 확정하면 키 없는 확정이 먼저 보인다: 실험)
          await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: imeKey(d.key), code: d.code, windowsVirtualKeyCode: 229, modifiers: mods });
          await commit();
          const ch = st.kind === 'char' ? (d.text ?? st.ch) : '';
          if (ch) await send('Input.dispatchKeyEvent', { type: 'char', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods, text: ch === '\n' ? '\r' : ch, unmodifiedText: ch === '\n' ? '\r' : ch });
          return;
        }
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods, text: d.text ?? st.ch, unmodifiedText: d.text ?? st.ch });
      });
    }
    if (st.kind === 'jamo' && !MAC) {
      // 윈도우 한글 입력: 떼면 'Process' 떼기 뒤에 그 자리 영문 키 떼기가 하나 더 온다 (실측: Process/KeyE → e/KeyE)
      const latin = d.code.slice(3).toLowerCase();
      const latinKey = st.shift ? latin.toUpperCase() : latin;
      at(up, async () => {
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Process', code: d.code, windowsVirtualKeyCode: 229, modifiers: mods });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: latinKey, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods });
      });
      continue;
    }
    at(up, () => send('Input.dispatchKeyEvent', { type: 'keyUp', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods }));
  }
  if (shiftHeld) shiftUp(shiftUpWant);
  evs.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const c = clock();
  try {
    for (const e of evs) {
      await c.at(e.t);
      await e.run();
      c.catchUp(e.t); // 보내기가 밀렸으면 뒤 키들도 그만큼 미룬다 (누르는 시간·간격이 1ms로 뭉개지지 않게)
    }
    if (composing && opts.keepOpen && (await opts.keepOpen().catch(() => false))) s.composing = composing;
    else await commit();
  } catch (err) {
    // 조합 중에 멈췄으면 그 조합은 칸에 열린 채로 남아 있다: 지켜볼 수 있으면 다음 입력이 이어 치거나 확정한다
    s.composing = composing && opts.keepOpen && (await opts.keepOpen().catch(() => false)) ? composing : '';
    // 도중에 멈추면(다른 창이 앞으로 옴 등) 누르고 있던 키를 떼고 끝낸다 (눌린 채로 남지 않게)
    for (const k of [...held.values()]) await send('Input.dispatchKeyEvent', { ...k, type: 'keyUp' }).catch(() => undefined);
    throw err;
  }
}

/** 칸 비우기: 짧은 글은 Backspace를 하나씩, 길면 전체 선택 단축키 뒤 Backspace (사람이 하는 대로) */
export async function humanClear(s: PageSession, send: Send, length: number, selectAll: () => Promise<void>) {
  if (length <= 0) return;
  if (length > 12) {
    await selectAll();
    await new Promise((r) => setTimeout(r, rand(60, 180)));
    length = 1;
  }
  const c = clock();
  let t = 0;
  for (let i = 0; i < length; i++) {
    t += i === 0 ? rand(40, 150) : lognormal(230, 0.35, 90, 600);
    await c.at(t);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, ...(BACK_CMD.length ? { commands: BACK_CMD } : {}) });
    c.catchUp(t);
    await c.at((t += lognormal(105, 0.2, 50, 180)));
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    c.catchUp(t);
  }
  await new Promise((r) => setTimeout(r, rand(150, 400)));
}
