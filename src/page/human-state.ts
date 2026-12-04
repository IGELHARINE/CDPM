// 휴먼 슬롯 상태를 여러 Claude 세션이 이어 쓰게: 마우스 자리·한/영·누르는 버릇을 슬롯 차례를 넘길 때 파일로 넘긴다.
// (세션마다 따로 기억하면 다른 세션이 조작한 뒤 마우스가 옛 자리에서 순간이동해 나타난다)
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.js';
import { slotHumanMouse, slotHumanPress } from './human.js';
import { slotHumanIme } from './human-keys.js';

type State = { mouse?: { x: number; y: number }; ime?: 'en' | 'ko'; press?: 'tap' | 'click' };

export function loadHumanState(slot: number) {
  let st: State;
  try { st = JSON.parse(fs.readFileSync(paths.humanState(slot), 'utf8')) as State; } catch { return; }
  if (st.mouse && Number.isFinite(st.mouse.x) && Number.isFinite(st.mouse.y)) slotHumanMouse.set(slot, { x: Math.round(st.mouse.x), y: Math.round(st.mouse.y) });
  if (st.ime === 'en' || st.ime === 'ko') slotHumanIme.set(slot, st.ime);
  if (st.press === 'tap' || st.press === 'click') slotHumanPress.set(slot, st.press);
}

export function saveHumanState(slot: number) {
  const st: State = { mouse: slotHumanMouse.get(slot), ime: slotHumanIme.get(slot), press: slotHumanPress.get(slot) };
  const file = paths.humanState(slot);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st));
    fs.renameSync(tmp, file);
  } catch { /* 못 써도 조작은 그대로 (다음 세션은 자기 기억으로) */ }
}
