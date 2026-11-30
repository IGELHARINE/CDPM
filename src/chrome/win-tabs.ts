// Windows 전용: 슬롯 Chrome 창의 탭 줄 순서를 UI 자동화로 읽는다. CDP로는 탭 줄 순서를 알 수 없다.
// Chrome 탭 줄의 탭은 ControlType.TabItem · ClassName 'Tab'으로 나온다 (실측). 웹 페이지 내용(Document) 안으로는 들어가지 않는다.
// 처음 한 번만 창을 따라 내려가 탭 줄을 찾고, 그 뒤에는 찾아 둔 탭 줄의 자식만 읽는다 (빠름).
// PowerShell을 매번 띄우면 무거워서, 도우미 하나를 띄워 두고 한 줄씩 묻는다.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StripTab } from './mac-bubbles.js';

const SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [Windows.Automation.AutomationElement]
# PowerShell 변수 이름은 대소문자를 가리지 않는다: 아래 창 반복 변수($win)와 겹치지 않게 이름을 다르게 둔다
$WALK = [Windows.Automation.TreeWalker]::RawViewWalker
$TAB = [Windows.Automation.ControlType]::TabItem
$DOC = [Windows.Automation.ControlType]::Document
$strips = @{}
function FindStrip($el, $d) {
  if ($d -gt 25) { return $null }
  $c = $WALK.GetFirstChild($el)
  while ($c) {
    if ($c.Current.ClassName -eq 'Tab' -and $c.Current.ControlType -eq $TAB) { return $WALK.GetParent($c) }
    if ($c.Current.ControlType -ne $DOC) { $r = FindStrip $c ($d + 1); if ($r) { return $r } }
    $c = $WALK.GetNextSibling($c)
  }
  return $null
}
function Names($strip) {
  $n = New-Object System.Collections.ArrayList
  $c = $WALK.GetFirstChild($strip)
  while ($c) { if ($c.Current.ClassName -eq 'Tab') { $sel = $false; try { $sel = [bool]$c.GetCurrentPropertyValue([Windows.Automation.SelectionItemPattern]::IsSelectedProperty) } catch {}; [void]$n.Add('{"t":' + (J $c.Current.Name) + ',"s":' + $(if ($sel) { 'true' } else { 'false' }) + '}') }; $c = $WALK.GetNextSibling($c) }
  return ,$n
}
function J($s) { '"' + ($s -replace '\\', '\\' -replace '"', '\"' -replace "[\r\n\t]", ' ') + '"' }
# 부모(CDPM) 번호. 부모가 강제로 끝나도 Windows에서는 입력이 끊겼다는 신호가 안 올 수 있어(실측: 도우미가 남음),
# 2초마다 부모가 살아 있는지 직접 보고 없으면 끝낸다.
$parentId = [int]$args[0]
$reader = [Console]::In
while ($true) {
  $task = $reader.ReadLineAsync()
  while (-not $task.Wait(2000)) { if (-not (Get-Process -Id $parentId -ErrorAction SilentlyContinue)) { exit } }
  $line = $task.Result
  if ($line -eq $null) { exit }
  $wins = New-Object System.Collections.ArrayList
  try {
    $cond = New-Object Windows.Automation.PropertyCondition($A::ProcessIdProperty, [int]$line)
    foreach ($win in $A::RootElement.FindAll('Children', $cond)) {
      $h = $win.Current.NativeWindowHandle
      $names = $null
      if ($strips.ContainsKey($h)) { try { $names = Names $strips[$h] } catch { $names = $null } }
      if (-not $names -or $names.Count -eq 0) {
        $s = FindStrip $win 0
        if ($s) { $strips[$h] = $s; $names = Names $s }
      }
      if ($names -and $names.Count) { [void]$wins.Add('[' + ($names -join ',') + ']') }
    }
  } catch {}
  [Console]::Out.WriteLine('[' + ($wins -join ',') + ']')
  [Console]::Out.Flush()
}
`;

let helper: ChildProcessWithoutNullStreams | undefined;
let pending: ((v: StripTab[][] | undefined) => void)[] = [];
let outBuf = '';
let busy: Promise<unknown> = Promise.resolve();

function start(): ChildProcessWithoutNullStreams | undefined {
  if (helper && helper.exitCode === null && !helper.killed) return helper;
  try {
    const file = path.join(os.tmpdir(), `cdpm-win-tabs-${process.pid}.ps1`);
    fs.writeFileSync(file, SCRIPT);
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, String(process.pid)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      outBuf += d;
      let i;
      while ((i = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, i).trim(); outBuf = outBuf.slice(i + 1);
        let v: StripTab[][] | undefined; try { v = JSON.parse(line); } catch { v = undefined; }
        pending.shift()?.(v);
      }
    });
    p.on('exit', () => { for (const r of pending) r(undefined); pending = []; if (helper === p) helper = undefined; fs.rmSync(file, { force: true }); });
    p.on('error', () => undefined);
    p.stderr.resume();
    helper = p;
    return p;
  } catch {
    return undefined;
  }
}

/** 그 Chrome(본체 프로세스 번호)의 창마다 탭 줄의 탭 제목 목록. Windows가 아니거나 못 읽으면 빈 목록. */
export function winTabStrip(pid: number): Promise<StripTab[][]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const next = busy.then(() => new Promise<StripTab[][]>((resolve) => {
    const p = start();
    if (!p) return resolve([]);
    // 시간 안에 답이 없으면 도우미를 새로 띄운다 (늦게 온 답이 다음 질문의 답으로 밀려 들어가지 않게)
    const timer = setTimeout(() => { const i = pending.indexOf(done); if (i >= 0) pending.splice(i, 1); stopWinTabs(); resolve([]); }, 5000);
    const done = (v: StripTab[][] | undefined) => { clearTimeout(timer); resolve(Array.isArray(v) ? v : []); };
    pending.push(done);
    p.stdin.write(`${pid}\n`);
  }));
  busy = next.catch(() => undefined);
  return next;
}

export function stopWinTabs() {
  helper?.kill();
  helper = undefined;
}
