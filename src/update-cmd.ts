// `cdpm update`: npm에서 최신 CDPM을 받아 설치하고 확인한다.
// 설치되면 cdpm serve·옵저버는 1분 안에 스스로 새 버전으로 바뀌고, 슬롯은 그대로 돈다.
// 열려 있는 Claude Code 창은 /mcp 다시 연결(Codex는 다시 켜기)해야 새 버전을 쓴다. 다른 PC의 원격 슬롯은 그 PC에서 따로 cdpm update.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CdpmError } from './errors.js';
import { checkNowForCli, isNewer, latestKnown } from './update-check.js';
import { installedVersion, VERSION } from './version.js';

/** 이 CDPM이 npm 전역 설치본인지 (git 사본이면 npm으로 덮지 않는다) */
function isNpmInstall(): boolean {
  return /[\\/]node_modules[\\/]cdpm-mcp[\\/]/.test(fileURLToPath(import.meta.url));
}

export async function updateCommand(rest: string[]): Promise<void> {
  if (!isNpmInstall()) {
    throw new CdpmError('이 CDPM은 npm 전역 설치본이 아니라서(git 사본 등) cdpm update로 바꾸지 않아요. 그 폴더에서 git pull 뒤 npm install 하세요.');
  }
  await checkNowForCli(true);
  const target = rest.find((a) => /^\d+(\.\d+)*$/.test(a)) ?? latestKnown();
  const before = installedVersion() ?? VERSION;
  if (!target) throw new CdpmError('npm에서 최신 버전을 확인하지 못했어요. 인터넷 연결을 확인하고 다시 해 보세요.');
  if (!rest.includes('--force') && !isNewer(target, before)) { console.log(`이미 최신이에요 (CDPM ${before}).`); return; }
  console.log(`CDPM ${before} → ${target} 설치 중…`);
  const win = process.platform === 'win32';
  const r = spawnSync(win ? 'npm.cmd' : 'npm', ['install', '-g', `cdpm-mcp@${target}`, '--allow-scripts=koffi'], { stdio: 'inherit', shell: win });
  if (r.status !== 0) throw new CdpmError(`설치하지 못했어요 (npm 종료 코드 ${r.status ?? r.error?.message}). 직접: npm install -g cdpm-mcp@${target}`);
  const now = installedVersion();
  if (now !== target) throw new CdpmError(`설치 뒤 버전이 ${now ?? '알 수 없음'}이에요 (기대: ${target}). npm 전역 경로가 이 CDPM과 다른지 확인하세요.`);
  console.log([
    `CDPM ${target} 설치됨.`,
    '- 슬롯은 그대로 켜져 있어요 (다시 켤 필요 없음).',
    '- cdpm serve와 옵저버(폰 화면 포함)는 1분 안에 스스로 새 버전으로 바뀌어요.',
    '- 열려 있는 Claude Code 창은 /mcp → 다시 연결(Codex는 다시 켜기)하면 새 버전을 써요.',
    '- 다른 PC의 원격 슬롯을 쓰면 그 PC에서도 cdpm update 하세요.',
  ].join('\n'));
}
