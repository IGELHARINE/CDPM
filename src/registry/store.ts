import { paths } from '../paths.js';
import { readFileIfExists, withLock, writeFileAtomic } from './lock.js';

export interface Stamp {
  agent: string;
  at: string;
}

export interface ActionStamp extends Stamp {
  action: string;
  /** agent 이름을 정하지 않고(기본 이름) 한 행동 */
  anon?: boolean;
}

export interface SummaryStamp extends Stamp {
  text: string;
}

export interface TabRecord {
  id: string;            // t1, t2 … 슬롯 안에서 재사용하지 않음
  seq: number;           // 처음 본 순서
  seenAt: string;
  openedBy: string;      // 에이전트 이름, "(외부)", "<에이전트> (페이지가 염)"
  last?: ActionStamp;
  summary?: SummaryStamp;
  /** 이 탭에 걸린 요청 막기 규칙 (건 프로세스가 살아 있는 동안만 유효) */
  blocks?: BlockStamp[];
}

export interface BlockStamp extends Stamp {
  pattern: string;
  pid: number;
  /** 업체·종류 이름으로 막았으면 그 이름 (여러 패턴을 한 줄로 보여 준다) */
  label?: string;
  mode?: 'fail' | 'empty';
}

export interface SlotRecord {
  pid?: number;
  launchedBy?: string;
  launchedAt: string;
  headless?: boolean;
  /** 시크릿(일회용) 슬롯: 임시 프로필로 켰고, 끄면 profileDir를 지운다 */
  incognito?: boolean;
  profileDir?: string;
  /** 프록시로 켰으면 그 주소 (비밀번호는 가림) */
  proxy?: string;
  /** Chrome이 아닌 브라우저로 켰으면 그 이름 (brave 등). 없으면 Chrome */
  browser?: string;
  /** 휴먼 입력: 마우스를 휘어진 길로 움직이고 휠로 스크롤하며 박자를 무작위로 (조금 느려짐) */
  human?: boolean;
  /** 사용자가 멈춘 슬롯 (누가·언제). 있으면 조작 도구가 모두 거절된다 */
  paused?: Stamp;
  summary?: SummaryStamp;
  last?: ActionStamp;     // 슬롯 안에서 마지막 행동 (팝업 귀속, 종료 경고용)
  /** 에이전트들에게 한 번씩 알릴 일 (예: 업데이트 때문에 다시 켬). 10분 지나면 알리지 않는다 */
  notice?: { text: string; at: string };
  /** CDPM이 아닌 프로그램이 이 슬롯 디버깅 포트에 붙은 것을 본 기록 (슬롯을 다시 켜면 사라진다). 그 도구가 Chrome을 바꿨을 수 있다 */
  /** by: 이 판단을 한 CDPM 버전 (없으면 0.1.50 이하의 판단: 믿지 않는다) */
  foreign?: { pid: number; name: string; at: string; by?: string }[];
  /** 에이전트가 browser_wait(user)로 사용자가 직접 할 일(캡차·로그인 등)을 기다리는 중 */
  userWait?: { agent: string; tab: string; tabNo: number; targetId: string; what: string; at: string };
  /** 방금 끝난 사용자 기다리기 (같은 탭을 곧바로 다시 기다리면 알림을 또 띄우지 않으려고) */
  lastUserWait?: { targetId: string; endedAt: string };
  /** 마지막으로 조작한 탭의 페이지 제목 (상태줄용) */
  title?: string;
  /** 마지막으로 조작한 탭의 CDP targetId (상태줄이 그 탭의 지금 제목을 읽을 때 씀) */
  lastTarget?: string;
  nextTabSeq: number;
  tabs: Record<string, TabRecord>;   // key: CDP targetId
}

export interface Registry {
  version: 1;
  slots: Record<string, SlotRecord>;
}

const empty = (): Registry => ({ version: 1, slots: {} });

/** 읽기만 하는 쪽: 못 읽으면 빈 저장소로 본다. */
export function readRegistry(): Registry {
  try {
    return readRegistryForWrite();
  } catch {
    return empty();
  }
}

/** 고쳐 쓸 쪽: 파일이 없거나 깨졌으면 빈 저장소, 잠깐 못 읽으면 던진다 (빈 저장소로 덮어쓰지 않게). */
function readRegistryForWrite(): Registry {
  const raw = readFileIfExists(paths.registry());
  if (raw === undefined) return empty();
  try {
    const r = JSON.parse(raw) as Registry;
    if (r && r.version === 1 && r.slots) return r;
  } catch {
    // 깨졌으면 빈 저장소
  }
  return empty();
}

/** 잠금을 잡고 읽고-고치고-쓴다. mutator의 반환값을 돌려준다. */
export async function updateRegistry<T>(mutator: (r: Registry) => T): Promise<T> {
  return withLock(async () => {
    const r = readRegistryForWrite();
    const result = mutator(r);
    await writeFileAtomic(paths.registry(), JSON.stringify(r, null, 2));
    return result;
  });
}

export function newSlotRecord(launchedBy: string | undefined, at: string, pid?: number): SlotRecord {
  return { pid, launchedBy, launchedAt: at, nextTabSeq: 1, tabs: {} };
}
