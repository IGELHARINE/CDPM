#!/usr/bin/env node
// cdpm            → MCP 서버 (stdio)
// cdpm launch 3   → 3번 켜기 (번호 없으면 비어 있는 가장 작은 슬롯)
// cdpm close 3 | --all, cdpm purge 3, cdpm status, cdpm statusline, cdpm statusline-setup
import fs from 'node:fs';
import { CdpmError } from './errors.js';
import { paths, readConfig, writeConfig } from './paths.js';
import { assertSlot, MAX_SLOT, PORT_BASE, portOf } from './slots.js';
import { pidAlive, sleep } from './util.js';
import { VERSION } from './version.js';

// 상태줄은 10초마다 실행되므로 무거운 모듈(MCP SDK, CDP)은 필요할 때만 불러온다.
const lazy = {
  service: () => import('./service.js'),
  sessions: () => import('./cdp/sessions.js'),
  targets: () => import('./cdp/targets.js'),
  format: () => import('./tools/format.js'),
  registry: () => import('./registry/store.js'),
};

const CLI_AGENT = 'user (CLI)';

const ALLOW_TOOLS_HINT = [
  '',
  '참고: Claude Code가 CDPM으로 입력·클릭할 때마다 허용할지 물어요 (설치가 권한을 스스로 넣지 않아요).',
  '매번 묻지 않게 하려면: cdpm allow-tools   (끄기: cdpm allow-tools --off)',
  'Note: Claude Code asks before each CDPM input/click. To stop asking: cdpm allow-tools (undo: cdpm allow-tools --off)',
].join('\n');

const HELP = `cdpm ${VERSION} - CDP Manager

사용법:
  cdpm                     MCP 서버 실행 (stdio)
  cdpm install             Claude Code에 등록하고 자동 설정까지 (npm install -g cdpm-mcp 뒤 한 번)
  cdpm launch [슬롯...]     슬롯 Chrome 켜기 (예: cdpm launch 1 2 3, 번호 없으면 비어 있는 가장 작은 슬롯)
  cdpm launch --headless <슬롯...>   창 없이 실행
  cdpm launch 3 --incognito        시크릿으로 켜기: 빈 임시 프로필 (로그인·쿠키 없음, 끄면 모두 삭제. 평소 프로필은 그대로)
  cdpm launch 2 --browser brave     다른 크로미움 계열 브라우저로 켜기 (brave · edge · chromium, 기본 Chrome)
  cdpm launch 4 --human            휴먼 입력: 마우스는 휘어진 길로, 스크롤은 휠로, 타자·클릭 박자는 무작위 (창 있는 슬롯만, 동작마다 조금 느려짐. 끄기: --human off)
  cdpm close <슬롯...>      슬롯 Chrome 정상 종료
  cdpm close --all         떠 있는 모든 슬롯 종료
  cdpm pause <슬롯...>      슬롯 멈추기: 에이전트의 조작을 바로 모두 막음 (--all: 떠 있는 모든 슬롯)
  cdpm resume <슬롯...>     다시 시작: 기다리던 에이전트를 바로 깨움 (--all: 멈춘 모든 슬롯)
  cdpm purge <슬롯>         꺼진 슬롯의 프로필(로그인 정보) 삭제
  cdpm downloads <슬롯> <폴더>   그 슬롯의 다운로드 폴더 바꾸기 (다음에 켤 때부터. --reset: 기본 폴더로, 슬롯 없이: 목록)
  cdpm secret set <이름>    비밀 입력: 비밀번호 같은 값을 화면에 안 보이게 맡김 (--site 주소: 그 사이트에서만, --clipboard: 복사해 둔 값). Claude는 이름만 쓰고 값은 모름. list, rm <이름>
  cdpm status              슬롯 현황
  cdpm browser              설치된 브라우저 보기 (기본 Chrome. 다른 건 cdpm launch N --browser brave 처럼 슬롯별로)
  cdpm observe [슬롯...]    옵저버(관제 화면): 슬롯의 탭 화면을 한 페이지에서 실시간으로 보고 관리 (--cols N: 한 줄 칸 수, --interval 초: 화면 받는 간격 0.25·0.5·1·2·5·10·30, --stop: 끄기)
  cdpm serve               이 PC 슬롯을 내 다른 PC(같은 Tailscale 계정)에서 쓰게 창 없이 열기 (--slots 3-7: 일부만, --allow eval,upload: 막아 둔 기능 켜기,
                           --stop: 끄기, --status: 상태, --log: 받은 명령 기록. 업데이트하면 1분 안에 저절로 새 버전으로 바뀜.
                           폰 등 내 다른 기기 브라우저로 옵저버 보기: Tailscale 주소:14900, --observe-port N|off)
  cdpm remote              원격 슬롯을 쓸 수 있는 내 다른 PC 보기 (cdpm remote name <기기> <별명>: 별명 붙이기)
  cdpm statusline          상태줄용 한 줄 출력
  cdpm statusline-setup    Claude Code 상태줄에 슬롯 표시 켜기 (원래 설정은 백업)
  cdpm setup               상태줄 + CLAUDE.md 병렬 처리 규칙 + 전용 서브에이전트(cdpm-browser) 넣기 (MCP 서버가 처음 켜질 때 자동으로도 함). --allow-tools: 권한 허용 목록도
  cdpm allow-tools         입력·클릭을 매번 묻지 않게 Claude Code 허용 목록에 CDPM 넣기 (--off: 빼기). 설치는 이걸 스스로 하지 않음
  cdpm unsetup             CDPM이 넣은 상태줄·CLAUDE.md 규칙·서브에이전트·권한 빼기

슬롯은 1~${MAX_SLOT}번, 슬롯 N의 CDP 포트는 ${PORT_BASE}+N 입니다 (1번=${PORT_BASE + 1}, CDPM_PORT_BASE로 바꿀 수 있음).`;

function slotsFrom(args: string[]): number[] {
  return args.map((a) => {
    const n = Number(a);
    assertSlot(n);
    return n;
  });
}

async function closeSlot(slot: number) {
  const { withSlotLock } = await import('./registry/lock.js');
  return withSlotLock(slot, () => closeSlotLocked(slot));
}

async function closeSlotLocked(slot: number) {
  const { probe } = await lazy.targets();
  const { browserConnection } = await lazy.sessions();
  const { forgetSlot, probeSure } = await lazy.service();
  // 바빠서 늦게 답하는 Chrome을 꺼진 것으로 보고 기록을 지우지 않게 (늦으면 8초까지 다시 묻는다)
  if ((await probeSure(slot)).state !== 'chrome') {
    await forgetSlot(slot);
    console.log(`${slot}번: 이미 꺼져 있어요.`);
    return;
  }
  const { readRegistry } = await lazy.registry();
  const pid = readRegistry().slots[String(slot)]?.pid;
  const browser = await browserConnection(slot);
  await browser.send('Browser.close', {}, 5000).catch(() => undefined);
  for (let i = 0; i < 25 && (await probe(slot, 500)).state === 'chrome'; i++) await sleep(200);
  for (let i = 0; pid && i < 50 && pidAlive(pid); i++) await sleep(100); // 프로세스가 완전히 끝날 때까지
  await forgetSlot(slot);
  console.log(`${slot}번: 종료했어요.`);
}

/** 터미널에서 글자를 보여 주지 않고 한 줄 받는다 */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let v = '';
    const done = (ok: boolean) => { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', on); process.stdout.write('\n'); ok ? resolve(v) : reject(new CdpmError('취소했어요.')); };
    const on = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') return done(true);
        if (c === '\u0003') return done(false); // Ctrl+C
        if (c === '\u007f' || c === '\b') v = v.slice(0, -1); else v += c;
      }
    };
    stdin.on('data', on);
  });
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case undefined:
    case 'mcp':
      await (await import('./index.js')).startServer();
      return; // 서버는 계속 돈다
    case 'update':
      // npm에서 최신 CDPM 설치 (열린 창·serve·옵저버는 스스로 새 버전으로 바뀐다)
      await (await import('./update-cmd.js')).updateCommand(rest);
      return;
    case 'engine':
      // 0.1.40으로 열린 창의 연결(relay)이 업데이트 뒤 띄우는 엔진: MCP 서버 그대로 (그 창들이 끊기지 않게 남겨 둔다)
      await (await import('./index.js')).startDirectServer();
      return;
    case 'serve': {
      // 창 없이 뒤에서 띄운다 (--run이면 이 프로세스가 그 뒤에서 도는 서버다)
      if ((await (await import('./remote/serve-cmd.js')).serveCommand(rest)) === 'running') return;
      break;
    }
    case 'remote': {
      const peers = await import('./remote/peers.js');
      const ts = await import('./remote/tailscale.js');
      if (rest[0] === 'name') {
        const [, name, alias] = rest;
        if (!name || !alias) throw new CdpmError('예: cdpm remote name desktop-ab12cd3 office   (지우기: cdpm remote name desktop-ab12cd3 --reset)');
        if (alias === '--reset') {
          peers.setAlias(name, null);
          console.log(`${name}: 별명을 지웠어요.`);
        } else {
          if (!peers.ALIAS_RE.test(alias)) throw new CdpmError('별명은 영어 소문자로 시작하고 영어 소문자·숫자·- 만 (24자까지). 예: office');
          peers.setAlias(name, alias);
          console.log(`${name} → ${alias}  (이제 슬롯을 "${alias}:3" 처럼 써요)`);
        }
        break;
      }
      if (!ts.tailscaleCli()) {
        console.log('Tailscale이 설치돼 있지 않아요. 원격 슬롯은 같은 Tailscale 계정으로 로그인한 PC끼리 써요: https://tailscale.com/download');
        break;
      }
      const st = await ts.tailscaleStatus();
      if (!st) {
        console.log('Tailscale이 꺼져 있거나 로그인돼 있지 않아요.');
        break;
      }
      const found = await peers.findRemotes(true);
      const mine = st.peers.filter((p) => ts.sameUser(st, p.userId));
      console.log(`이 PC: ${st.self.hostName} (${st.self.name})  (다른 PC에서 이 PC 슬롯을 쓰게 하려면 이 PC에서: cdpm serve)`);
      if (!mine.length) console.log('같은 계정의 다른 기기가 없어요.');
      for (const p of mine) {
        const r = found.find((f) => f.name === p.name);
        const state = r ? `cdpm serve 켜짐 (CDPM ${r.version}) → 슬롯 "${r.alias}:N"` : p.online ? 'cdpm serve 꺼짐' : '오프라인';
        console.log(`  ${p.hostName.padEnd(22)} ${p.name.padEnd(18)} ${p.os.padEnd(8)} ${state}`);
      }
      console.log('\n별명 붙이기: cdpm remote name <기기 이름> <별명>   (예: cdpm remote name desktop-ab12cd3 office)');
      break;
    }
    case 'launch': {
      const headless = rest.includes('--headless');
      const incognito = rest.includes('--incognito');
      const hi = rest.indexOf('--human');
      const humanOff = hi >= 0 && rest[hi + 1] === 'off';
      const human = hi < 0 ? undefined : !humanOff;
      const bi = rest.indexOf('--browser');
      const raw = bi >= 0 ? rest[bi + 1] : undefined;
      if (bi >= 0 && !raw) throw new CdpmError('브라우저 이름을 적어 주세요. 예: cdpm launch 2 --browser brave');
      // 크로미움 계열이 아니면 여기서 오류. 대소문자 등을 표준 이름으로 맞춘다 ("Chrome" → chrome: 다른 프로필로 켜지지 않게)
      const browser = raw ? (await import('./chrome/finder.js')).browserKey(raw) : undefined;
      // --browser가 없으면(bi = -1) 첫 인자(슬롯 번호)를 빼면 안 된다 (예전: `cdpm launch 5`가 5를 버리고 가장 작은 빈 슬롯을 켰음)
      const slotArgs = rest.filter((a, i) => a !== '--headless' && a !== '--incognito' && a !== '--human' && !(humanOff && i === hi + 1) && !(bi >= 0 && (i === bi || i === bi + 1)));
      const { launchSlot, firstFreeSlot, setSlotHuman } = await lazy.service();
      let slots = slotsFrom(slotArgs);
      if (!slots.length) {
        const free = await firstFreeSlot();
        if (free === undefined) throw new CdpmError(`비어 있는 슬롯이 없어요 (1~${MAX_SLOT}번 모두 사용 중).`);
        slots = [free];
      }
      // 여러 개를 한 번에 켜면 작은 번호부터 (작업표시줄에도 그 순서로 놓인다)
      for (const slot of [...new Set(slots)].sort((a, b) => a - b)) {
        if (human === false) await setSlotHuman(slot, false); // 휴먼 슬롯 해제는 켜기 전에 (헤드리스로 켤 수 있게)
        const { launched } = await launchSlot(slot, CLI_AGENT, { headless, browser, incognito });
        const humanOk = human === undefined || await setSlotHuman(slot, human);
        const humanNote = !humanOk && human ? ' 휴먼 입력은 창 없는(헤드리스) 슬롯에서는 켤 수 없어요. 끈 뒤 창으로 다시 켜 주세요.' : human === true ? ' 휴먼 입력 켬 (마우스는 휘어진 길로, 스크롤은 휠로. 동작마다 조금 느려져요).' : human === false ? ' 휴먼 입력 끔.' : '';
        console.log(`${slot}번 (포트 ${portOf(slot)}): ${launched ? `${browser && browser !== 'chrome' ? browser + '로 ' : ''}${incognito ? '시크릿(빈 임시 프로필, 끄면 삭제)으로 ' : ''}${headless ? '헤드리스로 ' : ''}실행했어요` : '이미 떠 있어요'}.${humanNote}`);
      }
      break;
    }
    case 'close': {
      const { liveSlots } = await lazy.service();
      const targets = rest.includes('--all') ? (await liveSlots()).map(([s]) => s) : slotsFrom(rest);
      if (!targets.length) {
        console.log(rest.includes('--all') ? '떠 있는 슬롯이 없어요.' : '종료할 슬롯을 적어 주세요. 예: cdpm close 1');
        break;
      }
      for (const slot of targets) await closeSlot(slot);
      break;
    }
    case 'pause':
    case 'resume': {
      const pause = await import('./pause.js');
      const { liveSlots } = await lazy.service();
      const all = rest.includes('--all');
      const targets = all ? (cmd === 'pause' ? (await liveSlots()).map(([s]) => s) : pause.pausedSlots()) : slotsFrom(rest);
      if (!targets.length) {
        console.log(all ? (cmd === 'pause' ? '떠 있는 슬롯이 없어요.' : '멈춘 슬롯이 없어요.') : `슬롯을 적어 주세요. 예: cdpm ${cmd} 3`);
        break;
      }
      const lines = cmd === 'pause' ? await pause.pauseSlots(targets, CLI_AGENT) : await pause.resumeSlots(targets, CLI_AGENT);
      for (const l of lines) console.log(l);
      break;
    }
    case 'watch':
      // 예전 이름: 이름만 알려 주고 실행하지 않는다
      throw new CdpmError('`cdpm watch`는 `cdpm observe`로 이름이 바뀌었어요. 예: cdpm observe 1 2');
    case 'observe':
      await (await import('./watch/command.js')).watchCommand(rest);
      // --serve면 서버가 계속 돈다
      if (rest.includes('--serve')) return;
      break;
    case 'purge': {
      const [slot] = slotsFrom(rest.slice(0, 1));
      if (slot === undefined) throw new CdpmError('슬롯을 적어 주세요. 예: cdpm purge 3');
      // 바빠서 늦게 답하는 Chrome도 떠 있는 것이다 (늦으면 8초까지 다시 묻고, 그래도 늦으면 지우지 않고 멈춘다)
      const { probeSure } = await lazy.service();
      if ((await probeSure(slot)).state === 'chrome') throw new CdpmError(`${slot}번 Chrome이 떠 있어요. 먼저 cdpm close ${slot}으로 종료하세요.`);
      for (const b of Object.keys((await import('./chrome/finder.js')).BROWSERS)) fs.rmSync(paths.profile(slot, b), { recursive: true, force: true });
      console.log(`${slot}번 프로필을 삭제했어요: ${paths.profile(slot)}`);
      break;
    }
    case 'downloads': {
      // 슬롯별 다운로드 폴더. 실행 중인 Chrome은 밖에서 이 설정을 못 바꿔서(설정 화면의 폴더 고르기 창으로만 바뀜) 다음에 켤 때 넣는다
      const config = readConfig();
      const dirs = { ...(config.downloadDirs ?? {}) };
      const [slot] = slotsFrom(rest.slice(0, 1));
      if (slot === undefined) {
        const set = Object.entries(dirs).filter(([, d]) => d);
        console.log(set.length ? set.map(([n, d]) => `${n}번: ${d}`).join('\n') : '슬롯별로 정한 다운로드 폴더가 없습니다 (모두 기본 다운로드 폴더).');
        console.log('바꾸기: cdpm downloads <슬롯> <폴더>   되돌리기: cdpm downloads <슬롯> --reset');
        break;
      }
      const arg = rest[1];
      if (!arg) { console.log(`${slot}번 다운로드 폴더: ${dirs[String(slot)] || '기본 다운로드 폴더'}`); break; }
      const os = await import('node:os');
      const path = await import('node:path');
      let note: string;
      if (arg === '--reset') {
        dirs[String(slot)] = '';
        note = `${slot}번 다운로드 폴더를 기본 폴더로 되돌립니다.`;
      } else {
        const dir = path.resolve(arg.replace(/^~(?=$|[\\/])/, os.homedir()));
        fs.mkdirSync(dir, { recursive: true });
        dirs[String(slot)] = dir;
        note = `${slot}번 다운로드 폴더: ${dir}`;
      }
      writeConfig({ ...config, downloadDirs: dirs });
      const { probeSure } = await lazy.service();
      const on = (await probeSure(slot)).state === 'chrome';
      console.log(`${note}\n${on ? `${slot}번이 켜져 있어 다음에 켤 때부터 적용됩니다 (Chrome이 실행 중에는 이 설정을 밖에서 바꿀 수 없음). 바로 적용: cdpm close ${slot} 뒤 다시 켜기.` : '다음에 켤 때부터 적용됩니다.'}`);
      break;
    }
    case 'browser': {
      // 설치된 크로미움 계열 브라우저 목록만 보여 준다. 기본은 늘 Chrome이고, 다른 브라우저는 켤 때 슬롯별로 고른다.
      const { BROWSERS, chromeCandidates } = await import('./chrome/finder.js');
      const { execFileSync } = await import('node:child_process');
      const exists = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
      const regQuery = (key: string) => { try { const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); return /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out)?.[1].trim().replace(/^"|"$/g, ''); } catch { return undefined; } };
      console.log('기본은 Chrome이에요. 다른 브라우저로 켜려면: cdpm launch 2 --browser brave');
      for (const key of Object.keys(BROWSERS)) {
        const at = chromeCandidates({ exists, regQuery, env: process.env, platform: process.platform, configPath: undefined, browser: key }).find(exists);
        console.log(`  ${key.padEnd(9)} ${at ? '설치됨  ' + at : '없음'}`);
      }
      break;
    }
    case 'status': {
      const { liveSlots, syncTabs } = await lazy.service();
      const { formatSlotStatus } = await lazy.format();
      const live = await liveSlots();
      if (!live.length) {
        console.log('떠 있는 슬롯이 없어요.');
        break;
      }
      for (const [slot, rec] of live) {
        const tabs = await syncTabs(slot).catch(() => null);
        console.log(formatSlotStatus(slot, rec, tabs) + '\n');
      }
      {
        const u = await import('./update-check.js');
        await u.checkNowForCli();
        const line = u.updateLineForHuman();
        if (line) console.log(line);
      }
      break;
    }
    case 'statusline': {
      // ccstatusline·Claude Code가 표준 입력으로 주는 JSON에 터미널 폭(terminal_width)이 있으면 그 폭에 맞춘다
      const width = await terminalWidthFromStdin();
      const line = await (await import('./statusline.js')).statusline(width);
      if (line) process.stdout.write(line + '\n');
      break;
    }
    case 'statusline-setup': {
      console.log((await import('./statusline-setup.js')).setupStatusline().message);
      break;
    }
    case 'unsetup': {
      // CDPM이 넣은 설정을 뺀다. 자동 설정은 "넣었는데 없어진 항목"을 다시 넣지 않으므로, 업데이트해도 되살아나지 않는다
      console.log((await import('./statusline-setup.js')).removeStatusline());
      console.log((await import('./claude-md-setup.js')).removeClaudeMd());
      console.log((await import('./agent-setup.js')).removeAgent());
      console.log((await import('./agent-setup.js')).removePermissions());
      break;
    }
    case 'install': {
      // npm install -g cdpm-mcp 뒤 한 번: Claude Code에 등록 + 자동 설정 (여러 번 해도 됨)
      for (const line of (await import('./install.js')).installIntoClaude()) console.log(line);
      const allow = rest.includes('--allow-tools');
      for (const line of (await import('./auto-setup.js')).setupAll(allow)) console.log(line);
      console.log('끝났어요. Claude Code를 다시 시작하면 CDPM을 쓸 수 있어요.');
      if (!allow) console.log(ALLOW_TOOLS_HINT);
      break;
    }
    case 'setup': {
      if (rest[0] === 'codex') {
        // Codex CLI: CDPM 등록 + cdpm-browser 역할 + 업데이트로 생긴 새 도구가 바로 보이게
        for (const line of (await import('./codex-setup.js')).setupCodex({ allowTools: rest.includes('--allow-tools'), askTools: rest.includes('--ask-tools') })) console.log(line);
        break;
      }
      // 직접 실행: 지웠던 항목까지 모두 다시 넣는다 (여러 번 해도 됨)
      const allow = rest.includes('--allow-tools');
      for (const line of (await import('./auto-setup.js')).setupAll(allow)) console.log(line);
      if (!allow) console.log(ALLOW_TOOLS_HINT);
      break;
    }
    case 'allow-tools': {
      // 입력·클릭을 매번 묻지 않게 하는 설정 켜기 / 끄기 (사용자가 직접 고른다)
      const a = await import('./agent-setup.js');
      if (rest.includes('--off')) console.log(a.removePermissions());
      else console.log(a.setupPermissions());
      break;
    }
    case 'secret': {
      // 비밀 입력: 비밀번호 같은 값을 CDPM에 맡긴다 (Claude는 이름만 쓰고 값은 모른다)
      const { setSecret, listSecrets, removeSecret, validSecretName } = await import('./secrets.js');
      const [sub, name, ...more] = rest;
      const site = more.includes('--site') ? more[more.indexOf('--site') + 1] : undefined;
      if (sub === 'list' || !sub) {
        const all = listSecrets();
        console.log(all.length ? all.map((x) => `${x.name}${x.site ? `  (${x.site}에서만)` : '  (비밀번호 칸에만)'}  ${x.at.slice(0, 10)}`).join('\n') : '맡긴 비밀이 없어요. 넣기: cdpm secret set 이름 [--site 사이트주소]');
        return;
      }
      if (!name || !validSecretName(name)) throw new CdpmError('이름을 주세요 (영문·숫자·._- 40자까지). 예: cdpm secret set cert-pw --site hometax.go.kr');
      if (sub === 'rm' || sub === 'remove' || sub === 'delete') { console.log((await removeSecret(name)) ? `${name}: 지웠어요.` : `${name}: 없어요.`); return; }
      if (sub !== 'set') throw new CdpmError('cdpm secret set 이름 [--site 주소] [--clipboard] | cdpm secret list | cdpm secret rm 이름');
      let value: string;
      if (more.includes('--clipboard')) {
        const { execFileSync } = await import('node:child_process');
        value = process.platform === 'win32' ? execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { windowsHide: true }).toString().replace(/\r?\n$/, '') : execFileSync('pbpaste').toString();
      } else if (process.stdin.isTTY) {
        value = await readHidden(`${name} 값을 입력하고 Enter (화면에 안 보여요): `);
      } else {
        value = await new Promise<string>((r) => { let b = ''; process.stdin.on('data', (d) => (b += d)); process.stdin.on('end', () => r(b.replace(/\r?\n$/, ''))); });
      }
      await setSecret(name, value, site);
      console.log(`${name}: 맡겼어요${site ? ` (${site}에서만 씀)` : ' (비밀번호 칸에만 씀)'}. Claude에게는 "비밀 ${name}으로 넣어줘"라고 하면 돼요. 값은 Claude에게도 결과에도 안 보여요.`);
      return;
    }
    case '-v':
    case '--version':
      console.log(VERSION);
      break;
    case '-h':
    case '--help':
    case 'help':
      console.log(HELP);
      break;
    default:
      throw new CdpmError(`알 수 없는 명령: ${cmd}\n\n${HELP}`);
  }
  await finish();
}

/**
 * process.exit()를 바로 부르면 Windows에서 닫히는 중인 소켓 때문에 libuv assertion이 날 수 있다.
 * 연결을 닫고 이벤트 루프가 스스로 끝나게 둔다. 남은 핸들이 있으면 잠시 뒤 강제 종료.
 */
/** 표준 입력(JSON)에서 터미널 폭을 읽는다. 입력이 없거나 0.3초 안에 안 오면 COLUMNS 환경변수, 그것도 없으면 기본값. */
async function terminalWidthFromStdin(): Promise<number | undefined> {
  const env = Number(process.env.COLUMNS);
  const fallback = Number.isFinite(env) && env > 0 ? env : undefined;
  if (process.stdin.isTTY) return fallback;
  const text = await new Promise<string>((resolve) => {
    let buf = '';
    const done = () => { process.stdin.removeAllListeners('data'); process.stdin.pause(); resolve(buf); };
    const timer = setTimeout(done, 300);
    process.stdin.on('data', (d) => { buf += d; });
    process.stdin.on('end', () => { clearTimeout(timer); done(); });
    process.stdin.on('error', () => { clearTimeout(timer); done(); });
  });
  try {
    const w = Number(JSON.parse(text)?.terminal_width);
    return Number.isFinite(w) && w > 0 ? w : fallback;
  } catch {
    return fallback;
  }
}

async function finish(code = 0) {
  process.exitCode = code;
  try {
    (await lazy.sessions()).closeAllConnections();
  } catch {
    // 무시
  }
  setTimeout(() => process.exit(code), 3000).unref();
}

main(process.argv.slice(2)).catch(async (e) => {
  console.error(e instanceof CdpmError ? e.message : e);
  await finish(1);
});
