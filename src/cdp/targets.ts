import { portOf } from '../slots.js';

export interface VersionInfo {
  Browser: string;
  webSocketDebuggerUrl: string;
  'Protocol-Version'?: string;
  'User-Agent'?: string;
}

export interface PageTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export type ProbeResult =
  | { state: 'chrome'; version: VersionInfo }
  | { state: 'free' }
  | { state: 'slow' }                       // 연결은 됐지만 제때 답하지 않음 (바쁜 Chrome일 가능성)
  | { state: 'other'; detail: string };

/** 슬롯 포트에 무엇이 있는지 확인한다. */
export async function probe(slot: number, timeoutMs = 1500): Promise<ProbeResult> {
  const url = `http://127.0.0.1:${portOf(slot)}/json/version`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if ((e as Error)?.name === 'TimeoutError') return { state: 'slow' };
    const code = (e as any)?.cause?.code;
    if (code === 'ECONNREFUSED') return { state: 'free' };
    return { state: 'other', detail: String(code ?? (e as Error).message) };
  }
  try {
    const body = (await res.json()) as VersionInfo;
    if (body && typeof body.Browser === 'string' && body.webSocketDebuggerUrl) return { state: 'chrome', version: body };
    return { state: 'other', detail: `HTTP ${res.status}` };
  } catch {
    return { state: 'other', detail: `HTTP ${res.status} (not JSON)` };
  }
}

/** 탭(page) 목록. Chrome이 돌려주는 순서 그대로 (첫 번째가 가장 최근 활성 탭). */
/**
 * 새 탭이 브라우저에 다 자리 잡을 때까지(주소와 제목이 생길 때까지, 최대 5초) 기다린다.
 * 비발디는 탭을 자기 화면(웹 페이지로 만든 UI)에 끼워 넣는 동안 디버거가 먼저 붙으면 그 탭이 빈 주소로 멈춘다 (실측: 켜자마자·새 탭 직후 연결 시).
 * 다른 브라우저는 주소·제목이 바로 생겨 거의 기다리지 않는다.
 */
export async function waitTabSettled(slot: number, targetId: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const t = (await listPages(slot, 2000).catch(() => [] as PageTarget[])).find((x) => x.id === targetId);
    // 주소와 제목이 둘 다 생기면 자리 잡은 것 (비발디는 켜자마자 주소만 about:blank이고 제목이 비어 있는 동안 붙으면 멈춘다)
    if (!t || (t.url && t.title)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function listPages(slot: number, timeoutMs = 10_000): Promise<PageTarget[]> {
  return (await listPagesAndPrints(slot, timeoutMs)).pages;
}

/** 탭 목록과 인쇄 미리보기를 한 번에 (관제 화면이 1초마다 둘 다 볼 때 요청을 한 번으로). */
export async function listPagesAndPrints(slot: number, timeoutMs = 10_000): Promise<{ pages: PageTarget[]; prints: PageTarget[] }> {
  const res = await fetch(`http://127.0.0.1:${portOf(slot)}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  const all = ((await res.json()) as PageTarget[]).map((t) => ({ ...t, title: decodeEntities(t.title) }));
  return {
    pages: all.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://') && !isPrintPreview(t)),
    prints: all.filter(isPrintPreview),
  };
}

/**
 * 인쇄 미리보기는 탭이 아닌데 page 대상(chrome://print/)으로 잡힌다. 어느 탭 것인지 알려 주지 않지만
 * 제목이 그 탭 제목과 같다. 떠 있는 동안 그 탭은 입력 명령에 답하지 않는다 (페이지 스크립트가 print()에서 멈춤).
 */
function isPrintPreview(t: PageTarget): boolean {
  return t.type === 'page' && t.url.startsWith('chrome://print');
}

export async function listPrintPreviews(slot: number, timeoutMs = 3000): Promise<PageTarget[]> {
  const res = await fetch(`http://127.0.0.1:${portOf(slot)}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  return ((await res.json()) as PageTarget[]).filter(isPrintPreview).map((t) => ({ ...t, title: decodeEntities(t.title) }));
}

/** 다른 사이트 iframe(별도 프로세스) 대상들. 대상 ID는 그 iframe의 프레임 ID와 같다. */
export async function listFrameTargets(slot: number, timeoutMs = 10_000): Promise<PageTarget[]> {
  const res = await fetch(`http://127.0.0.1:${portOf(slot)}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  return ((await res.json()) as PageTarget[]).filter((t) => t.type === 'iframe');
}

/** /json/list는 제목을 HTML 엔티티로 준다 (&lt; 등). */
function decodeEntities(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|#39|#x27|nbsp);/g, (_, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' } as Record<string, string>)[e]);
}
