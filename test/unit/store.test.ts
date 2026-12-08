import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runAutoSetup } from '../../src/auto-setup.js';
import { isStatuslineConfigured, setupStatusline } from '../../src/statusline-setup.js';
import { barsFor, buildIcon, encodePng, precompensate, renderIcon, ICON_SIZES } from '../../src/taskbar/icon.js';

const run = promisify(execFile);
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-unit-'));
  process.env.CDPM_HOME = home;
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('기록부', () => {
  it('여러 프로세스가 동시에 써도 하나도 잃지 않음', async () => {
    const storeUrl = new URL('../../src/registry/store.js', import.meta.url).href;
    const script = `
      const { updateRegistry } = await import(${JSON.stringify(storeUrl)});
      for (let i = 0; i < 20; i++) {
        await updateRegistry((r) => {
          const s = (r.slots['1'] ??= { launchedAt: '', nextTabSeq: 1, tabs: {} });
          const seq = s.nextTabSeq++;
          s.tabs['T' + process.pid + '-' + i] = { id: 't' + seq, seq, seenAt: '', openedBy: 'x' };
        });
      }`;
    await Promise.all(Array.from({ length: 5 }, () =>
      run(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, CDPM_HOME: home } })));
    const { readRegistry } = await import('../../src/registry/store.js');
    const s = readRegistry().slots['1'];
    assert.equal(Object.keys(s.tabs).length, 100);
    assert.equal(s.nextTabSeq, 101);
    assert.equal(new Set(Object.values(s.tabs).map((t) => t.id)).size, 100);
  });

  it('잠금을 쥔 프로세스가 죽었으면 풀고 진행', async () => {
    const { paths } = await import('../../src/paths.js');
    const { withLock } = await import('../../src/registry/lock.js');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(paths.lock(), '4194300'); // 존재하지 않는 PID
    assert.equal(await withLock(() => 42), 42);
    assert.ok(!fs.existsSync(paths.lock()));
  });

  it('죽은 잠금을 여러 프로세스가 동시에 정리해도 두 프로세스가 함께 들어가지 않음', async () => {
    const lockUrl = new URL('../../src/registry/lock.js', import.meta.url).href;
    const pathsUrl = new URL('../../src/paths.js', import.meta.url).href;
    const inside = path.join(home, 'inside');
    // 잠금 안에서 매번 "잡은 채로 죽은" 상태(죽은 PID)를 남긴다 → 다음 차례는 매번 죽은 잠금을 정리해야 들어감
    const script = `
      const fs = await import('node:fs');
      const { withLock } = await import(${JSON.stringify(lockUrl)});
      const { paths } = await import(${JSON.stringify(pathsUrl)});
      for (let i = 0; i < 30; i++) {
        await withLock(async () => {
          fs.closeSync(fs.openSync(${JSON.stringify(inside)}, 'wx')); // 다른 프로세스가 안에 있으면 EEXIST
          await new Promise((r) => setTimeout(r, 2));
          fs.unlinkSync(${JSON.stringify(inside)});
          fs.writeFileSync(paths.lock(), '4194300');
        }, 30_000);
      }`;
    await Promise.all(Array.from({ length: 6 }, () =>
      run(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, CDPM_HOME: home } })));
  });

  it('기록부를 잠깐 못 읽으면 빈 기록부로 덮어쓰지 않고 실패', async () => {
    const { paths } = await import('../../src/paths.js');
    const { readFileIfExists } = await import('../../src/registry/lock.js');
    const { updateRegistry, readRegistry } = await import('../../src/registry/store.js');
    assert.equal(readFileIfExists(path.join(home, 'none.json')), undefined);
    // 읽기 오류(파일 자리에 폴더 → EISDIR)는 "없음"이 아니다
    fs.mkdirSync(paths.registry(), { recursive: true });
    assert.throws(() => readFileIfExists(paths.registry()));
    await assert.rejects(updateRegistry((r) => { r.slots['1'] = { launchedAt: '', nextTabSeq: 1, tabs: {} }; }));
    assert.ok(fs.statSync(paths.registry()).isDirectory(), '덮어쓰지 않음');
    assert.deepEqual(readRegistry().slots, {}, '읽기만 하는 쪽은 그대로 빈 기록부');
  });

  it('잠금을 쥔 프로세스가 살아 있으면 오래돼도 뺏지 않음', async () => {
    const { paths } = await import('../../src/paths.js');
    const { withLock, LockTimeoutError } = await import('../../src/registry/lock.js');
    fs.writeFileSync(paths.lock(), String(process.pid));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(paths.lock(), old, old);
    await assert.rejects(withLock(() => 1, 200), LockTimeoutError);
  });
});

describe('메시지', () => {
  it('보내기, 받는 사람 필터, 읽음 처리', async () => {
    const { sendMessage, takeUnread } = await import('../../src/registry/messages.js');
    await sendMessage(1, 'A', '모두에게', null);
    await sendMessage(1, 'A', 'B에게만', 'B');
    await sendMessage(1, 'B', 'B가 보냄', null);
    const forB = await takeUnread(1, 'B');
    assert.deepEqual(forB.map((m) => m.text), ['모두에게', 'B에게만']);
    assert.deepEqual(await takeUnread(1, 'B'), []);
    const forC = await takeUnread(1, 'C');
    assert.deepEqual(forC.map((m) => m.text), ['모두에게', 'B가 보냄']);
    await sendMessage(1, 'A', '새 소식', null);
    assert.deepEqual((await takeUnread(1, 'B')).map((m) => m.text), ['새 소식']);
  });

  it('1000줄을 넘으면 최근 500줄만 남김', async () => {
    const { sendMessage } = await import('../../src/registry/messages.js');
    const { paths } = await import('../../src/paths.js');
    fs.mkdirSync(path.dirname(paths.messages(2)), { recursive: true });
    const lines = Array.from({ length: 1000 }, (_, i) => JSON.stringify({ seq: i + 1, at: '', from: 'A', to: null, text: String(i) }));
    fs.writeFileSync(paths.messages(2), lines.join('\n') + '\n');
    const m = await sendMessage(2, 'A', '마지막', null);
    assert.equal(m.seq, 1001);
    const kept = fs.readFileSync(paths.messages(2), 'utf8').trim().split('\n');
    assert.equal(kept.length, 500);
    assert.equal(JSON.parse(kept.at(-1)!).text, '마지막');
  });

  it('wait: 기다리는 동안 온 메시지를 받음', async () => {
    const { sendMessage, waitUnread, takeUnread } = await import('../../src/registry/messages.js');
    await takeUnread(3, 'B');
    setTimeout(() => void sendMessage(3, 'A', '왔다', null), 300);
    const got = await waitUnread(3, 'B', 5);
    assert.deepEqual(got.map((m) => m.text), ['왔다']);
  });

  it('wait: 메시지가 오면 바로 깨어남 (확인 간격 1초를 기다리지 않음)', async () => {
    const { sendMessage, waitUnread, takeUnread } = await import('../../src/registry/messages.js');
    await takeUnread(4, 'B');
    for (const delay of [150, 600, 1300]) {
      let sentAt = 0;
      setTimeout(() => { sentAt = Date.now(); void sendMessage(4, 'A', `${delay}`, null); }, delay);
      const got = await waitUnread(4, 'B', 10);
      const lag = Date.now() - sentAt;
      assert.deepEqual(got.map((m) => m.text), [`${delay}`]);
      assert.ok(lag < 300, `${delay}ms 뒤 보낸 메시지를 ${lag}ms 늦게 받음`);
    }
  });

  it('wait: 다른 프로세스가 보낸 메시지도 바로 받음', async () => {
    const { waitUnread, takeUnread } = await import('../../src/registry/messages.js');
    await takeUnread(5, 'B');
    const msgUrl = new URL('../../src/registry/messages.js', import.meta.url).href;
    const script = `const { sendMessage } = await import(${JSON.stringify(msgUrl)}); await new Promise((r) => setTimeout(r, 400)); await sendMessage(5, 'other', '밖에서', 'B'); console.log(Date.now());`;
    const child = run(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, CDPM_HOME: home } });
    const got = await waitUnread(5, 'B', 10);
    const gotAt = Date.now();
    const sentAt = Number((await child).stdout.trim());
    assert.deepEqual(got.map((m) => m.text), ['밖에서']);
    assert.ok(gotAt - sentAt < 300, `${gotAt - sentAt}ms 늦게 받음`);
  });

  it('wait: 기다리는 동안 메시지 파일을 다시 읽지 않음', async () => {
    const { takeUnread, waitUnread } = await import('../../src/registry/messages.js');
    const { paths } = await import('../../src/paths.js');
    const { sendMessage } = await import('../../src/registry/messages.js');
    await sendMessage(6, 'A', '처음', null);
    await takeUnread(6, 'B');
    const file = paths.messages(6);
    const orig = fs.readFileSync;
    let reads = 0;
    (fs as { readFileSync: unknown }).readFileSync = ((f: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (f === file) reads++;
      return (orig as (...a: unknown[]) => unknown)(f, ...rest);
    }) as typeof fs.readFileSync;
    try {
      const t0 = Date.now();
      assert.deepEqual(await waitUnread(6, 'B', 2), []);
      assert.ok(Date.now() - t0 >= 1900, '기다린 시간이 짧음');
    } finally {
      (fs as { readFileSync: unknown }).readFileSync = orig;
    }
    assert.equal(reads, 0, `2초 동안 메시지 파일을 ${reads}번 읽음`);
  });

  it('파일이 같은 크기로 통째로 바뀌어도 새 내용을 읽음', async () => {
    const { takeUnread } = await import('../../src/registry/messages.js');
    const { paths } = await import('../../src/paths.js');
    const file = paths.messages(7);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = (seq: number, text: string) => JSON.stringify({ seq, at: new Date().toISOString(), from: 'A', to: null, text }) + '\n';
    fs.writeFileSync(file, line(1, 'x'));
    await takeUnread(7, 'B');
    await takeUnread(7, 'B');
    fs.writeFileSync(file + '.tmp', line(2, 'y'));
    fs.renameSync(file + '.tmp', file);
    assert.deepEqual((await takeUnread(7, 'B')).map((m) => m.text), ['y']);
  });
});

describe('아이콘', () => {
  it('PNG 시그니처와 크기', () => {
    const png = encodePng(renderIcon(7, 32), 32);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(png.readUInt32BE(16), 32);
    assert.equal(png.readUInt32BE(20), 32);
  });
  it('ICO에 모든 크기가 들어감 (256은 0으로 표기)', () => {
    const ico = buildIcon(30);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), ICON_SIZES.length);
    const sizes = ICON_SIZES.map((_, i) => ico[6 + i * 16]);
    assert.deepEqual(sizes, ICON_SIZES.map((s) => (s >= 256 ? 0 : s)));
  });
  it('큰 아이콘 보정: 작업표시줄 방식(실측한 4칸→3칸 보간)으로 줄이면 원래 그림이 된다', () => {
    const n = 24, m = 32;
    const src = renderIcon(7, n);
    const big = precompensate(src, n);
    const sample = (o: number) => { const p = 4 * Math.floor(o / 3) + [0.25, 5 / 3, 35 / 12][o % 3]; const i = Math.floor(p); return [i, p - i] as const; };
    let total = 0, count = 0;
    for (let oy = 0; oy < n; oy++) for (let ox = 0; ox < n; ox++) for (let ch = 0; ch < 4; ch++) {
      if (src[(oy * n + ox) * 4 + 3] < 255 && ch < 3) continue; // 반투명 가장자리 색은 알파와 함께 비교하기 어려워 알파로만 본다
      const [ix, fx] = sample(ox), [iy, fy] = sample(oy);
      const v = (x: number, y: number) => big[(Math.min(y, m - 1) * m + Math.min(x, m - 1)) * 4 + ch];
      const got = (v(ix, iy) * (1 - fx) + v(ix + 1, iy) * fx) * (1 - fy) + (v(ix, iy + 1) * (1 - fx) + v(ix + 1, iy + 1) * fx) * fy;
      total += Math.abs(got - src[(oy * n + ox) * 4 + ch]); count++;
    }
    assert.ok(total / count <= 2, `평균 차이 ${total / count}`);
  });
  it('배경 없이 슬롯 색 전자시계 숫자 + 그림자 (모서리는 투명)', () => {
    const size = 64;
    const px = renderIcon(1, size); // 1번 = #2563EB
    const at = (x: number, y: number) => [...px.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
    for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63], [4, 32]]) assert.equal(at(x, y)[3], 0, `(${x},${y})는 투명해야 함`);
    let color = 0, shadow = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const [r, g, b, a] = at(x, y);
      if (a === 255 && r === 0x25 && g === 0x63 && b === 0xeb) color++;
      else if (a > 20 && a < 200 && r + g + b < 30) shadow++;
    }
    assert.ok(color > 100, `슬롯 색 픽셀 ${color}`);
    assert.ok(shadow > 10, `그림자 픽셀 ${shadow}`);
  });
  it('숫자는 아이콘 가운데에: "1"처럼 한쪽 세그먼트만 켜지는 숫자도, 두 자리도', () => {
    // 큰 크기는 정확히 가운데, 작은 크기는 정수 픽셀에 맞추므로 반 픽셀 안
    for (const size of [512, 64, 32, 24, 16]) {
      for (const n of [1, 7, 8, 12, 30, 99]) {
        const bars = barsFor(String(n), size);
        const lo = Math.min(...bars.map((b) => b.cx - (b.horizontal ? b.len / 2 : b.t / 2)));
        const hi = Math.max(...bars.map((b) => b.cx + (b.horizontal ? b.len / 2 : b.t / 2)));
        assert.ok(Math.abs((lo + hi) / 2 - size / 2) <= (size > 64 ? 0.01 : 0.5), `${size}px ${n}: 가운데 ${(lo + hi) / 2}`);
        assert.ok(lo >= 0 && hi <= size, `${size}px ${n}: 아이콘 밖으로 나감 (${lo}~${hi})`);
      }
    }
    // 작은 크기에서는 세그먼트 두께가 정수 픽셀이고 곧은 변이 픽셀 경계에 놓인다 (작업표시줄에서 번지지 않게)
    for (const b of barsFor('88', 24)) {
      assert.ok(Number.isInteger(b.t), `두께 ${b.t}`);
      const edge = (b.horizontal ? b.cy : b.cx) - b.t / 2;
      assert.ok(Math.abs(edge - Math.round(edge)) < 1e-9, `변 위치 ${edge}`);
    }
    assert.equal(barsFor('8', 64).length, 7);
    assert.equal(barsFor('1', 64).length, 2);
  });
});

describe('상태줄 켜기', () => {
  const CMD = '"node" "/x/dist/cli.js" statusline';
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-sl-'));
    return { dir, p: { claudeSettings: path.join(dir, 'claude', 'settings.json'), ccstatusline: path.join(dir, 'cc', 'settings.json') } };
  };
  const write = (f: string, d: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d)); };
  const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

  it('상태줄이 없으면 Claude 설정에 넣고 다른 설정은 그대로, 백업 남김', () => {
    const { p } = setup();
    write(p.claudeSettings, { model: 'x' });
    assert.equal(isStatuslineConfigured(p), false);
    assert.equal(setupStatusline(p, CMD).state, 'claude');
    const s = read(p.claudeSettings);
    assert.equal(s.model, 'x');
    assert.equal(s.statusLine.command, CMD);
    assert.equal(s.statusLine.refreshInterval, 3);
    assert.ok(fs.existsSync(p.claudeSettings + '.before-cdpm'));
    assert.equal(setupStatusline(p, CMD).state, 'already');
  });
  it('ccstatusline이면 내용 있는 마지막 줄 다음에 위젯 추가', () => {
    const { p } = setup();
    write(p.claudeSettings, { statusLine: { type: 'command', command: 'ccstatusline.exe' } });
    write(p.ccstatusline, { version: 3, lines: [[{ id: '1', type: 'model' }], [], []] });
    assert.equal(setupStatusline(p, CMD).state, 'ccstatusline');
    const cc = read(p.ccstatusline);
    assert.equal(cc.lines.length, 3);
    assert.equal(cc.lines[1][0].commandPath, CMD);
    assert.equal(cc.version, 3);
    assert.equal(read(p.claudeSettings).statusLine.refreshInterval, 3);
    assert.ok(isStatuslineConfigured(p));
  });
  it('이미 켜져 있어도 다시 그리는 주기가 없거나 길면 3초로', () => {
    const { p } = setup();
    write(p.claudeSettings, { statusLine: { type: 'command', command: CMD, refreshInterval: 10 } });
    assert.equal(setupStatusline(p, CMD).state, 'already');
    assert.equal(read(p.claudeSettings).statusLine.refreshInterval, 3);
    assert.equal(read(p.claudeSettings).statusLine.command, CMD);
  });
  it('다른 상태줄이면 바꾸지 않음', () => {
    const { p } = setup();
    write(p.claudeSettings, { statusLine: { type: 'command', command: 'my-line.sh' } });
    assert.equal(setupStatusline(p, CMD).state, 'other');
    assert.equal(read(p.claudeSettings).statusLine.command, 'my-line.sh');
  });
});

describe('자동 설정 (업데이트 때 항목별 판단)', () => {
  const fake = (name: string, store: Set<string>, calls: string[]) => ({
    name,
    present: () => store.has(name),
    apply: () => { calls.push(name); store.add(name); return `${name} 넣음`; },
  });
  const tmpState = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-as-')), 'auto-setup.json');

  it('처음에는 모두 넣고, 같은 버전에서는 다시 하지 않음', () => {
    const file = tmpState();
    const store = new Set<string>();
    const calls: string[] = [];
    const items = ['a', 'b'].map((n) => fake(n, store, calls));
    runAutoSetup(items, file, 5);
    assert.deepEqual(calls, ['a', 'b']);
    runAutoSetup(items, file, 5);
    assert.deepEqual(calls, ['a', 'b'], '같은 버전이면 아무것도 안 함');
  });

  it('업데이트하면 남아 있는 것만 갱신하고, 사용자가 지운 것은 되살리지 않음', () => {
    const file = tmpState();
    const store = new Set<string>();
    const calls: string[] = [];
    const items = ['a', 'b'].map((n) => fake(n, store, calls));
    runAutoSetup(items, file, 5);
    store.delete('b'); // 사용자가 b를 지움 (cdpm unsetup 포함)
    calls.length = 0;
    runAutoSetup([...items, fake('c', store, calls)], file, 6); // 새 버전, 새 항목 c
    assert.deepEqual(calls, ['a', 'c'], 'a는 갱신, b는 되살리지 않음, 새 항목 c는 넣음');
    assert.equal(store.has('b'), false);
  });

  it('넣지 못한 항목이 있으면 이 버전을 끝난 것으로 적지 않고 다음에 다시', () => {
    const file = tmpState();
    const store = new Set<string>();
    const calls: string[] = [];
    let broken = true; // 처음에는 설정 파일이 깨져 있어서 안 들어감
    const flaky = { name: 'x', present: () => store.has('x'), apply: () => { calls.push('x'); if (!broken) store.add('x'); return ''; } };
    runAutoSetup([flaky], file, 7);
    assert.deepEqual(calls, ['x']);
    broken = false;
    runAutoSetup([flaky], file, 7); // 같은 버전이어도 다시 시도
    assert.deepEqual(calls, ['x', 'x']);
    assert.equal(store.has('x'), true);
    runAutoSetup([flaky], file, 7); // 이제 끝났으니 다시 하지 않음
    assert.deepEqual(calls, ['x', 'x']);
  });

  it('사용자가 직접 켜는 항목(권한 허용)은 자동으로 새로 넣지 않고, 이미 켜 둔 사람만 새 내용으로 갱신', () => {
    const optIn = (name: string, store: Set<string>, calls: string[]) => ({ ...fake(name, store, calls), optIn: true });
    // 새 사용자: 넣지 않는다
    const f1 = tmpState(); const s1 = new Set<string>(); const c1: string[] = [];
    runAutoSetup([fake('statusline', s1, c1), optIn('permissions', s1, c1)], f1, 21);
    assert.deepEqual(c1, ['statusline']);
    // 이미 켜 둔 사용자(설정에 들어 있음): 새 버전에서 갱신한다
    const f2 = tmpState(); const s2 = new Set<string>(['permissions']); const c2: string[] = [];
    runAutoSetup([optIn('permissions', s2, c2)], f2, 21);
    assert.deepEqual(c2, ['permissions']);
  });

  it('예전 표시 파일(auto-setup-vN.done)만 있는 사용자도 지운 것은 되살리지 않음', () => {
    const file = tmpState();
    fs.writeFileSync(path.join(path.dirname(file), 'auto-setup-v9.done'), 'x');
    const store = new Set<string>(['statusline']); // claudeMd는 사용자가 지운 상태
    const calls: string[] = [];
    runAutoSetup([fake('statusline', store, calls), fake('claudeMd', store, calls)], file, 13);
    assert.deepEqual(calls, ['statusline']);
  });
});

describe('처음 온 에이전트의 메시지', () => {
  it('슬롯을 지금 켜기 전에 오간 메시지는 전달하지 않는다', async () => {
    const { sendMessage, takeUnread } = await import('../../src/registry/messages.js');
    const { updateRegistry } = await import('../../src/registry/store.js');
    await sendMessage(9, 'old', '지난 작업의 지시', null);
    await new Promise((r) => setTimeout(r, 15));
    await updateRegistry((r) => { r.slots['9'] = { launchedAt: new Date().toISOString(), nextTabSeq: 1, tabs: {} }; });
    await new Promise((r) => setTimeout(r, 15));
    await sendMessage(9, 'peer', '로그인 끝', null);
    assert.deepEqual((await takeUnread(9, 'newcomer')).map((m) => m.text), ['로그인 끝']);
  });
});
