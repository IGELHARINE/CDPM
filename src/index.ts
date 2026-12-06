#!/usr/bin/env node
// stdio MCP 서버 시작점.
import { startUpdateCheck } from './update-check.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { pathToFileURL } from 'node:url';
import { autoSetupOnce } from './auto-setup.js';
import { getClientName, isClaudeCode, setClientName } from './client-info.js';
import { autoSetupCodexOnce, isCodexClient } from './codex-setup.js';
import { startSweeper } from './cdp/sessions.js';
import { startSlotWatcher, verifySlotPid, sweepIncognitoProfiles } from './service.js';
import { startTaskbarWatcher } from './taskbar/watcher.js';
import { startDockRefresher } from './taskbar/dock.js';
import { readRegistry } from './registry/store.js';
import { pidAlive } from './util.js';
import { DEFAULT_AGENT, registerTools, serverInstructions } from './tools/register.js';
import { wrapLocal } from './remote/wrap.js';
import { VERSION } from './version.js';

/**
 * Claude Code 등이 띄우는 stdio MCP 서버. 기본은 얇은 연결(relay): 실제 일은 PC마다 하나인 CDPM 본체(core)가 한다
 * (업데이트 때 /mcp 다시 연결·슬롯 재시작이 필요 없게). CDPM_DIRECT=1이면 예전처럼 이 프로세스 안에서 직접 한다.
 */
export async function startServer() {
  if (process.env.CDPM_DIRECT !== '1') return (await import('./relay.js')).startRelay();
  return startDirectServer();
}

export async function startDirectServer() {
  const server = new McpServer({ name: 'cdpm', version: VERSION }, { instructions: serverInstructions(false) });
  // 연결한 클라이언트(clientInfo.name)를 보고 안내를 고른다. Claude Code만 서브에이전트(Agent 도구·cdpm-browser) 안내를 받는다.
  // SDK가 initialize 응답에 instructions를 넣기 직전에 바꿔 끼운다.
  const inner = server.server as unknown as { _oninitialize: (req: any) => Promise<unknown>; _instructions?: string };
  const onInit = inner._oninitialize.bind(inner);
  inner._oninitialize = (req: any) => {
    setClientName(req?.params?.clientInfo?.name);
    inner._instructions = serverInstructions(getClientName());
    return onInit(req);
  };
  // 자동 설정(상태줄·CLAUDE.md 규칙·cdpm-browser·권한)은 ~/.claude를 바꾸므로 Claude Code가 연결했을 때만 한다
  server.server.oninitialized = () => {
    if (isClaudeCode()) autoSetupOnce();
    else if (isCodexClient(getClientName())) autoSetupCodexOnce();
  };
  // 다른 PC의 슬롯("office:3")도 받게 한다 (cdpm serve가 도는 같은 Tailscale 계정의 PC)
  // 시험 전용: "도구@버전"이면 그 버전 엔진에서만 그 도구를 숨긴다 (업데이트된 엔진과 도구 목록이 달라지는 것을 흉내 냄)
  const hide = (process.env.CDPM_TEST_ENGINE_HIDE ?? '').split(',').filter(Boolean).filter((x) => !x.includes('@') || x.endsWith(`@${VERSION}`)).map((x) => x.split('@')[0]);
  if (hide.length) {
    const reg = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
    (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, ...rest: unknown[]) => (hide.includes(String(name)) ? undefined : reg(name, ...rest));
  }
  wrapLocal(server, DEFAULT_AGENT);
  registerTools(server);
  await server.connect(new StdioServerTransport());
  // 창용 연결(relay)이 띄운 엔진: 연결 쪽이 끝나면(파이프가 닫히면) 바로 같이 끝난다 (남아서 슬롯 감시를 계속하지 않게)
  if (process.env.CDPM_ENGINE === '1') for (const ev of ['end', 'close'] as const) process.stdin.on(ev, () => process.exit(0));
  startBackground();
}

/** 슬롯 감시·아이콘·정리 같은 뒤쪽 일 (MCP 서버와 cdpm serve가 같이 쓴다) */
export function startBackground() {
  startTaskbarWatcher(verifySlotPid);
  // macOS Dock 아이콘이 풀렸으면 다시 넣는다 (켜져 있는 창 모드 슬롯만)
  startDockRefresher(() => Object.entries(readRegistry().slots).filter(([, r]) => r.pid && pidAlive(r.pid)).map(([k, r]) => ({ slot: Number(k), pid: r.pid, headless: r.headless })));
  startSlotWatcher();
  // CDPM이 꺼진 사이 끝난 시크릿 슬롯의 임시 프로필을 치운다
  void sweepIncognitoProfiles().catch(() => undefined);
  startSweeper();
  startUpdateCheck();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  startServer().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
