// Claude Code 등이 띄우는 stdio MCP 서버 (창마다 하나). 실제 일은 이 창 전용 "엔진"(자식 프로세스, 예전의 MCP 서버 그대로)이 하고,
// 여기는 창과의 연결을 쥐고 요청을 엔진에 넘기기만 한다. 그래서
// - CDPM을 업데이트하면(디스크 버전이 바뀜) 새 버전 엔진을 띄워 다음 호출부터 그쪽으로 보낸다. /mcp 다시 연결이 필요 없다.
//   (stdio MCP 서버가 스스로 꺼지면 Claude Code는 "실패"로 두고 다시 켜 주지 않는다: 그래서 연결 쪽은 꺼지지 않고 안쪽만 바꾼다)
// - 하던 호출(browser_wait 등)은 옛 엔진에서 끝까지 가고, 끝나면 옛 엔진을 닫는다.
// - 도구 목록이 달라졌으면 tools/list_changed를 보내 새 도구·옵션이 보이게 한다.
// - 엔진이 죽으면 다음 호출 때 새로 띄운다.
// 가볍게 둔다: 도구 코드(tools/register 등)를 불러오지 않는다. 안내문·자동 설정(CLAUDE.md 규칙 등)은 엔진이 한다
// (엔진은 늘 디스크의 새 코드라, 업데이트 뒤 새 규칙도 엔진이 적용한다).
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { codexListChangedOn, isCodexClient } from './codex-setup.js';
import { installedVersion, VERSION } from './version.js';

/** 이 창의 기본 에이전트 이름 (엔진을 갈아타도 같은 이름을 쓰게 엔진에 넘긴다) */
const DEFAULT_AGENT = `claude-${randomBytes(2).toString('hex')}`;

interface Engine { client: Client; version: string; tools: Tool[]; sig: string; active: number; stale: boolean; dead: boolean }

const errorResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });
/** 업데이트를 알아챈 뒤 새 엔진을 띄우기까지 기다리는 시간 (npm이 파일을 다 바꿀 때까지) */
const SETTLE_MS = Number(process.env.CDPM_ENGINE_SETTLE_MS ?? 8000);
const CHECK_MS = Number(process.env.CDPM_ENGINE_CHECK_MS ?? 5000);

export async function startRelay() {
  const server = new Server({ name: 'cdpm', version: VERSION }, { capabilities: { tools: { listChanged: true } } });
  // 창이 연결하면(initialize) 그 클라이언트 이름(Claude Code, Codex 등)으로 엔진을 띄우고, 엔진이 고른 안내문을 그대로 돌려준다
  let clientName = '';
  const inner = server as unknown as { _oninitialize: (req: any) => Promise<unknown>; _instructions?: string };
  const onInit = inner._oninitialize.bind(inner);
  inner._oninitialize = async (req: any) => {
    clientName = String(req?.params?.clientInfo?.name ?? '');
    try { inner._instructions = (await engineNow()).client.getInstructions(); } catch { /* 엔진이 못 뜨면 안내문 없이 (첫 호출 때 다시 띄운다) */ }
    return onInit(req);
  };

  let engine: Promise<Engine> | undefined;
  let current: Engine | undefined;
  /** 창에 마지막으로 준 도구 목록 */
  let listedSig = '';
  /** 다음 도구 결과에 한 번 붙일 안내 */
  let pendingNote = '';

  async function spawnEngine(): Promise<Engine> {
    // 디스크에 지금 깔린 CDPM 파일로 띄운다 (업데이트됐으면 새 코드)
    const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, 'engine'],
      env: { ...(process.env as Record<string, string>), CDPM_ENGINE: '1', CDPM_DEFAULT_AGENT: DEFAULT_AGENT },
      stderr: 'inherit',
    });
    const client = new Client({ name: clientName || 'cdpm', version: VERSION });
    await client.connect(transport);
    const tools = (await client.listTools()).tools;
    const e: Engine = { client, version: client.getServerVersion()?.version ?? '', tools, sig: JSON.stringify(tools), active: 0, stale: false, dead: false };
    client.onclose = () => {
      e.dead = true;
      if (current === e) { current = undefined; engine = undefined; }
    };
    return e;
  }

  function engineNow(): Promise<Engine> {
    if (!engine) {
      const p = spawnEngine();
      engine = p;
      p.then((e) => {
        current = e;
        // 새 엔진의 도구 목록이 창이 아는 것과 다르면 알린다
        if (listedSig && e.sig !== listedSig) void server.sendToolListChanged().catch(() => undefined);
      }, () => { if (engine === p) engine = undefined; });
    }
    return engine;
  }

  /** 갈아탄 뒤 하던 호출이 남아 아직 안 닫은 옛 엔진들 */
  const retired = new Set<Engine>();
  function retire(e: Engine) {
    e.stale = true;
    retired.add(e);
    if (current === e) { current = undefined; engine = undefined; }
    if (!e.active) { retired.delete(e); void e.client.close().catch(() => undefined); }
  }

  // 업데이트 확인: 디스크 버전이 지금 엔진과 달라지면 (파일이 다 바뀔 때까지 잠깐 기다린 뒤) 새 엔진으로 갈아탄다.
  // 새 엔진이 못 뜨면 옛 엔진을 그대로 쓰고 다음에 다시 해 본다.
  let seen = '';
  let seenAt = 0;
  let swapping = false;
  setInterval(() => {
    const e = current;
    const disk = installedVersion();
    if (!e || !disk || disk === e.version || swapping) { seen = ''; return; }
    if (seen !== disk) { seen = disk; seenAt = Date.now(); return; }
    if (Date.now() - seenAt < SETTLE_MS) return;
    swapping = true;
    spawnEngine().then((fresh) => {
      const old = current;
      process.stderr.write(`[cdpm] switched to CDPM ${fresh.version} (was ${old?.version ?? '?'})${old?.active ? `; ${old.active} running call(s) finish on the old one` : ''}\n`);
      current = fresh;
      engine = Promise.resolve(fresh);
      if (old) retire(old);
      if (listedSig && fresh.sig !== listedSig) {
        void server.sendToolListChanged().catch(() => undefined);
        // Codex는 이 알림을 기본으로 무시한다: 새 도구는 /new 뒤에 보인다고 다음 결과에 한 번 알린다
        if (isCodexClient(clientName) && !codexListChangedOn()) pendingNote = `[CDPM updated to ${fresh.version}] Existing CDPM tools already run the new version. Tools or options added by this update appear in Codex only after /new or a restart (or right away after \`cdpm setup codex\`). Tell the user once, in one short line.`;
      }
    }, (err) => {
      process.stderr.write(`[cdpm] new engine ${disk} did not start, keeping ${e.version}: ${(err as Error)?.message ?? err}\n`);
    }).finally(() => { swapping = false; seen = ''; });
  }, CHECK_MS).unref();

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const e = await engineNow();
    listedSig = e.sig;
    return { tools: e.tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const name = req.params.name;
    const args = { ...(req.params.arguments ?? {}) } as Record<string, unknown>;
    for (let attempt = 0; ; attempt++) {
      let e: Engine;
      try {
        e = await engineNow();
      } catch (err) {
        if (attempt === 0) continue;
        return errorResult(`CDPM could not start: ${(err as Error)?.message ?? err}`);
      }
      // 이미 죽은 엔진이면 보내지 않고 새로 띄운다 (보내지 않았으니 두 번 실행되지 않는다)
      if (e.dead) { if (current === e) { current = undefined; engine = undefined; } if (attempt === 0) continue; }
      if (!e.tools.some((t) => t.name === name)) return errorResult(`Unknown CDPM tool: ${name}.`);
      e.active++;
      try {
        const r = (await e.client.callTool({ name, arguments: args }, undefined, { timeout: 16 * 60_000, signal: extra.signal })) as CallToolResult;
        if (pendingNote) { r.content = [...(r.content ?? []), { type: 'text', text: pendingNote }]; pendingNote = ''; }
        return r;
      } catch (err) {
        const msg = String((err as Error)?.message ?? err);
        if (attempt === 0 && /Not connected/i.test(msg)) continue;
        return errorResult(`CDPM stopped during ${name} (${msg}). It may or may not have run: check the page (e.g. browser_snapshot) before trying again.`);
      } finally {
        e.active--;
        if (e.stale && !e.active) { retired.delete(e); void e.client.close().catch(() => undefined); }
      }
    }
  });

  await server.connect(new StdioServerTransport());
  // 창 쪽이 끝나면(파이프가 닫히면) 엔진들을 닫고 같이 끝난다 (남아 돌지 않게)
  let ending = false;
  const end = () => {
    if (ending) return;
    ending = true;
    void Promise.allSettled([current, ...retired].filter((e): e is Engine => !!e).map((e) => e.client.close())).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.stdin.on('end', end);
  process.stdin.on('close', end);
}
