// Codex 설정: config.toml을 고칠 때 다른 내용은 그대로 두고 필요한 줄만 넣고 빼는지, 역할 파일이 TOML로 읽히는 모양인지
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { allowCodexTools, codexHasCdpm, codexListChangedOn, codexRoleFile, enableCodexListChanged, setupCodexRole } from '../../src/codex-setup.js';
import { serverInstructions } from '../../src/tools/register.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cdpm-codex-'));
const BASE = 'model = "x"\n\n[mcp_servers.cdpm]\ncommand = "node"\nargs = ["cli.js"]\n\n[mcp_servers.cdpm.env]\nA = "1"\n';

describe('Codex 설정', () => {
  it('mcp_tool_list_changed: [features]가 없으면 만들고, 있으면 그 안에 넣고, false면 true로', () => {
    const d = tmp(), f = path.join(d, 'config.toml');
    fs.writeFileSync(f, BASE);
    enableCodexListChanged(f);
    let t = fs.readFileSync(f, 'utf8');
    assert.ok(t.startsWith(BASE));
    assert.ok(codexListChangedOn(t));
    fs.writeFileSync(f, `${BASE}\n[features]\nother = true\n\n[tui]\nx = 1\n`);
    enableCodexListChanged(f);
    t = fs.readFileSync(f, 'utf8');
    assert.match(t, /\[features\]\nmcp_tool_list_changed = true\nother = true\n\n\[tui\]\nx = 1\n$/);
    fs.writeFileSync(f, '[features]\nmcp_tool_list_changed = false\n');
    assert.equal(codexListChangedOn(fs.readFileSync(f, 'utf8')), false);
    enableCodexListChanged(f);
    assert.equal(fs.readFileSync(f, 'utf8'), '[features]\nmcp_tool_list_changed = true\n');
    assert.match(enableCodexListChanged(f), /already/);
  });

  it('다른 표에 같은 키가 있어도 [features] 것만 본다', () => {
    assert.equal(codexListChangedOn('[other]\nmcp_tool_list_changed = true\n'), false);
  });

  it('CDPM 등록 찾기와 묻지 않고 쓰기 켜고 끄기 (그 서버 표 안에만)', () => {
    assert.equal(codexHasCdpm(BASE), true);
    assert.equal(codexHasCdpm('[mcp_servers.other]\ncommand = "x"\n'), false);
    const d = tmp(), f = path.join(d, 'config.toml');
    fs.writeFileSync(f, `${BASE}\n[mcp_servers.other]\ncommand = "y"\n`);
    allowCodexTools(f, true);
    const t = fs.readFileSync(f, 'utf8');
    assert.match(t, /\[mcp_servers\.cdpm\]\ndefault_tools_approval_mode = "approve"\ncommand = "node"/);
    assert.equal((t.match(/default_tools_approval_mode/g) ?? []).length, 1);
    allowCodexTools(f, false);
    assert.equal(fs.readFileSync(f, 'utf8'), `${BASE}\n[mcp_servers.other]\ncommand = "y"\n`);
  });

  it('역할 파일: 표시 줄로 시작하고, 사용자가 만든 같은 이름 파일은 건드리지 않는다', () => {
    const d = tmp(), f = path.join(d, 'agents', 'cdpm-browser.toml');
    const body = codexRoleFile();
    assert.match(body, /^# cdpm:agent/);
    assert.match(body, /\nname = "cdpm-browser"\n/);
    assert.match(body, /developer_instructions = '''\nYou own one CDPM browser slot\./);
    assert.ok(body.trimEnd().endsWith("'''"));
    setupCodexRole(f);
    assert.equal(fs.readFileSync(f, 'utf8'), body);
    fs.writeFileSync(f, 'name = "mine"\n');
    assert.match(setupCodexRole(f), /not made by CDPM/);
    assert.equal(fs.readFileSync(f, 'utf8'), 'name = "mine"\n');
  });

  it('안내문: Codex는 spawn_agent, Claude Code는 Agent 도구, 그 밖은 일반', () => {
    const codex = serverInstructions('codex-mcp-client');
    assert.match(codex, /spawn_agent/);
    assert.match(codex, /agent_type "cdpm-browser"/);
    assert.doesNotMatch(codex, /SendMessage|run_in_background/);
    assert.match(serverInstructions('claude-code'), /subagent_type "cdpm-browser"/);
    assert.doesNotMatch(serverInstructions('cursor'), /spawn_agent|subagent_type/);
  });
});
