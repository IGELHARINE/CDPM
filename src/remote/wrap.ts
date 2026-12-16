// MCP 도구 등록을 감싸서 원격 슬롯을 끼워 넣는다.
// - 내 쪽(wrapLocal): slot·slots에 "office:3" 같은 원격 슬롯도 받게 하고, 원격 슬롯이면 그 PC의 CDPM으로 넘긴다.
// - 원격 PC 쪽(wrapServe): 공유하기로 한 슬롯·도구만 받고, 누가 무엇을 했는지 화면에 남긴다.
// 도구 하나하나의 코드는 건드리지 않는다.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { VERSION } from '../version.js';
import { callRemote, findRemotes, parseRemoteSlot, relabel, resolvePc } from './peers.js';
import { startRemoteUserWait } from '../user-wait.js';


type Handler = (args: any, extra: any) => Promise<CallToolResult>;
type Shape = Record<string, z.ZodType>;

const textResult = (text: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });

const REMOTE_NOTE = ' Slot on another PC of the user (cdpm serve over Tailscale): "name:N", e.g. "office:3" (see browser_status).';
const remoteSlotStr = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,62}:\d{1,2}$/, 'remote slot looks like "office:3"');

function widen(s: z.ZodType): z.ZodType {
  const optional = s instanceof z.ZodOptional;
  const inner = optional ? (s as z.ZodOptional<z.ZodType>).unwrap() : s;
  const desc = (s.description ?? inner.description ?? '') + REMOTE_NOTE;
  const u = z.union([inner, remoteSlotStr]);
  return optional ? u.optional().describe(desc) : u.describe(desc);
}

function widenList(s: z.ZodType): z.ZodType {
  const optional = s instanceof z.ZodOptional;
  const arr = (optional ? (s as z.ZodOptional<z.ZodType>).unwrap() : s) as z.ZodArray<z.ZodType>;
  const desc = (s.description ?? arr.description ?? '') + ' Remote slots ("office:3") go in their own call, one PC per call.';
  const u = z.array(z.union([arr.element, remoteSlotStr]));
  return optional ? u.optional().describe(desc) : u.describe(desc);
}

type Route =
  | { kind: 'local' }
  | { kind: 'remote'; pc: string; args: Record<string, unknown> }
  | { kind: 'error'; message: string };

/** 이 호출이 내 슬롯용인지, 어느 원격 PC용인지 */
export function routeOf(args: Record<string, unknown>): Route {
  const refs: unknown[] = [];
  if (args.slot !== undefined) refs.push(args.slot);
  if (Array.isArray(args.slots)) refs.push(...args.slots);
  const remote = refs.map(parseRemoteSlot);
  if (!remote.some(Boolean)) return { kind: 'local' };
  if (remote.some((r) => !r)) return { kind: 'error', message: 'Local and remote slots can\'t be mixed in one call. Call once for local slots and once per remote PC.' };
  const pcs = new Set(remote.map((r) => r!.pc));
  if (pcs.size > 1) return { kind: 'error', message: `One remote PC per call (got ${[...pcs].join(', ')}). Call once per PC.` };
  const out: Record<string, unknown> = { ...args };
  if (args.slot !== undefined) out.slot = parseRemoteSlot(args.slot)!.slot;
  if (Array.isArray(args.slots)) out.slots = args.slots.map((v) => parseRemoteSlot(v)!.slot);
  return { kind: 'remote', pc: [...pcs][0], args: out };
}

/** 내 쪽 슬롯 현황 뒤에 원격 PC들의 슬롯 현황을 붙인다 */
async function remoteStatus(agent: string): Promise<string> {
  const pcs = await findRemotes();
  if (!pcs.length) return '';
  const parts = await Promise.all(pcs.map(async (pc) => {
    const differ = pc.version !== VERSION ? ` (this PC: ${VERSION}; features missing on either side are refused with a note)` : '';
    const pending = pc.pending ? ` · CDPM ${pc.pending} is installed there but cdpm serve still runs ${pc.version}: restart cdpm serve there to load it` : '';
    const head = `=== Remote PC ${pc.hostName}${pc.alias !== pc.name ? ` ("${pc.alias}")` : ''} · ${pc.os} · CDPM ${pc.version}${differ}${pending} · use slot "${pc.alias}:N" ===`;
    try {
      const r = relabel(await callRemote(pc, 'browser_status', { agent }), pc.alias);
      const text = r.content?.[0]?.type === 'text' ? r.content[0].text : '';
      // 원격 쪽 꼬리말(이름·업데이트 안내)은 뺀다
      return `${head}\n${text.replace(/\n\n\(your name: [^)]*\)[\s\S]*$/, '').replace(/^No slots running\..*$/m, 'No slots running.')}`;
    } catch (e) {
      return `${head}\n(not reachable: ${(e as Error)?.message ?? e})`;
    }
  }));
  return parts.join('\n\n');
}

/** 내 쪽 MCP 서버: 원격 슬롯을 받게 한다. registerTools 전에 부른다. */
export function wrapLocal(server: McpServer, defaultAgent: string) {
  const orig = server.registerTool.bind(server) as (name: string, config: any, cb: Handler) => unknown;
  (server as any).registerTool = (name: string, config: { inputSchema?: Shape; description?: string }, cb: Handler) => {
    const shape = config.inputSchema;
    if (!shape || !('slot' in shape || 'slots' in shape)) return orig(name, config, cb);
    const next: Shape = { ...shape };
    if (shape.slot) next.slot = widen(shape.slot);
    if (shape.slots) next.slots = widenList(shape.slots);
    return orig(name, { ...config, inputSchema: next }, async (args: Record<string, unknown>, extra: unknown) => {
      const route = routeOf(args);
      if (route.kind === 'error') return textResult(route.message, true);
      if (route.kind === 'local') {
        const r = await cb(args, extra);
        if (name !== 'browser_status' || args.slot !== undefined) return r;
        const more = await remoteStatus(String(args.agent ?? defaultAgent)).catch(() => '');
        if (!more) return r;
        const first = r.content?.[0];
        if (first?.type !== 'text') return r;
        return { ...r, content: [{ ...first, text: `${first.text}\n\n${more}` }, ...(r.content ?? []).slice(1)] };
      }
      const pc = await resolvePc(route.pc);
      if (!pc) {
        return textResult(`Remote PC "${route.pc}" not found. It must be on the user's Tailscale account, online, and running \`cdpm serve\`. ` +
          'browser_status lists the reachable remote PCs.', true);
      }
      const user = name === 'browser_wait' && typeof route.args.user === 'string' ? route.args.user.trim() : '';
      const endWait = user ? startRemoteUserWait(`${pc.alias}:${route.args.slot}`, String(route.args.agent ?? defaultAgent), route.args.tab as string | number | undefined, user) : undefined;
      try {
        return relabel(await callRemote(pc, name, { ...route.args, agent: route.args.agent ?? defaultAgent }), pc.alias);
      } catch (e) {
        return textResult(`Remote PC "${pc.alias}" did not answer: ${(e as Error)?.message ?? e}`, true);
      } finally {
        endWait?.();
      }
    });
  };
}

// ---------- 원격 PC 쪽 ----------

export interface ServePolicy {
  /** 공유하는 슬롯 (null = 모두) */
  slots: Set<number> | null;
  /** 원격에서 쓸 수 있게 따로 켠 도구 (기본으로 막는 도구 중) */
  allow: Set<string>;
}

/** 원격에서는 기본으로 막는 도구: 이 PC의 파일을 읽어 웹에 올리는 것, 페이지에서 아무 코드나 돌리는 것 */
export const SERVE_DENY: Record<string, string> = { browser_upload: 'upload' };
/** 예전에 막았다가 기본으로 연 기능: --allow 에 써도 오류 없이 넘어간다 (eval 은 0.1.46부터 원격에서도 기본 허용) */
export const SERVE_ALWAYS_ON = ['eval'];

/** 슬롯 목록을 공유 범위로 줄인 browser_status 글 */
function filterStatus(text: string, slots: Set<number>): string {
  const parts = text.split('\n\n');
  const kept = parts.filter((p) => {
    const m = /^\[Slot (\d{1,2})\]/.exec(p);
    return !m || slots.has(Number(m[1]));
  });
  return kept.join('\n\n');
}

/** 원격 PC 쪽 MCP 서버(접속 하나마다): 공유 범위 밖은 거절하고, 받은 명령을 log로 알린다. registerTools 전에 부른다. */
export function wrapServe(server: McpServer, policy: ServePolicy, peer: string, log: (line: string) => void) {
  const orig = server.registerTool.bind(server) as (name: string, config: any, cb: Handler) => unknown;
  // 시험 전용: 옛 버전 CDPM을 흉내 낸다 ("browser_fingerprint,browser_navigate.read" = 그 도구가 없고, 그 옵션이 없음)
  const old = (process.env.CDPM_TEST_SERVE_OLD ?? '').split(',').filter(Boolean);
  (server as any).registerTool = (name: string, config: any, cb: Handler) => {
    if (old.includes(name)) return undefined;
    const gone = old.filter((x) => x.startsWith(`${name}.`)).map((x) => x.slice(name.length + 1));
    if (gone.length && config.inputSchema) config = { ...config, inputSchema: Object.fromEntries(Object.entries(config.inputSchema).filter(([k]) => !gone.includes(k))) };
    return serveTool(name, config, cb);
  };
  const serveTool = (name: string, config: any, cb: Handler) => orig(name, config, async (args: Record<string, unknown>, extra: unknown) => {
    const short = SERVE_DENY[name];
    if (short && !policy.allow.has(short)) {
      log(`${peer}: refused ${name} (off for remote use)`);
      return textResult(`Refused by the remote PC: ${name} is off for remote use. The user can allow it there with \`cdpm serve --allow ${short}\`.`, true);
    }
    const asked = [args.slot, ...(Array.isArray(args.slots) ? args.slots : [])].filter((v): v is number => typeof v === 'number');
    if (policy.slots) {
      const shared = [...policy.slots].sort((a, b) => a - b).join(', ');
      const outside = asked.filter((n) => !policy.slots!.has(n));
      if (outside.length) {
        log(`${peer}: refused ${name} on slot ${outside.join(', ')} (not shared)`);
        return textResult(`Refused by the remote PC: slot ${outside.join(', ')} is not shared. Shared slots: ${shared}.`, true);
      }
      if (args.all || (name === 'browser_launch' && !asked.length)) {
        return textResult(`On a remote PC, name the slots (shared slots: ${shared}).`, true);
      }
    }
    if (name !== 'browser_status' && name !== 'slot_inbox') log(`${peer}: ${name}${asked.length ? ` slot ${asked.join(', ')}` : ''}${args.agent ? ` (${String(args.agent)})` : ''}`);
    const r = await cb(args, extra);
    if (name === 'browser_status' && policy.slots && args.slot === undefined && r.content?.[0]?.type === 'text') {
      const first = r.content[0];
      return { ...r, content: [{ ...first, text: filterStatus(first.text, policy.slots) }] };
    }
    return r;
  });
}
