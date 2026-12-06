// Codex CLI용 설정. Claude Code의 자동 설정(auto-setup.ts)에 해당한다.
// - cdpm-browser 역할(~/.codex/agents/cdpm-browser.toml): Codex 서브에이전트(spawn_agent의 agent_type)가 CDPM 규칙을 알고 시작하게. 자동으로 넣는다(추가만 함).
// - Codex에 CDPM 등록(codex mcp add), 묻지 않고 쓰기(--allow-tools): 사용자 설정을 바꾸므로 `cdpm setup codex`를 사용자가 했을 때만.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentRules } from './agent-setup.js';
import { stableNodePath } from './paths.js';

const MARK = '# cdpm:agent (managed by cdpm setup)';

export const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
export const codexConfigPath = () => path.join(codexDir(), 'config.toml');
export const codexRolePath = () => path.join(codexDir(), 'agents', 'cdpm-browser.toml');

/** Codex에 맞춘 서브에이전트 규칙 (Claude 전용 도구 이름을 Codex 것으로) */
export function codexAgentRules(): string {
  return agentRules()
    .replace(/return to the main agent/g, 'end your turn and report to the main agent')
    .replace('the main agent tells the user and sends you a message to go on', 'the main agent tells the user and sends you a message (send_input) to go on');
}

export function codexRoleFile(): string {
  const rules = codexAgentRules();
  // TOML 여러 줄 문자열(''' ''')에는 '''가 들어갈 수 없다
  if (rules.includes("'''")) throw new Error("agent rules contain ''' (cannot embed in TOML)");
  return `${MARK}
name = "cdpm-browser"
description = "Owns one CDPM browser slot and navigates, reads, clicks and types in it. When several CDPM slots get different jobs, spawn one per slot (agent_type \\"cdpm-browser\\"), all at once."
developer_instructions = '''
${rules}'''
`;
}

/** 역할 파일 설치(또는 최신으로). 사용자가 만든 같은 이름 파일은 건드리지 않는다. */
export function setupCodexRole(file = codexRolePath()): string {
  const next = codexRoleFile();
  if (fs.existsSync(file)) {
    const cur = fs.readFileSync(file, 'utf8');
    if (!cur.startsWith(MARK)) return `${file} already exists and was not made by CDPM; left it alone.`;
    if (cur === next) return 'Codex role cdpm-browser is up to date.';
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return `Installed the Codex role cdpm-browser (${file}).`;
}

function readConfig(file = codexConfigPath()): string {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/** config.toml에 CDPM이 MCP 서버로 등록돼 있는지 ([mcp_servers.이름]의 command/args에 cdpm) */
export function codexHasCdpm(text = readConfig()): boolean {
  const re = /^\[mcp_servers\.([^\]]+)\]([\s\S]*?)(?=^\[|$(?![\s\S]))/gm;
  for (let m; (m = re.exec(text));) if (/cdpm/i.test(m[1]) || /cdpm|cdp[_-]?mcp/i.test(m[2])) return true;
  return false;
}

/** Codex에 CDPM을 MCP 서버로 등록 (codex mcp add). 이미 있으면 그대로 */
export function registerCodexMcp(): string {
  if (codexHasCdpm()) return 'CDPM is already registered in Codex.';
  const cli = fileURLToPath(new URL('./cli.js', import.meta.url));
  const node = stableNodePath();
  const r = spawnSync('codex', ['mcp', 'add', 'cdpm', '--', node, cli], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) return `Could not register CDPM in Codex (${(r.stderr || r.error?.message || '').trim() || 'codex not found'}). Run: codex mcp add cdpm -- "${node}" "${cli}"`;
  return 'Registered CDPM in Codex (codex mcp add cdpm).';
}

/** CDPM 도구를 쓸 때마다 Codex가 허락을 묻지 않게 ([mcp_servers.<cdpm>] default_tools_approval_mode = "approve"). 사용자가 골랐을 때만 */
export function allowCodexTools(file = codexConfigPath(), on = true): string {
  const text = readConfig(file);
  const re = /^\[mcp_servers\.([^\]]+)\][^\n]*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm;
  let m: RegExpExecArray | null;
  let hit: RegExpExecArray | null = null;
  while ((m = re.exec(text))) if (/cdpm/i.test(m[1]) || /cdpm|cdp[_-]?mcp/i.test(m[2])) { hit = m; break; }
  if (!hit) return 'CDPM is not registered in Codex yet (run cdpm setup codex first).';
  const bodyStart = hit.index + hit[0].length - hit[2].length;
  const has = /^\s*default_tools_approval_mode\s*=.*$/m;
  let body = hit[2];
  if (on) body = has.test(body) ? body.replace(has, 'default_tools_approval_mode = "approve"') : `default_tools_approval_mode = "approve"\n${body}`;
  else body = body.replace(/^\s*default_tools_approval_mode\s*=.*\n?/m, '');
  if (body === hit[2]) return on ? 'Codex already uses CDPM tools without asking.' : 'Codex already asks before CDPM tools.';
  fs.copyFileSync(file, `${file}.cdpm-backup`);
  fs.writeFileSync(file, text.slice(0, bodyStart) + body + text.slice(bodyStart + hit[2].length));
  return on ? `Codex now uses CDPM tools without asking each time (${file}, backup kept). Undo: cdpm setup codex --ask-tools` : `Codex asks again before CDPM tools (${file}).`;
}

/** `cdpm setup codex`: 등록 + 역할 (+ --allow-tools면 묻지 않고 쓰기) */
export function setupCodex(opts: { allowTools?: boolean; askTools?: boolean } = {}): string[] {
  const out = [registerCodexMcp(), setupCodexRole()];
  if (opts.allowTools) out.push(allowCodexTools());
  if (opts.askTools) out.push(allowCodexTools(codexConfigPath(), false));
  return out;
}

/** Codex가 연결했을 때 자동으로: 역할 파일만 (사용자 설정 파일은 건드리지 않는다). 한 프로세스에 한 번 */
let done = false;
export function autoSetupCodexOnce() {
  if (done || process.env.CDPM_NO_AUTO_SETUP === '1') return;
  done = true;
  try { setupCodexRole(); } catch { /* 못 쓰면 다음에 */ }
}

/** 이 클라이언트가 Codex인지 (Codex CLI는 MCP 서버에 "codex-mcp-client" 같은 이름으로 접속한다) */
export function isCodexClient(name: string): boolean {
  return /codex/i.test(name);
}
