// 새 버전 알림: 버전 비교, 같은 버전은 하루에 한 번만, 끄기 설정
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-upd-'));
process.env.CDPM_HOME = home;
delete process.env.CDPM_TEST_PORT_BASE;
delete process.env.CDPM_NO_UPDATE_CHECK;
const { isNewer, updateNote, updateLineForHuman } = await import('../../src/update-check.js');
const { VERSION } = await import('../../src/version.js');
const state = (s: object) => fs.writeFileSync(path.join(home, 'update.json'), JSON.stringify(s));
const bump = (v: string) => v.split('.').map((n, i, a) => (i === a.length - 1 ? Number(n) + 1 : n)).join('.');

it('버전 비교', () => {
  assert.equal(isNewer('0.1.10', '0.1.9'), true);
  assert.equal(isNewer('0.2.0', '0.1.99'), true);
  assert.equal(isNewer('0.1.9', '0.1.9'), false);
  assert.equal(isNewer('0.1.8', '0.1.9'), false);
  assert.equal(isNewer('0.2.0-beta.1', '0.1.9'), false);
});

it('최신이면 알리지 않고, 새 버전이 있으면 한 번만 알린다 (하루 안에 다시 알리지 않음)', () => {
  state({ checkedAt: Date.now(), latest: VERSION });
  assert.equal(updateNote(), undefined);
  assert.equal(updateLineForHuman(), undefined);
  const next = bump(VERSION);
  state({ checkedAt: Date.now(), latest: next });
  const note = updateNote();
  assert.match(note ?? '', new RegExp(`CDPM ${next.replace(/\./g, '\\.')} is available`));
  assert.match(updateLineForHuman() ?? '', /npm install -g cdpm-mcp@latest/);
  assert.equal(updateNote(), undefined, '같은 프로세스에서 두 번째는 알리지 않는다');
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'update.json'), 'utf8'));
  assert.equal(saved.toldVersion, next);
});

it('config.json의 updateCheck: false면 끈다', () => {
  state({ checkedAt: Date.now(), latest: bump(bump(VERSION)) });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ updateCheck: false }));
  assert.equal(updateLineForHuman(), undefined);
  fs.rmSync(path.join(home, 'config.json'));
});
