import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function cdpmHome(): string {
  if (process.env.CDPM_HOME) return process.env.CDPM_HOME;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, 'cdpm');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'cdpm');
  return path.join(os.homedir(), '.cdpm');
}

export const paths = {
  registry: () => path.join(cdpmHome(), 'registry.json'),
  lock: () => path.join(cdpmHome(), 'registry.lock'),
  messages: (slot: number) => path.join(cdpmHome(), 'messages', `${slot}.jsonl`),
  cursors: (slot: number) => path.join(cdpmHome(), 'messages', `${slot}.cursors.json`),
  /** 슬롯 프로필. Chrome은 profiles/N 그대로, 다른 브라우저는 profiles/N-brave 처럼 따로 (버전이 다른 브라우저가 한 프로필을 열면 깨지거나 로그인이 풀린다) */
  profile: (slot: number, browser?: string) => path.join(cdpmHome(), 'profiles', browser && browser !== 'chrome' ? `${slot}-${browser}` : String(slot)),
  /** 시크릿(일회용) 슬롯 프로필을 두는 곳. 슬롯을 끄면 그 폴더를 지운다 */
  incognitoRoot: () => path.join(cdpmHome(), 'incognito'),
  /** 돌고 있는 CDPM 프로세스 표시 (파일 이름 = 프로세스 번호). 다른 자동화 프로그램과 구별하려고 */
  procs: () => path.join(cdpmHome(), 'procs'),
  icon: (slot: number) => path.join(cdpmHome(), 'icons', `${slot}.ico`),
  config: () => path.join(cdpmHome(), 'config.json'),
  /** 휴먼 입력으로 정해 둔 슬롯 번호들 (껐다 켜도 남는다) */
  humanSlots: () => path.join(cdpmHome(), 'human-slots.json'),
  /** 슬롯 켜기·끄기 잠금 (여러 Claude 세션이 같은 슬롯을 동시에 켜거나 끄지 않게) */
  slotLock: (slot: number) => path.join(cdpmHome(), 'locks', `slot-${slot}.lock`),
  /** 휴먼 슬롯 조작 차례 (여러 Claude 세션 사이에서도 슬롯마다 하나씩: 사람 하나, 마우스 하나) */
  humanLock: (slot: number) => path.join(cdpmHome(), 'locks', `human-${slot}.lock`),
  /** 휴먼 슬롯의 마우스 자리·한/영 상태·누르는 버릇 (다음 조작이 다른 Claude 세션이어도 이어지게) */
  humanState: (slot: number) => path.join(cdpmHome(), 'human-state', `${slot}.json`),
  /** 탭 조작 잠금 (여러 Claude 세션이 같은 탭을 동시에 조작하지 않게) */
  tabLock: (slot: number, targetId: string) => path.join(cdpmHome(), 'locks', `${slot}-${targetId.replace(/[^A-Za-z0-9]/g, '')}.lock`),
};

export interface CdpmConfig {
  chromePath?: string;
  extraArgs?: string[];
  /** false면 창을 슬롯 색으로 물들이지 않는다 (기본: 물들임) */
  slotTheme?: boolean;
  /** true면 슬롯 Chrome에서도 Google 계정 동기화를 켜 둔다 (기본: 끔) */
  sync?: boolean;
  /** false면 새 CDPM 버전 확인(하루 한 번, npm에서 버전 번호만)을 하지 않는다 (기본: 확인) */
  updateCheck?: boolean;
  /** true면 Chrome의 "이 페이지를 번역할까요?" 제안을 그대로 둔다 (기본: 끔) */
  translate?: boolean;
  /** true면 슬롯 Chrome의 "항상 보안 연결 사용"(HTTPS 우선)을 끄지 않는다 (기본: 끈다. http 전용 사이트가 경고 화면에 막혀서) */
  httpsFirst?: boolean;
  /** 슬롯별 다운로드 폴더 (`cdpm downloads 3 <폴더>`). 빈 문자열은 "기본 폴더로 되돌리기 대기" */
  downloadDirs?: Record<string, string>;
}

export function writeConfig(c: CdpmConfig): void {
  fs.mkdirSync(path.dirname(paths.config()), { recursive: true });
  const tmp = `${paths.config()}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n');
  fs.renameSync(tmp, paths.config());
}

export function readConfig(): CdpmConfig {
  try {
    return JSON.parse(fs.readFileSync(paths.config(), 'utf8')) as CdpmConfig;
  } catch {
    return {};
  }
}

/**
 * MCP·상태줄에 등록할 node 경로. 맥 Homebrew는 process.execPath가 버전 폴더(.../Cellar/node/26.7.0/bin/node)로
 * 나와서 `brew upgrade node` 뒤에 사라지므로, 버전이 바뀌어도 따라가는 opt 바로가기(.../opt/node/bin/node)로 바꾼다.
 * 바로가기가 없거나 다른 OS면 그대로 쓴다.
 */
export function stableNodePath(execPath = process.execPath, exists: (p: string) => boolean = fs.existsSync): string {
  const m = /^(.+)\/Cellar\/(node(?:@[\w.]+)?)\/[^/]+\/bin\/node$/.exec(execPath);
  if (!m) return execPath;
  const stable = `${m[1]}/opt/${m[2]}/bin/node`;
  return exists(stable) ? stable : execPath;
}
