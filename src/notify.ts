// 사용자에게 운영체제 알림 (맥 알림 센터, 윈도우 작업표시줄 알림). 기다리지 않고, 실패해도 넘어간다.
import { execFile } from 'node:child_process';

export function osNotify(title: string, body: string, opts: { warn?: boolean } = {}) {
  try {
    if (process.platform === 'darwin') {
      const q = (v: string) => '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
      execFile('osascript', ['-e', `display notification ${q(body)} with title ${q(title)} sound name ${opts.warn ? '"Basso"' : '"Glass"'}`], () => undefined);
    } else if (process.platform === 'win32') {
      // 작은따옴표 문자열: PowerShell이 $(...) 같은 것을 풀지 않는다 (알림 글은 에이전트가 쓴 것이라 그대로 넣지 않는다)
      const q = (v: string) => "'" + v.replace(/'/g, "''") + "'";
      const icon = opts.warn ? 'Warning' : 'Information';
      const ps = `Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::${icon}; $n.Visible = $true; $n.ShowBalloonTip(20000, ${q(title)}, ${q(body)}, [System.Windows.Forms.ToolTipIcon]::${icon === 'Warning' ? 'Warning' : 'Info'}); Start-Sleep 21; $n.Dispose()`;
      const child = execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true }, () => undefined);
      child.unref();
    }
  } catch { /* 알림 실패는 넘어간다 (도구 결과에는 남는다) */ }
}
