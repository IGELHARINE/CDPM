// Windows 전용: Chrome 창에 슬롯별 AppUserModelID·아이콘을 지정해 작업표시줄 버튼을 분리한다.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { cdpmHome } from '../paths.js';

/**
 * koffi를 CDPM 저장소에 복사해 둔 것에서 불러온다 (koffi 버전별 폴더).
 * Windows는 불러온 .node 파일을 잠가서, npm 폴더의 koffi를 그대로 쓰면 CDPM이 켜져 있는 동안
 * npm install -g(업데이트)가 EBUSY로 실패한다 (실제로 생김). 복사본을 쓰면 npm 폴더는 잠기지 않는다.
 * koffi는 자기 위치 기준 ../../../@koromix/koffi-<플랫폼>에서 .node를 찾으므로 두 폴더를 같은 모양으로 복사한다.
 * 못 하면 npm 폴더의 koffi를 그대로 쓴다.
 */
function requireKoffi(): any {
  const req = createRequire(import.meta.url);
  try {
    // koffi는 package.json을 내보내지 않는다(exports): 본 파일(index.cjs)의 폴더가 koffi 폴더
    const kdir = path.dirname(req.resolve('koffi'));
    if (!fs.existsSync(path.join(kdir, 'package.json'))) return req('koffi');
    const ver = (JSON.parse(fs.readFileSync(path.join(kdir, 'package.json'), 'utf8')) as { version: string }).version;
    const plat = `koffi-${process.platform}-${process.arch}`;
    const ndir = path.join(path.dirname(kdir), '@koromix', plat);
    if (!fs.existsSync(ndir)) return req('koffi');
    const dest = path.join(cdpmHome(), 'native', `koffi-${ver}-${process.platform}-${process.arch}`);
    const ready = path.join(dest, 'ready');
    if (!fs.existsSync(ready)) {
      // 여러 CDPM이 동시에 켜져도 깨진 복사본을 쓰지 않게: 임시 폴더에 다 복사한 뒤 이름을 바꾼다
      const tmp = `${dest}.${process.pid}.tmp`;
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.cpSync(kdir, path.join(tmp, 'node_modules', 'koffi'), { recursive: true });
      fs.cpSync(ndir, path.join(tmp, 'node_modules', '@koromix', plat), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'ready'), ver);
      try { fs.renameSync(tmp, dest); } catch { fs.rmSync(tmp, { recursive: true, force: true }); }
      if (!fs.existsSync(ready)) return req('koffi');
    }
    return createRequire(path.join(dest, 'node_modules', 'index.js'))('koffi');
  } catch {
    return req('koffi');
  }
}

export interface WindowAppProps {
  appId: string;
  relaunchCommand: string;
  displayName: string;
  iconPath: string;
}

/** Chrome 본 창에 딸린 작은 창 (권한 요청·번역 등 말풍선). */
export interface OwnedWindow {
  hwnd: unknown;
  key: string;
  title: string;
  visible: boolean;
  /** 딸린 본 창이 최소화됨 (그동안 말풍선은 숨겨져 있다) */
  ownerMinimized: boolean;
}

export interface Win32 {
  chromeWindowsOf(pid: number): unknown[];
  ownedWindowsOf(pid: number): OwnedWindow[];
  windowKey(hwnd: unknown): string;
  getAppId(hwnd: unknown): string | undefined;
  setAppProps(hwnd: unknown, props: WindowAppProps): boolean;
  setWindowIcon(hwnd: unknown, iconPath: string): void;
  /** 창을 화면 맨 앞(키보드 포커스)으로. 다른 프로그램이 앞에 있어도 되도록 Alt 키 눌림을 한 번 흘린다 (윈도우의 포그라운드 잠금 규칙) */
  raise(hwnd: unknown): boolean;
  /** 지금 화면 맨 앞(포그라운드) 창을 가진 프로세스 번호 */
  foregroundPid(): number;
  /**
   * 휴먼 입력 휠: pid의 크롬 창이 맨 앞이면 그 창에 실제 마우스 휠 메시지(WM_MOUSEWHEEL)를 넣는다 (진짜 마우스 커서는 움직이지 않는다).
   * 크롬이 실제 휠로 받아 부드러운 스크롤까지 사람 휠과 같아진다 (CDP 휠은 정밀 휠로 다뤄져 한 번에 이동: 실측).
   * view: 페이지 보이는 칸의 CSS 크기와 배율, (x, y): 그 안의 CSS 좌표, notches: 칸 수(+면 아래로). 못 넣으면 false
   */
  postWheel(pid: number, view: { w: number; h: number; dpr: number }, x: number, y: number, notches: number): boolean;
}

let instance: Win32 | null | undefined;

/** Windows가 아니거나 koffi를 못 불러오면 null. */
export function win32(): Win32 | null {
  if (instance !== undefined) return instance;
  if (process.platform !== 'win32') return (instance = null);
  try {
    instance = load();
  } catch {
    instance = null;
  }
  return instance;
}

function load(): Win32 {
  const koffi = requireKoffi();

  const user32 = koffi.load('user32.dll');
  const shell32 = koffi.load('shell32.dll');
  const ole32 = koffi.load('ole32.dll');

  const GUID = koffi.struct('CDPM_GUID', { d1: 'uint32', d2: 'uint16', d3: 'uint16', d4: koffi.array('uint8', 8) });
  const PROPERTYKEY = koffi.struct('CDPM_PROPERTYKEY', { fmtid: GUID, pid: 'uint32' });
  const PROPVARIANT_STR = koffi.struct('CDPM_PROPVARIANT_STR', {
    vt: 'uint16', r1: 'uint16', r2: 'uint16', r3: 'uint16', p: 'str16', pad: 'uint64',
  });

  const EnumProc = koffi.proto('bool __stdcall CDPM_EnumProc(void *hwnd, intptr lp)');
  const EnumWindows = user32.func('bool __stdcall EnumWindows(CDPM_EnumProc *cb, intptr lp)');
  const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(void *hwnd)');
  const GetWindow = user32.func('void * __stdcall GetWindow(void *hwnd, uint32 cmd)');
  const GetClassNameW = user32.func('int __stdcall GetClassNameW(void *hwnd, _Out_ uint8_t *buf, int max)');
  const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void *hwnd, _Out_ uint8_t *buf, int max)');
  const IsIconic = user32.func('bool __stdcall IsIconic(void *hwnd)');
  const LoadImageW = user32.func('void * __stdcall LoadImageW(void *inst, str16 name, uint32 type, int cx, int cy, uint32 flags)');
  const SendMessageTimeoutW = user32.func('intptr __stdcall SendMessageTimeoutW(void *hwnd, uint32 msg, uintptr w, void *l, uint32 flags, uint32 timeout, void *result)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hwnd)');
  const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
  const AttachThreadInput = user32.func('bool __stdcall AttachThreadInput(uint32 a, uint32 b, bool attach)');
  const BringWindowToTop = user32.func('bool __stdcall BringWindowToTop(void *hwnd)');
  const PostMessageW = user32.func('bool __stdcall PostMessageW(void *hwnd, uint32 msg, uintptr w, intptr l)');
  const WRECT = koffi.struct('CDPM_WRECT', { left: 'int', top: 'int', right: 'int', bottom: 'int' });
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void *hwnd, _Out_ CDPM_WRECT *r)');
  // 창 위치는 실제 화면 px로 받아야 휠 자리가 맞는다 (배율 125%·150% 화면). 이 스레드에서 잠깐만 켠다
  let SetThreadDpiAwarenessContext: ((ctx: number | bigint) => number | bigint) | undefined;
  try { SetThreadDpiAwarenessContext = user32.func('intptr __stdcall SetThreadDpiAwarenessContext(intptr ctx)'); } catch { /* 오래된 윈도우 */ }
  const kernel32 = koffi.load('kernel32.dll');
  const GetCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');
  const CoInitializeEx = ole32.func('long __stdcall CoInitializeEx(void *r, uint32 c)');
  const PropVariantClear = ole32.func('long __stdcall PropVariantClear(void *pv)');
  const SHGetPropertyStoreForWindow = shell32.func('long __stdcall SHGetPropertyStoreForWindow(void *hwnd, CDPM_GUID *riid, _Out_ void **ppv)');

  const GetValueProto = koffi.proto('long __stdcall CDPM_GetValue(void *self, CDPM_PROPERTYKEY *key, void *pv)');
  const SetValueProto = koffi.proto('long __stdcall CDPM_SetValue(void *self, CDPM_PROPERTYKEY *key, CDPM_PROPVARIANT_STR *pv)');
  const CommitProto = koffi.proto('long __stdcall CDPM_Commit(void *self)');
  const ReleaseProto = koffi.proto('uint32 __stdcall CDPM_Release(void *self)');

  CoInitializeEx(null, 2); // COINIT_APARTMENTTHREADED

  const IID_IPropertyStore = { d1: 0x886d8eeb, d2: 0x8cf2, d3: 0x4446, d4: [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99] };
  const FMTID_AUM = { d1: 0x9f4c2855, d2: 0x9f79, d3: 0x4b39, d4: [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3] };
  const PID = { relaunchCommand: 2, relaunchIcon: 3, relaunchName: 4, appId: 5 };
  const pkey = (pid: number) => ({ fmtid: FMTID_AUM, pid });
  const VT_LPWSTR = 31;

  const iconCache = new Map<string, { big: unknown; small: unknown }>();

  function withStore<T>(hwnd: unknown, fn: (store: unknown, call: (idx: number, proto: unknown, ...args: unknown[]) => any) => T): T | undefined {
    const out = [null];
    if (SHGetPropertyStoreForWindow(hwnd, IID_IPropertyStore, out) < 0 || !out[0]) return undefined;
    const store = out[0];
    const vtbl = koffi.decode(store, 'void *');
    const call = (idx: number, proto: unknown, ...args: unknown[]) =>
      koffi.call(koffi.decode(vtbl, idx * 8, 'void *'), proto, store, ...args);
    try {
      return fn(store, call);
    } finally {
      call(2, ReleaseProto);
    }
  }

  return {
    foregroundPid() {
      const h = GetForegroundWindow();
      if (!h) return 0;
      const p = [0];
      GetWindowThreadProcessId(h, p);
      return p[0];
    },

    postWheel(pid, view, x, y, notches) {
      const h = GetForegroundWindow();
      if (!h || !notches) return false;
      const p = [0];
      GetWindowThreadProcessId(h, p);
      if (p[0] !== pid) return false;
      const r = { left: 0, top: 0, right: 0, bottom: 0 };
      const prev = SetThreadDpiAwarenessContext?.(-4); // 모니터별 배율 인식(v2)
      try {
        if (!GetWindowRect(h, r)) return false;
      } finally {
        if (prev) SetThreadDpiAwarenessContext?.(prev);
      }
      // 보이는 칸: 창 아래쪽에 붙어 있고 좌우·아래 테두리 폭이 같다 (위에는 탭 줄·주소창)
      // 좌우에 남는 폭이 창 테두리보다 크면(옆 패널·세로 탭·붙여 둔 개발자 도구) 보이는 칸 위치를 알 수 없으니 CDP 휠로
      const spare = (r.right - r.left) - view.w * view.dpr;
      if (spare < -2 || spare > 24 * view.dpr) return false;
      const border = Math.max(0, spare / 2);
      const sx = Math.round(r.left + border + x * view.dpr), sy = Math.round(r.bottom - border - view.h * view.dpr + y * view.dpr);
      if (sx < r.left || sx > r.right || sy < r.top || sy > r.bottom) return false;
      const delta = (-120 * notches) & 0xffff; // 아래로 굴리면 음수 (한 칸 120)
      return PostMessageW(h, 0x020a /* WM_MOUSEWHEEL */, (delta << 16) >>> 0, ((sy & 0xffff) << 16) | (sx & 0xffff));
    },

    raise(hwnd) {
      if (SetForegroundWindow(hwnd)) return true;
      // 포그라운드 잠금 규칙 우회: 지금 맨 앞 창의 입력 스레드에 잠깐 붙어서 올린다 (다른 앱에 키를 보내지 않는다)
      const fg = GetForegroundWindow();
      const fgThread = fg ? GetWindowThreadProcessId(fg, [0]) : 0;
      const me = GetCurrentThreadId();
      const attached = fgThread && fgThread !== me ? AttachThreadInput(me, fgThread, true) : false;
      try {
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
      } finally {
        if (attached) AttachThreadInput(me, fgThread, false);
      }
      return koffi.address(GetForegroundWindow()) === koffi.address(hwnd);
    },

    chromeWindowsOf(pid) {
      const found: unknown[] = [];
      const cb = koffi.register((hwnd: unknown) => {
        const p = [0];
        GetWindowThreadProcessId(hwnd, p);
        if (p[0] === pid && IsWindowVisible(hwnd) && !GetWindow(hwnd, 4 /* GW_OWNER */)) {
          const buf = Buffer.alloc(512);
          const n = GetClassNameW(hwnd, buf, 256);
          if (buf.toString('utf16le', 0, n * 2) === 'Chrome_WidgetWin_1') found.push(hwnd);
        }
        return true;
      }, koffi.pointer(EnumProc));
      try {
        EnumWindows(cb, 0);
      } finally {
        koffi.unregister(cb);
      }
      return found;
    },

    ownedWindowsOf(pid) {
      const found: OwnedWindow[] = [];
      const cb = koffi.register((hwnd: unknown) => {
        const p = [0];
        GetWindowThreadProcessId(hwnd, p);
        const owner = p[0] === pid ? GetWindow(hwnd, 4 /* GW_OWNER */) : null;
        if (owner) {
          const cls = Buffer.alloc(512);
          const n = GetClassNameW(hwnd, cls, 256);
          if (cls.toString('utf16le', 0, n * 2) === 'Chrome_WidgetWin_1') {
            const buf = Buffer.alloc(1024);
            const m = GetWindowTextW(hwnd, buf, 512);
            const title = buf.toString('utf16le', 0, m * 2);
            if (title) found.push({ hwnd, key: String(koffi.address(hwnd)), title, visible: IsWindowVisible(hwnd), ownerMinimized: IsIconic(owner) });
          }
        }
        return true;
      }, koffi.pointer(EnumProc));
      try {
        EnumWindows(cb, 0);
      } finally {
        koffi.unregister(cb);
      }
      return found;
    },

    windowKey(hwnd) {
      return String(koffi.address(hwnd));
    },

    getAppId(hwnd) {
      return withStore(hwnd, (_store, call) => {
        const pv = Buffer.alloc(24);
        if (call(5, GetValueProto, pkey(PID.appId), pv) < 0) return undefined;
        try {
          if (pv.readUInt16LE(0) !== VT_LPWSTR) return undefined;
          return koffi.decode(pv, 8, 'str16') as string;
        } finally {
          PropVariantClear(pv);
        }
      });
    },

    setAppProps(hwnd, props) {
      const ok = withStore(hwnd, (_store, call) => {
        const set = (pid: number, value: string) =>
          call(6, SetValueProto, pkey(pid), { vt: VT_LPWSTR, r1: 0, r2: 0, r3: 0, p: value, pad: 0 });
        // 실행 관련 속성을 먼저, ID는 마지막에.
        set(PID.relaunchCommand, props.relaunchCommand);
        set(PID.relaunchIcon, `${props.iconPath},0`);
        set(PID.relaunchName, props.displayName);
        set(PID.appId, props.appId);
        return call(7, CommitProto) >= 0;
      });
      return ok === true;
    },

    setWindowIcon(hwnd, iconPath) {
      let icons = iconCache.get(iconPath);
      if (!icons) {
        const IMAGE_ICON = 1, LR_LOADFROMFILE = 0x10;
        const big = LoadImageW(null, iconPath, IMAGE_ICON, GetSystemMetrics(11 /* SM_CXICON */), GetSystemMetrics(12), LR_LOADFROMFILE);
        const small = LoadImageW(null, iconPath, IMAGE_ICON, GetSystemMetrics(49 /* SM_CXSMICON */), GetSystemMetrics(50), LR_LOADFROMFILE);
        icons = { big, small };
        iconCache.set(iconPath, icons);
      }
      // 창이 응답하지 않아도 멈추지 않도록 시간 제한을 둔다.
      const WM_SETICON = 0x80, SMTO_ABORTIFHUNG = 2;
      if (icons.big) SendMessageTimeoutW(hwnd, WM_SETICON, 1, icons.big, SMTO_ABORTIFHUNG, 500, null);
      if (icons.small) SendMessageTimeoutW(hwnd, WM_SETICON, 0, icons.small, SMTO_ABORTIFHUNG, 500, null);
    },
  };
}
