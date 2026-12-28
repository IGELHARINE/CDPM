// 켜기 전 프로필 설정: 번역 제안 끄기, "항상 보안 연결 사용" 끄기, 슬롯별 다운로드 폴더 넣기·되돌리기 (다른 설정은 그대로)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { tuneProfile } from '../../src/chrome/launcher.js';

const read = (d: string) => JSON.parse(fs.readFileSync(path.join(d, 'Default', 'Preferences'), 'utf8'));

describe('프로필 설정 맞추기', () => {
  it('새 프로필: 번역 제안과 "항상 보안 연결 사용"만 끈다', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-tune-'));
    tuneProfile(d, 3, {});
    assert.deepEqual(read(d), { translate: { enabled: false }, https_only_mode_enabled: false, https_first_balanced_mode_enabled: false });
  });

  it('"항상 보안 연결 사용": 사용자가 켜 둔 값과 httpsFirst: true는 그대로', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-tune-'));
    fs.mkdirSync(path.join(d, 'Default'));
    fs.writeFileSync(path.join(d, 'Default', 'Preferences'), JSON.stringify({ https_only_mode_enabled: true }));
    tuneProfile(d, 3, {});
    assert.equal(read(d).https_only_mode_enabled, true);
    const e = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-tune-'));
    tuneProfile(e, 3, { httpsFirst: true });
    assert.equal(read(e).https_only_mode_enabled, undefined);
    assert.equal(read(e).https_first_balanced_mode_enabled, undefined);
  });

  it('다운로드 폴더를 넣고 되돌린다, 다른 설정과 translate: true는 그대로', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-tune-'));
    fs.mkdirSync(path.join(d, 'Default'));
    fs.writeFileSync(path.join(d, 'Default', 'Preferences'), JSON.stringify({ keep: 1, translate: { enabled: true } }));
    tuneProfile(d, 3, { translate: true, downloadDirs: { 3: '/x/dl', 4: '/y' } });
    let p = read(d);
    assert.equal(p.keep, 1);
    assert.equal(p.translate.enabled, true);
    assert.equal(p.download.default_directory, '/x/dl');
    assert.equal(p.savefile.default_directory, '/x/dl');
    assert.equal(p.download.prompt_for_download, false);
    tuneProfile(d, 3, { translate: true, downloadDirs: { 3: '' } });
    p = read(d);
    assert.equal(p.download.default_directory, undefined);
    assert.equal(p.savefile.default_directory, undefined);
    assert.equal(p.download.prompt_for_download, undefined);
  });
});
