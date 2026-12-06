// 휴먼 입력: 누를 자리·마우스 길이 사람 손처럼 나오는지 (Chrome 없이 확인)
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { humanMove, humanWheel, pointInQuad, swipeDeltas } from '../../src/page/human.js';
import { compose, jamoKeys } from '../../src/page/human-keys.js';
import { humanOn } from '../../src/service.js';
import type { PageSession } from '../../src/cdp/sessions.js';

describe('휴먼 입력', () => {
  it('누를 자리는 요소 안쪽의 정수 좌표이고, 매번 정가운데에 몰리지 않는다', () => {
    const quad = [100, 200, 260, 200, 260, 248, 100, 248]; // 160×48 버튼
    const pts = Array.from({ length: 300 }, () => pointInQuad(quad));
    for (const p of pts) {
      assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
      assert.ok(p.x > 100 && p.x < 260 && p.y > 200 && p.y < 248, JSON.stringify(p));
    }
    assert.ok(new Set(pts.map((p) => `${p.x},${p.y}`)).size > 30, '자리가 여러 곳으로 흩어져야 함');
    assert.ok(pts.filter((p) => p.x === 180 && p.y === 224).length < 30, '정가운데만 누르면 안 됨');
  });

  it('마우스는 순간이동하지 않고 여러 번에 나눠 목표에 도착한다 (정수 좌표, 같은 자리 이벤트는 가끔만)', async () => {
    const sent: { x: number; y: number }[] = [];
    const s = { mouse: { x: 100, y: 100 }, evaluate: async () => ({ value: { w: 1280, h: 800 } }) } as unknown as PageSession;
    await humanMove(s, async (_m, p) => { sent.push({ x: p.x as number, y: p.y as number }); }, { x: 600, y: 400 });
    assert.ok(sent.length >= 10, `이동 ${sent.length}번`);
    assert.deepEqual(sent.at(-1), { x: 600, y: 400 });
    assert.deepEqual(s.mouse, { x: 600, y: 400 });
    for (const p of sent) assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
    const same = sent.filter((p, i) => i > 0 && p.x === sent[i - 1].x && p.y === sent[i - 1].y).length;
    assert.ok(same <= sent.length * 0.3, `같은 자리 ${same}/${sent.length}`);
    // 직선에서 벗어난 점이 있어야 한다 (매번 완전한 직선이면 티가 난다): 여러 번 해서 한 번이라도 휘면 된다
    let bent = false;
    for (let k = 0; k < 5 && !bent; k++) {
      const pts: { x: number; y: number }[] = [];
      const s2 = { mouse: { x: 0, y: 0 }, evaluate: async () => ({ value: { w: 1280, h: 800 } }) } as unknown as PageSession;
      await humanMove(s2, async (_m, p) => { pts.push({ x: p.x as number, y: p.y as number }); }, { x: 800, y: 0 });
      bent = pts.some((p) => Math.abs(p.y) > 1);
    }
    assert.ok(bent, '완전한 직선만 나오면 안 됨');
  });

  it('한글은 두벌식 자모 키로 치고, 조합 순서가 실제 입력기와 같다 (도 → 돗 → 도|서 → 성)', () => {
    assert.deepEqual(jamoKeys('성'), ['ㅅ', 'ㅓ', 'ㅇ']);
    assert.deepEqual(jamoKeys('왔'), ['ㅇ', 'ㅗ', 'ㅏ', 'ㅆ']);
    assert.deepEqual(jamoKeys('닭'), ['ㄷ', 'ㅏ', 'ㄹ', 'ㄱ']);
    const keys = ['ㄷ', 'ㅗ', 'ㅅ', 'ㅓ', 'ㅇ'];
    assert.deepEqual(keys.map((_, i) => compose(keys.slice(0, i + 1))), ['ㄷ', '도', '돗', '도서', '도성']);
    for (const w of ['안녕하세요', '왔다갔다', '닭갈비', '읽었다', '뷁', '의사']) assert.equal(compose([...w].flatMap(jamoKeys)), w);
  });

  it('트랙패드 쓸기: 작은 값이 올라갔다 관성으로 1까지 줄고 0으로 끝난다 (한 번 값 최대 40)', () => {
    for (const want of [30, 300, 1500]) {
      const d = swipeDeltas(want);
      assert.equal(d.at(-1), 0);
      assert.ok(Math.max(...d) <= 40, String(Math.max(...d)));
      assert.ok(d.slice(-4, -1).every((v) => v === 1));
      assert.ok(d.length > 30, `이벤트 ${d.length}`);
    }
  });

  it('마우스는 화면 밖(음수·창 너머) 좌표를 보내지 않고, 소수점 목표도 정수로 도착한다', async () => {
    const view = { w: 1280, h: 800 };
    for (let k = 0; k < 40; k++) {
      const sent: { x: number; y: number }[] = [];
      // 처음 이동은 탭 줄(y=0)에서 들어오고, 목표는 맨 위 가장자리 근처 (휘거나 지나치면 화면 밖으로 나가기 쉬움)
      const s = { slot: 7000 + k, evaluate: async () => ({ value: view }) } as unknown as PageSession;
      const to = { x: 20 + Math.random() * 1240 + 0.5, y: 3 + Math.random() * 10 + 0.5 };
      await humanMove(s, async (_m, p) => { sent.push({ x: p.x as number, y: p.y as number }); }, to);
      for (const p of sent) {
        assert.ok(p.x >= 0 && p.y >= 0 && p.x < view.w && p.y < view.h, `화면 밖 ${JSON.stringify(p)}`);
        assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y), `소수점 ${JSON.stringify(p)}`);
      }
      assert.deepEqual(sent.at(-1), { x: Math.round(to.x), y: Math.round(to.y) });
    }
  });

  it('트랙패드 휠(맥): 쓸기 끝(0) 이벤트는 가로도 0, 한 쓸기 안의 가로 흔들림은 한쪽으로만', { skip: process.platform !== 'darwin' }, async () => {
    for (let k = 0; k < 6; k++) {
      const ev: { dx: number; dy: number }[] = [];
      let pos = 0;
      const s = { slot: 7500 + k, mouse: { x: 600, y: 400 }, evaluate: async () => ({ value: { w: 1280, h: 800 } }) } as unknown as PageSession;
      await humanWheel(s, async (m, p) => { if (m === 'Input.dispatchMouseEvent' && p.type === 'mouseWheel') { ev.push({ dx: p.deltaX as number, dy: p.deltaY as number }); pos += p.deltaY as number; } }, { x: 600, y: 400 }, 900, async () => pos, { path: false });
      let swipe: number[] = [];
      for (const e of ev) {
        if (e.dy === 0) {
          assert.equal(e.dx, 0, '끝 이벤트 가로값');
          assert.ok(new Set(swipe.filter((x) => x).map(Math.sign)).size <= 1, `가로 흔들림 방향 ${swipe}`);
          swipe = [];
        } else swipe.push(e.dx);
      }
    }
  });

  it('창 없는(헤드리스) 슬롯에서는 켜지지 않는다', () => {
    assert.equal(humanOn({ human: true }), true);
    assert.equal(humanOn({ human: true, headless: true }), false);
    assert.equal(humanOn({ headless: false }), false);
    assert.equal(humanOn(undefined), false);
  });
});
