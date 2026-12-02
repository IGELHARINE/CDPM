// 원격 슬롯: 표기 읽기, 호출 나누기, Tailscale 정보 읽기, 공유 슬롯 범위.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseRemoteSlot, relabel } from '../../src/remote/peers.js';
import { parseSlotSet } from '../../src/remote/serve.js';
import { displayName, isTailscaleIPv4, nodeName, tailscaleCli, parseStatus, parseWhois } from '../../src/remote/tailscale.js';
import { routeOf } from '../../src/remote/wrap.js';

describe('원격 슬롯 표기', () => {
  it('"office:3"을 PC와 번호로 읽는다', () => {
    assert.deepEqual(parseRemoteSlot('office:3'), { pc: 'office', slot: 3 });
    assert.deepEqual(parseRemoteSlot('Desktop-AB12CD3:12'), { pc: 'desktop-ab12cd3', slot: 12 });
    assert.equal(parseRemoteSlot(3), null);
    assert.equal(parseRemoteSlot('office'), null);
    assert.equal(parseRemoteSlot('office:300'), null);
    assert.equal(parseRemoteSlot('../x:3'), null);
  });

  it('내 슬롯이면 그대로, 원격이면 번호로 바꿔 넘긴다', () => {
    assert.deepEqual(routeOf({ slot: 3 }), { kind: 'local' });
    assert.deepEqual(routeOf({}), { kind: 'local' });
    assert.deepEqual(routeOf({ slot: 'office:3', agent: 'a' }), { kind: 'remote', pc: 'office', args: { slot: 3, agent: 'a' } });
    assert.deepEqual(routeOf({ slots: ['office:3', 'office:4'] }), { kind: 'remote', pc: 'office', args: { slots: [3, 4] } });
  });

  it('내 슬롯과 원격 슬롯, 여러 PC를 한 번에 섞으면 거절한다', () => {
    assert.equal(routeOf({ slots: [1, 'office:3'] }).kind, 'error');
    assert.equal(routeOf({ slots: ['office:3', 'home:3'] }).kind, 'error');
  });

  it('결과의 [Slot N]에 PC 이름을 붙인다', () => {
    const r = relabel({ content: [{ type: 'text', text: '[Slot 3] 1 tab(s)\n[Slot 12] x' }, { type: 'image', data: 'x', mimeType: 'image/png' }] }, 'office');
    assert.equal((r.content[0] as { text: string }).text, '[Slot office:3] 1 tab(s)\n[Slot office:12] x');
    assert.equal(r.content[1].type, 'image');
  });
});

describe('Tailscale 정보', () => {
  it('기기 이름은 DNS 이름 첫 부분 (한글·공백 이름 대신)', () => {
    assert.equal(nodeName('my-macbook-pro.tail1.ts.net.', '홍길동의 MacBook Pro'), 'my-macbook-pro');
    assert.equal(nodeName(undefined, 'DESKTOP-AB12CD3'), 'desktop-ab12cd3');
  });

  it('보여 줄 이름: 원래 PC 이름, Tailscale에서 이름을 바꿨으면 바꾼 이름', () => {
    assert.equal(displayName('macbook-pro.t.ts.net.', '홍길동의 MacBook Pro'), '홍길동의 MacBook Pro');
    assert.equal(displayName('desktop-ab12cd3.t.ts.net.', 'DESKTOP-AB12CD3'), 'DESKTOP-AB12CD3');
    assert.equal(displayName('office-pc.t.ts.net.', 'DESKTOP-AB12CD3'), 'office-pc');
    assert.equal(displayName(undefined, 'PC'), 'PC');
  });

  it('status: 켜져 있을 때만, 내 기기와 다른 기기', () => {
    assert.equal(parseStatus({ BackendState: 'Stopped', Self: {} }), null);
    const st = parseStatus({
      BackendState: 'Running',
      Self: { DNSName: 'mac.t.ts.net.', TailscaleIPs: ['100.1.2.3'], UserID: 7, OS: 'macOS' },
      Peer: { k: { DNSName: 'pc.t.ts.net.', TailscaleIPs: ['100.4.5.6'], UserID: 7, Online: true, OS: 'windows' } },
    })!;
    assert.equal(st.self.name, 'mac');
    assert.equal(st.self.userId, '7');
    assert.deepEqual(st.peers.map((p) => [p.name, p.online, p.userId]), [['pc', true, '7']]);
  });

  it('whois: 기기 주인과 태그', () => {
    assert.deepEqual(parseWhois({ Node: { Name: 'pc.t.ts.net.', User: 7 } }), { name: 'pc', userId: '7', tagged: false });
    assert.equal(parseWhois({ Node: { Name: 'srv.t.ts.net.', User: 9, Tags: ['tag:server'] } })!.tagged, true);
    assert.equal(parseWhois({}), null);
  });

  it('Tailscale을 나중에 깔아도 다시 찾는다 ("없다"를 기억하지 않음)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-ts-'));
    const fake = path.join(dir, 'tailscale');
    const old = process.env.CDPM_TAILSCALE;
    process.env.CDPM_TAILSCALE = fake;
    try {
      const before = tailscaleCli();
      assert.ok(before !== fake, '아직 없음');
      fs.writeFileSync(fake, '');
      assert.equal(tailscaleCli(), fake, '깔고 나면 바로 찾음');
    } finally {
      if (old === undefined) delete process.env.CDPM_TAILSCALE; else process.env.CDPM_TAILSCALE = old;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Tailscale 주소 범위 (100.64.0.0/10)', () => {
    assert.ok(isTailscaleIPv4('100.101.102.103'));
    assert.ok(isTailscaleIPv4('100.64.0.1'));
    assert.ok(!isTailscaleIPv4('100.63.0.1'));
    assert.ok(!isTailscaleIPv4('192.168.0.3'));
    assert.ok(!isTailscaleIPv4('127.0.0.1'));
  });
});

describe('공유 슬롯 범위 (--slots)', () => {
  it('범위와 낱개를 읽는다', () => {
    assert.deepEqual([...parseSlotSet('3-5,9')], [3, 4, 5, 9]);
    assert.deepEqual([...parseSlotSet('7')], [7]);
  });
  it('이상한 값은 거절한다', () => {
    for (const bad of ['', '0', '5-3', '1-100', 'a', '3,,x']) assert.throws(() => parseSlotSet(bad));
  });
});
