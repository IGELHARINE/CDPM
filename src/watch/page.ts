// 관제 화면 페이지 (서버가 그대로 내려 주는 HTML 한 장, 외부 파일 없음).
// 슬롯마다 색 구역 하나, 그 안에 탭이 모두 같은 크기의 칸으로 놓인다. 칸을 끌어 다른 슬롯 구역에 놓으면 그 슬롯으로 넘긴다.
import { SLOT_COLORS } from '../slots.js';

const CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { --bg: #111214; --panel: #1b1d21; --ink: #e9eaec; --muted: #8b9099; --line: #2a2d33; --scroll: #33363d; --scrollHover: #4a4e57; --numPct: 72%; --numTo: #fff; --numShadow: rgba(0,0,0,.6); --shot: #16181b; --side: #15171a; --dim: #757b86; --strong: #fff; --txt: #cfd3da; --pop: #1f2126; --popLine: #383b42; --sep: #33363c; --hover: #33363d; --btn: #26282e; --btnLine: #3b3e46; --toastBg: #f2f3f5; --toastInk: #111; --veil: rgba(0,0,0,.8); --blueBg: #0c1a2e; --blueLine: rgba(120,170,255,.16); font: 13px/1.4 -apple-system, "Apple SD Gothic Neo", "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); display: flex; flex-direction: column; overflow: hidden; }
/* 밝은 테마 (오른쪽 위 버튼으로 바꾼다) */
body.light { --bg: #f3f4f6; --panel: #ffffff; --ink: #1d2025; --muted: #6b717c; --line: #dde0e5; --scroll: #c6cbd3; --scrollHover: #a9afb9; --numPct: 88%; --numTo: #000; --numShadow: rgba(0,0,0,.12); --shot: #e8eaee; --side: #fafbfc; --dim: #7c828c; --strong: #111; --txt: #33373e; --pop: #ffffff; --popLine: #d5d9df; --sep: #e3e6ea; --hover: #eef0f3; --btn: #f6f7f9; --btnLine: #d5d9df; --toastBg: #1d2025; --toastInk: #fff; --veil: rgba(0,0,0,.35); --blueBg: #eaf2ff; --blueLine: rgba(37,99,235,.16); }
button { font: inherit; color: inherit; }
/* 스크롤 막대: 사이드바 유리 카드처럼 얇고 반투명. 평소엔 옅고, 화면에 마우스를 올리면 또렷해지고, 잡으면 조금 굵어진다 */
#view, #ask .box { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--ink) 14%, transparent) transparent; }
#view:hover, #ask .box:hover { scrollbar-color: color-mix(in srgb, var(--ink) 28%, transparent) transparent; }
#view::-webkit-scrollbar, #ask .box::-webkit-scrollbar { width: 10px; height: 10px; }
#view::-webkit-scrollbar-track, #ask .box::-webkit-scrollbar-track, #view::-webkit-scrollbar-corner { background: transparent; }
#view::-webkit-scrollbar-thumb, #ask .box::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--ink) 12%, transparent); border-radius: 10px; border: 3px solid transparent; background-clip: padding-box; }
#view:hover::-webkit-scrollbar-thumb, #ask .box:hover::-webkit-scrollbar-thumb { background-color: color-mix(in srgb, var(--ink) 26%, transparent); }
#view::-webkit-scrollbar-thumb:hover, #ask .box::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--ink) 40%, transparent); border-width: 2px; }
/* 슬롯 번호: 배경 없이 슬롯 색 전자시계 숫자만 (슬롯 아이콘과 같은 모양). 묶음 왼쪽 여백에 크게 한 번만 나온다 */
.num { --c: #888; display: inline-flex; align-items: center; color: color-mix(in srgb, var(--c) var(--numPct), var(--numTo)); filter: drop-shadow(0 1px 1.5px var(--numShadow)); cursor: pointer; }
.num svg { height: 44px; width: auto; display: block; }
/* 평소에는 비어 있고, 연결이 끊겼을 때만 글이 나온다 */
/* 연결이 끊겼을 때만 메시지 칸 맨 위에 한 줄 뜬다 */
/* 화면 위에 겹쳐 띄우지 않고 맨 위 한 줄을 차지한다 (탭 제목을 가리지 않게) */
#state { order: -1; flex: none; text-align: center; color: #f59e0b; font-size: 12px; font-weight: 600; padding: 5px 12px; background: color-mix(in srgb, #f59e0b 12%, var(--bg)); border-bottom: 1px solid rgba(245,158,11,.35); }
#state:empty { display: none; }
#alert { order: -2; flex: none; display: flex; flex-direction: column; gap: 1px; }
#alert:empty { display: none; }
#alert .al { display: flex; align-items: flex-start; gap: 9px; color: #fff; font-size: 12.5px; line-height: 1.45; padding: 8px 14px; background: #dc2626; }
#alert .al svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }
#alert .al b { font-weight: 700; } #alert .al .tx { flex: 1; }
#alert .al button { flex: none; background: rgba(255,255,255,.18); color: #fff; border: 0; border-radius: 6px; padding: 2px 9px; font-size: 12px; cursor: pointer; }
.opts { display: flex; gap: 4px; align-items: center; }
.opts button { background: var(--panel); color: var(--ink); border: 1px solid var(--line); border-radius: 5px; padding: 3px 9px; cursor: pointer; }
.opts button.on { border-color: #6b7fb3; color: #fff; background: #2a3550; }
#body { flex: 1; min-height: 0; display: flex; }
#view { flex: 1; min-width: 0; overflow: auto; padding: 14px 16px 40px; }
/* 묶음 = 왼쪽 여백(슬롯 숫자) + 칸들. 여백 폭은 모든 묶음이 같아야 칸 크기가 같아진다 (--gw: 가장 넓은 숫자의 폭) */
.group { --c: #888; display: grid; grid-template-columns: var(--gw, 30px) minmax(0, 1fr); gap: 14px; margin-bottom: 22px; border-radius: 10px; outline: 2px dashed transparent; outline-offset: 5px; min-height: 44px; }
/* 끌어다 놓을 때: 묶음 전체를 칠하지 않고, 탭이 놓일 자리(그 슬롯 칸들의 맨 끝)에만 미리보기 칸을 보여 준다 */
.cell.ghost { pointer-events: none; border: 2px dashed var(--c); background: var(--panel); box-shadow: none; animation: none; }
.cell.ghost .head { color: var(--c); font-weight: 600; }
.cell.ghost .head .x, .cell.ghost .head .star { display: none; }
.cell.ghost .shot { opacity: .45; }
/* 끌기 중 아래에 올라오는 슬롯 막대: 켜져 있고 옵저버로 보고 있는 슬롯만 */
#dock { position: fixed; left: 0; right: 60px; bottom: 0; height: 84px; transform: translateY(100%); transition: transform .16s; z-index: 65; display: flex; align-items: center; justify-content: center; gap: 14px; background: var(--side); border-top: 1px solid var(--line); box-shadow: 0 -10px 30px rgba(0,0,0,.25); }
#dock.on { transform: none; }
#dock .slot { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 14px; border-radius: 10px; font-size: 10px; color: var(--muted); border: 2px solid transparent; }
#dock .slot svg { height: 34px; width: auto; display: block; filter: drop-shadow(0 1px 1.5px var(--numShadow)); }
#dock .slot.from { opacity: .3; }
#dock .slot.over { border-color: var(--c); background: color-mix(in srgb, var(--c) 22%, transparent); color: var(--ink); }
.cell.ghost.landing { opacity: .4; }
.empty.hide { display: none; }
/* 탭을 멈추게 하는 것(알림창·권한 요청)은 칸 화면 아래쪽에 떠 있다고만 보여 준다 */
.notice:empty { display: none; }
.notice:has(.jsdlg) { all: unset; }
/* 인쇄 창 칸: 탭이 아니라 그 슬롯에 떠 있는 인쇄 창 하나 */
.head .pr { font-style: normal; font-size: 10px; font-weight: 700; color: color-mix(in srgb, var(--c) var(--numPct), var(--numTo)); background: color-mix(in srgb, var(--c) 20%, transparent); border: 1px solid var(--c); border-radius: 3px; padding: 0 4px; margin-right: 6px; }
.cell.print { border-color: var(--c); cursor: zoom-in; }
.cell.perm { cursor: default; }
/* 크롬이 실제로 그리는 알림창·권한 말풍선 모양 (칸 크기에 맞춰 같은 비율로 줄어든다) */
.shot { container-type: inline-size; }
.jsdlg, .pbub { position: absolute; background: #fff; color: #1f1f1f; border-radius: 0.8em; box-shadow: 0 0.25em 1.2em rgba(0,0,0,.35); font: 400 clamp(6px, 2.3cqw, 14px)/1.45 -apple-system, "Segoe UI", "Apple SD Gothic Neo", sans-serif; text-align: left; pointer-events: none; }
.jsdlg { top: 3%; left: 50%; transform: translateX(-50%); width: min(90%, 32em); padding: 1.3em 1.5em 1.1em; }
.pbub { position: relative; width: min(88%, 26em); margin: 6% auto 0; padding: 1.2em 1.3em 1em; }
.jsdlg .ti, .pbub .ti { font-weight: 600; margin-bottom: 0.7em; }
.jsdlg .ms { white-space: pre-wrap; word-break: break-word; max-height: 9em; overflow: hidden; }
.jsdlg .in { border: 1px solid #747775; border-radius: 0.3em; padding: 0.35em 0.5em; margin-top: 0.8em; min-height: 1.45em; }
.pbub .pl { display: flex; align-items: center; gap: 0.6em; padding: 0.3em 0; }
.pbub .pl i { width: 1.1em; height: 1.1em; border-radius: 50%; background: #e8eaed; box-shadow: inset 0 0 0 0.3em #fff, inset 0 0 0 1em #5f6368; flex: none; }
.jsdlg .bt, .pbub .bt { display: flex; justify-content: flex-end; gap: 0.5em; margin-top: 1.1em; }
.jsdlg .bt span, .pbub .bt span { border: 1px solid #747775; border-radius: 2em; padding: 0.4em 1.2em; color: #0b57d0; font-weight: 500; }
.jsdlg .bt span.p { background: #0b57d0; border-color: #0b57d0; color: #fff; }
.notice { position: absolute; left: 8px; right: 8px; bottom: 8px; background: var(--pop); border: 1px solid var(--popLine); border-left: 3px solid #f59e0b; border-radius: 6px; padding: 7px 9px; box-shadow: 0 6px 20px rgba(0,0,0,.35); pointer-events: none; text-align: left; font-size: 12px; color: var(--txt); }
.notice b { display: block; color: var(--strong); font-size: 11.5px; margin-bottom: 2px; }
/* 사용자 차례: 에이전트가 이 탭에서 사용자가 할 일(캡차·로그인 등)을 기다리는 중. 칸 오른쪽 아래 손 아이콘이 물결처럼 퍼진다 */
.turn { position: absolute; right: 10px; bottom: 10px; z-index: 3; width: 30px; height: 30px; border-radius: 50%; background: #f59e0b; color: #1a1205; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 14px rgba(0,0,0,.35); pointer-events: none; }
.turn[hidden] { display: none; }
.turn svg { width: 17px; height: 17px; }
.turn::before, .turn::after { content: ""; position: absolute; inset: 0; border-radius: 50%; border: 2px solid #f59e0b; animation: turnwave 1.8s ease-out infinite; }
.turn::after { animation-delay: .9s; }
@keyframes turnwave { from { transform: scale(1); opacity: .9; } to { transform: scale(2.4); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .turn::before, .turn::after { animation: none; opacity: 0; } }
.notice .msg { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; word-break: break-word; }
.ghead { position: sticky; top: 0; align-self: start; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; color: var(--muted); font-size: 10px; cursor: context-menu; }
.ghead .tag { background: #f59e0b; color: #111; font-weight: 700; font-size: 9px; border-radius: 4px; padding: 0 4px; }
/* 슬롯 표시: 아이콘 + 글자 (브라우저는 로고, 상태는 종류별 색 아이콘) */
.ghead { align-items: stretch; } .ghead .num, .ghead .tag { align-self: flex-start; }
/* 속성 알약: 사이드바 카드 같은 유리 알약. 길이는 모두 같게 (번호 칸 폭에 꽉) */
.ghead .fl { display: flex; align-items: center; gap: 5px; font-size: 10.5px; color: var(--muted); white-space: nowrap; width: 100%; padding: 3px 7px; border-radius: 8px; background: color-mix(in srgb, var(--ink) 5%, var(--bg)); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
.ghead .fl svg, .ghead .fl img { width: 13px; height: 13px; flex: none; display: block; }
.ghead .fl.headless svg { color: #94a3b8; } .ghead .fl.incognito svg { color: #a78bfa; } .panel[data-panel="e"] { width: 300px; } .panel .enote { font-size: 11.5px; line-height: 1.45; color: var(--muted); margin: 10px 2px 0; white-space: normal; } .panel .enote b { color: var(--ink); font-weight: 600; }
.panel .etg { display: flex; gap: 9px; align-items: flex-start; margin: 12px 0 2px; padding: 9px 10px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--ink) 12%, transparent); cursor: pointer; white-space: normal; text-align: left; }
.panel .etg .sw { flex: none; width: 30px; height: 17px; border-radius: 9px; background: color-mix(in srgb, var(--ink) 25%, transparent); position: relative; margin-top: 1px; transition: background .15s; }
.panel .etg .sw::after { content: ""; position: absolute; left: 2px; top: 2px; width: 13px; height: 13px; border-radius: 50%; background: #fff; transition: left .15s; }
.panel .etg.on .sw { background: #3b82f6; } .panel .etg.on .sw::after { left: 15px; }
.panel .etg .l { font-size: 12.5px; color: var(--ink); font-weight: 600; } .panel .etg .s { display: block; font-size: 11px; color: var(--muted); font-weight: 400; margin-top: 2px; line-height: 1.4; }
.ghead .fl.proxy svg { color: #38bdf8; } .ghead .fl.human svg { color: #f59e0b; } .ghead .fl.warn { color: #f87171; font-weight: 600; border-color: color-mix(in srgb, #ef4444 45%, transparent); background: color-mix(in srgb, #ef4444 12%, var(--bg)); cursor: pointer; } .ghead .fl.warn svg { color: #f87171; } .ghead .fl.warn:hover { background: color-mix(in srgb, #ef4444 22%, var(--bg)); } .ghead .fl.off svg { color: #6b7280; } .ghead .fl.pc { color: var(--ink); font-weight: 600; } .ghead .fl.pc svg { color: var(--c); }
/* 접어 둔 슬롯: 숫자만 흐리게 남는다 (누르면 다시 펼친다) */
/* 관제를 끈 슬롯: 번호를 회색으로 끄고, 칸 대신 짧은 안내만 (그 슬롯 탭에는 관제가 붙지 않는다) */
.group.muted .num { filter: grayscale(1); opacity: .35; }
.muted-note { grid-column: 1 / -1; color: var(--muted); font-size: 12.5px; padding: 14px 2px; }
.group.off .num { color: #666; }
.grid { display: grid; gap: 10px; grid-template-columns: repeat(var(--n, 3), minmax(0, 1fr)); }
.empty { color: var(--muted); font-size: 12px; padding: 14px 2px; }
.cell { --c: #888; margin: 0; background: color-mix(in srgb, var(--c) 6%, var(--bg)); border: 1px solid color-mix(in srgb, var(--c) 18%, transparent); border-radius: 12px; overflow: hidden; cursor: zoom-in; min-width: 0; transition: background .2s, box-shadow .2s, border-color .2s; }
/* 창에서 지금 앞에 보이는 탭: 진한 슬롯 색 유리와 빛 */
.cell.front { background: color-mix(in srgb, var(--c) 22%, var(--bg)); border-color: color-mix(in srgb, var(--c) 80%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--c) 35%, transparent), 0 0 24px color-mix(in srgb, var(--c) 38%, transparent); }
.cell.big { grid-column: 1 / -1; cursor: zoom-out; }
.cell.dragging { opacity: .35; }
.cell.busy { opacity: .5; pointer-events: none; }
.cell.fresh { animation: pop .45s ease-out; }
@keyframes pop { from { transform: scale(.8); opacity: 0; } }
.head { display: flex; gap: 8px; align-items: baseline; padding: 6px 10px; white-space: nowrap; }
/* 탭 번호(t6 등)는 에이전트가 보고할 때 쓰는 이름이라 남기되, 제목보다 눈에 띄지 않게 작고 흐리게 */
.head b { color: var(--muted); font: 500 11px ui-monospace, Menlo, monospace; order: 3; }
/* 별: 모든 탭에 흐리게 깔아 두고, 그 창에서 맨 앞(선택된) 탭이면 슬롯 색으로 불이 들어온다 */
.head .star { color: var(--dim); opacity: .45; transition: color .2s, opacity .2s, text-shadow .2s; }
.head .star.on { color: var(--c); opacity: 1; text-shadow: 0 0 6px color-mix(in srgb, var(--c) 70%, transparent); }
.head .t { overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; order: 1; }
.head .m { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; max-width: 50%; order: 2; }
.head .lamp { width: 7px; height: 7px; border-radius: 50%; flex: none; align-self: center; order: 4; }
.head .x { order: 5; flex: none; align-self: center; width: 20px; height: 20px; margin: -3px -6px -3px 0; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--muted); font: 16px/20px system-ui, sans-serif; cursor: pointer; }
.head .x:hover { background: color-mix(in srgb, #ef4444 18%, transparent); color: #ef4444; }
.cell.live .lamp { background: #22c55e; box-shadow: 0 0 0 3px rgba(34,197,94,.25); }
/* 그 창에서 지금 앞에 보이는 탭에만 별을 붙인다 (숨은 탭에는 아무 표시도 하지 않는다) */
.star { font-style: normal; margin-right: 5px; font-size: 11px; }
.shot { position: relative; aspect-ratio: 16 / 9; background: var(--shot); display: flex; align-items: center; justify-content: center; color: var(--muted); }
/* 창 모양이 칸과 비슷하면 칸을 꽉 채운다 (조금 넘치는 쪽이 잘린다). 많이 다르면(.fit: 세로로 긴 창 등) 잘라 키우지 않고
   전체를 제 비율대로 넣는다: 남는 자리는 검은색이 아니라 칸 바탕색이다. 크게 볼 때는 늘 전체를 보여 준다 */
/* 가로는 늘 칸 폭에 딱 맞춘다: 꽉 채우려고 키우면 양옆이 잘리고 흐려진다. 칸보다 긴 페이지는 아래쪽만 잘린다 */
.shot { overflow: hidden; }
.shot img { width: 100%; height: auto; align-self: flex-start; display: block; pointer-events: none; }
/* 세로로 아주 긴 그림(인쇄 미리보기 등)은 통째로 보이게 줄인다 */
.shot img.fit { width: 100%; height: 100%; object-fit: contain; object-position: center; align-self: center; }
/* 크게 볼 때도 작을 때와 같은 고정 비율(16:9)로 둔다. 페이지 비율대로 늘어나 길쭉해지지 않게, 폭만 넓어진다 */
/* 오른쪽 좁은 세로 줄: 맨 위 밝은·어두운 테마, 그 아래 한 줄 칸 수 1~10 (메시지 칸은 없앴다) */
#side { width: 60px; flex: none; border-left: 1px solid var(--line); display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 10px 0; background: var(--side); position: relative; z-index: 20; }
/* 오른쪽 줄 버튼과 선택판 글자는 모두 같은 글꼴·굵기 (숫자 폭은 고르게) */
#side, #side button { font-family: -apple-system, "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; letter-spacing: 0; }
#side button { padding: 0; background: none; border: 0; color: inherit; cursor: pointer; }
#side #theme svg, #side .pick svg { width: 15px; height: 15px; display: block; }
/* 유리 카드 버튼: 아이콘 + 지금 값. 누르면 왼쪽으로 선택판이 열린다 */
#side .pick { width: 46px; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 0 7px; border-radius: 10px; color: var(--ink);
  background: color-mix(in srgb, var(--ink) 5%, transparent); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#side .pick:hover, #side .pick.open { background: color-mix(in srgb, var(--ink) 11%, transparent); border-color: color-mix(in srgb, var(--ink) 20%, transparent); }
#side .pick b { font-size: 12px; font-weight: 600; }
#side .panel { position: absolute; right: calc(100% + 8px); display: none; padding: 10px; border-radius: 12px; background: var(--pop); border: 1px solid var(--popLine); box-shadow: 0 18px 50px rgba(0,0,0,.5); }
#side .panel.on { display: block; }
#side .panel .t { font-size: 10.5px; letter-spacing: .6px; text-transform: uppercase; color: var(--muted); font-weight: 700; margin: 0 2px 8px; white-space: nowrap; }
#side .panel .g { display: grid; gap: 4px; }
#side .panel button { min-width: 38px; height: 28px; padding: 0 9px; border-radius: 8px; color: var(--ink); font-size: 12px; font-weight: 500; background: color-mix(in srgb, var(--ink) 5%, transparent); }
#side .panel button:hover { background: color-mix(in srgb, var(--ink) 12%, transparent); }
/* 배경: #view에 bg-키. 스크롤하면 바탕도 같이 움직인다 (캔버스 위에 칸이 놓인 느낌) */
#view { background-attachment: local; }
.bg-dots { background-image: radial-gradient(color-mix(in srgb, var(--ink) 14%, transparent) 1px, transparent 1.2px); background-size: 16px 16px; }
.bg-wide { background-image: radial-gradient(color-mix(in srgb, var(--ink) 11%, transparent) 1.1px, transparent 1.4px); background-size: 24px 24px; }
.bg-grid { background-image: linear-gradient(color-mix(in srgb, var(--ink) 6%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--ink) 6%, transparent) 1px, transparent 1px); background-size: 24px 24px; }
.bg-fine { background-image: linear-gradient(color-mix(in srgb, var(--ink) 8%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--ink) 8%, transparent) 1px, transparent 1px), linear-gradient(color-mix(in srgb, var(--ink) 3.5%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--ink) 3.5%, transparent) 1px, transparent 1px); background-size: 48px 48px, 48px 48px, 8px 8px, 8px 8px; }
.bg-cross { background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28'><path d='M14 10v8M10 14h8' stroke='rgba(255,255,255,.2)' stroke-width='1.2'/></svg>"); background-size: 28px 28px; }
body.light .bg-cross { background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28'><path d='M14 10v8M10 14h8' stroke='rgba(0,0,0,.18)' stroke-width='1.2'/></svg>"); }
.bg-diag { background-image: repeating-linear-gradient(45deg, color-mix(in srgb, var(--ink) 4.5%, transparent) 0 1px, transparent 1px 14px); }
.bg-blue { background-color: var(--blueBg); background-image: linear-gradient(var(--blueLine) 1px, transparent 1px), linear-gradient(90deg, var(--blueLine) 1px, transparent 1px), linear-gradient(color-mix(in srgb, var(--blueLine) 45%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--blueLine) 45%, transparent) 1px, transparent 1px); background-size: 60px 60px, 60px 60px, 12px 12px, 12px 12px; }
/* 슬롯 색 빛: 보이는 슬롯 앞 세 개의 색 (--g1~3) */
.bg-glow { background-image: radial-gradient(60% 45% at 8% 6%, color-mix(in srgb, var(--g1, #2563EB) 16%, transparent), transparent 70%), radial-gradient(50% 40% at 92% 40%, color-mix(in srgb, var(--g2, #C2410C) 12%, transparent), transparent 70%), radial-gradient(55% 45% at 30% 95%, color-mix(in srgb, var(--g3, #15803D) 12%, transparent), transparent 70%); }
.bg-grain { background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 .09 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>"); }
/* 배경 선택판: 작은 미리보기 + 이름 */
#side .panel.bgp .g { grid-template-columns: repeat(2, 108px); gap: 6px; }
#side .panel.bgp button { height: auto; padding: 5px; display: flex; flex-direction: column; align-items: stretch; gap: 5px; text-align: left; }
#side .panel.bgp button i { display: block; height: 44px; border-radius: 6px; background-color: var(--bg); border: 1px solid color-mix(in srgb, var(--ink) 10%, transparent); }
#side .panel.bgp button span { padding: 0 3px 1px; }
#side .pick b.sm { font-size: 10.5px; }
#side .pick b.pcv { font-size: 9.5px; font-weight: 700; letter-spacing: 1px; margin-left: 1px; text-transform: uppercase; max-width: 44px; overflow: hidden; white-space: nowrap; }
#side .pick .tsdot { position: absolute; top: 6px; right: 9px; width: 7px; height: 7px; border-radius: 50%; background: #6b7280; box-shadow: 0 0 0 2px var(--side); }
#side .pick .tsdot.on { background: #22c55e; }
#side .panel.pcp { width: 272px; }
#side .panel.pcp .g { grid-template-columns: 1fr; }
#side .panel.pcp button { height: auto; padding: 7px 9px; display: flex; align-items: center; gap: 9px; text-align: left; }
#side .panel.pcp button svg { width: 18px; height: 18px; flex: none; color: var(--muted); }
#side .panel.pcp button.on svg { color: var(--ink); }
#side .panel.pcp button span { display: flex; flex-direction: column; min-width: 0; }
#side .panel.pcp button b { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#side .panel.pcp button small { font-size: 10.5px; color: var(--muted); }
#side .panel.pcp button:disabled { opacity: .45; cursor: default; background: none; }
#side .panel.pcp button.dim { opacity: .5; background: none; } #side .panel.pcp button.dim:hover { opacity: .8; background: color-mix(in srgb, var(--ink) 6%, transparent); }
#side .pick .tsdot.wait { background: #f59e0b; }
#gate { position: fixed; inset: 0 61px 0 0; display: none; align-items: center; justify-content: center; z-index: 15; pointer-events: none; }
#gate.on { display: flex; }
#gate .box { pointer-events: auto; max-width: 380px; text-align: center; padding: 26px 28px; border-radius: 16px; background: var(--pop); border: 1px solid var(--popLine); box-shadow: 0 18px 50px rgba(0,0,0,.35); color: var(--ink); }
#gate b { display: block; font-size: 15px; margin-bottom: 8px; }
#gate p { margin: 0 0 16px; font-size: 12.5px; color: var(--muted); line-height: 1.5; }
#gate button { height: 32px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--popLine); background: color-mix(in srgb, var(--ink) 8%, transparent); color: var(--ink); font-size: 12.5px; font-weight: 600; cursor: pointer; }
#gate .spin { width: 22px; height: 22px; margin: 0 auto 12px; border-radius: 50%; border: 2.5px solid color-mix(in srgb, var(--ink) 18%, transparent); border-top-color: var(--ink); animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
#side .panel.pcp .tscard { --s: #94a3b8; padding: 11px 12px 12px; border-radius: 10px; margin-bottom: 12px; background: color-mix(in srgb, var(--s) 9%, transparent); border: 1px solid color-mix(in srgb, var(--s) 28%, transparent); }
#side .panel.pcp .tscard.k-ok { --s: #22c55e; } #side .panel.pcp .tscard.k-wait { --s: #f59e0b; }
#side .panel.pcp .tscard .hd { display: flex; align-items: flex-start; gap: 8px; }
#side .panel.pcp .tscard .hd svg { width: 16px; height: 16px; flex: none; color: var(--s); margin-top: 1px; }
#side .panel.pcp .tscard .hd span { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
#side .panel.pcp .tscard .hd b { font-size: 12.5px; font-weight: 650; color: var(--ink); }
#side .panel.pcp .tscard .hd small { font-size: 11px; color: var(--muted); overflow-wrap: anywhere; line-height: 1.35; }
#side .panel.pcp .tscard p { margin: 6px 0 0 24px; font-size: 11.5px; color: var(--muted); line-height: 1.45; }
#side .panel.pcp .tscard .act { margin: 9px 0 0 24px; display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: 7px; font-size: 11.5px; font-weight: 600; min-width: 0; color: var(--ink); text-decoration: none;
  background: color-mix(in srgb, var(--s) 22%, transparent); border: 1px solid color-mix(in srgb, var(--s) 40%, transparent); }
#side .panel.pcp .tscard .act:hover { background: color-mix(in srgb, var(--s) 32%, transparent); }
#side .panel.pcp .tscard .act:disabled { opacity: .6; }
#side .panel.pcp .hint { font-size: 10.5px; color: var(--muted); margin: 10px 2px 0; line-height: 1.45; }
/* 폰 안내: 왼쪽 QR, 오른쪽 짧은 글 (카드 안 여백은 사방 같게) */
#side .panel.pcp .hint.phone { display: flex; gap: 11px; align-items: center; margin-top: 10px; padding: 10px; border-radius: 10px; background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--txt); }
#side .panel.pcp .hint.phone .qr { flex: none; width: 84px; padding: 2px; border-radius: 6px; background: #fff; }
#side .panel.pcp .hint.phone .qr svg { width: 100%; height: auto; display: block; }
#side .panel.pcp .hint.phone b { display: block; font-size: 12px; color: var(--ink); margin-bottom: 3px; }
#side .panel.pcp .hint.phone code { display: inline-block; margin-top: 5px; white-space: nowrap; }
#side .panel.pcp code { font-family: ui-monospace, monospace; font-size: 10px; padding: 0 4px; border-radius: 4px; white-space: nowrap; line-height: 1; background: color-mix(in srgb, var(--ink) 10%, transparent); color: var(--ink); }
#side .panel button.on { background: color-mix(in srgb, var(--ink) 18%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 28%, transparent); font-weight: 600; }
#empty { padding: 60px 16px; text-align: center; color: var(--muted); }
#menu { position: fixed; z-index: 60; min-width: 230px; max-width: 340px; padding: 5px; border-radius: 8px; background: var(--pop); border: 1px solid var(--popLine); box-shadow: 0 18px 50px rgba(0,0,0,.55); display: none; }
#menu.on { display: block; }
#menu .h { padding: 5px 10px 6px; color: var(--muted); font-size: 11.5px; border-bottom: 1px solid var(--sep); margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#menu button { display: flex; width: 100%; align-items: center; gap: 8px; padding: 6px 10px; border: 0; background: transparent; text-align: left; border-radius: 5px; cursor: pointer; }
#menu button:hover { background: var(--hover); }
#menu button i { --c: #888; width: 9px; height: 9px; border-radius: 3px; background: var(--c); flex: none; }
#menu .row { display: flex; align-items: center; gap: 10px; padding: 0 4px 0 10px; }
#menu .row > span { flex: 1; white-space: nowrap; }
#menu .chips { display: flex; flex-wrap: wrap; gap: 2px; }
#menu .chips.grid { display: grid; grid-template-columns: repeat(8, 1fr); padding: 2px; max-height: 60vh; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--scroll) transparent; }
#menu button.chip { --c: #888; width: auto; min-width: 30px; justify-content: center; padding: 6px 4px; color: color-mix(in srgb, var(--c) var(--numPct), var(--numTo)); font-weight: 700; font-variant-numeric: tabular-nums; }
#menu .more { margin-left: auto; color: var(--muted); }
#menu hr { border: 0; border-top: 1px solid var(--sep); margin: 4px 0; }
#menu .danger { color: #ff8a80; }
#toast { position: fixed; left: 50%; top: 56px; transform: translateX(-50%); z-index: 90; background: var(--toastBg); color: var(--toastInk); padding: 7px 16px; border-radius: 999px; font-size: 12.5px; box-shadow: 0 10px 30px rgba(0,0,0,.4); opacity: 0; transition: opacity .25s; pointer-events: none; max-width: 80vw; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#toast.on { opacity: 1; }
/* 눈에 띄게: 빨간 바탕 + 빛줄기가 3초마다 스쳐 간다 (테마와 상관없이 같은 색) */
#serveHint { position: fixed; right: 76px; bottom: 16px; z-index: 65; width: 330px; padding: 14px 14px 12px; border-radius: 14px; background: linear-gradient(135deg, #b91c1c, #7f1d1d); border: 1px solid #f87171; box-shadow: 0 18px 50px rgba(0,0,0,.45), 0 0 22px rgba(239,68,68,.4); color: #fff; display: none; overflow: hidden; }
#serveHint::after { content: ""; position: absolute; inset: 0; background: linear-gradient(105deg, transparent 35%, rgba(255,255,255,.28) 50%, transparent 65%); transform: translateX(-120%); animation: shSweep 3s ease-in-out infinite; pointer-events: none; }
@keyframes shSweep { 0%, 55% { transform: translateX(-120%); } 85%, 100% { transform: translateX(120%); } }
#serveHint.on { display: block; }
#serveHint .h { display: flex; align-items: flex-start; gap: 9px; font-size: 13px; font-weight: 650; line-height: 1.35; padding-right: 22px; }
#serveHint .h svg { width: 17px; height: 17px; flex: none; color: #fff; margin-top: 1px; }
#serveHint .x { position: absolute; top: 8px; right: 8px; z-index: 1; width: 24px; height: 24px; border-radius: 6px; border: 0; background: none; color: rgba(255,255,255,.7); cursor: pointer; font-size: 15px; }
#serveHint .x:hover { background: rgba(255,255,255,.15); color: #fff; }
#serveHint .devs { margin: 8px 0 0 26px; display: flex; flex-wrap: wrap; gap: 5px; }
#serveHint .devs span { font-size: 11.5px; font-weight: 600; padding: 2px 8px; border-radius: 6px; background: rgba(0,0,0,.25); }
#serveHint p { margin: 10px 0 6px 26px; font-size: 12px; color: rgba(255,255,255,.8); line-height: 1.45; }
#serveHint pre { margin: 0 0 0 26px; padding: 8px 10px; border-radius: 8px; background: rgba(0,0,0,.35); font: 12px/1.6 ui-monospace, monospace; color: #fff; position: relative; white-space: pre; }
#serveHint pre button { position: absolute; top: 6px; right: 6px; z-index: 1; height: 22px; padding: 0 8px; border-radius: 6px; border: 1px solid rgba(255,255,255,.25); background: rgba(255,255,255,.12); color: #fff; font-size: 11px; cursor: pointer; }
#serveHint pre button:hover { background: rgba(255,255,255,.22); }
#serveHint .foot { margin: 8px 0 0 26px; font-size: 11px; color: rgba(255,255,255,.75); line-height: 1.45; }
@media (prefers-reduced-motion: reduce) { #serveHint::after { animation: none; display: none; } }
/* 폰처럼 좁은 화면: 오른쪽 사이드바만 아래로 내린다 (나머지는 그대로). 판은 아래 줄 위로 열린다 */
/* 폰에서 칸을 누르면: 그 탭을 화면 가득 따로 띄운다 (두 손가락으로 확대 가능) */
#full { position: fixed; inset: 0; z-index: 75; display: none; flex-direction: column; background: var(--bg); }
#full.on { display: flex; }
#full .fh { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--line); background: var(--side); }
#full .fh .num svg { height: 26px; }
#full .fh b { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#full .fh small { color: var(--muted); font: 500 12px ui-monospace, Menlo, monospace; }
#full .fb { flex: 1; min-height: 0; overflow: auto; display: flex; align-items: center; justify-content: center; touch-action: pinch-zoom pan-x pan-y; }
#full .fb img { width: 100%; height: auto; display: block; }
#full .ff { display: flex; flex-direction: column; gap: 8px; padding: 8px 8px calc(8px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); background: var(--side); }
#full .ff .bt { display: flex; gap: 6px; }
#full .ff .mv { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
#full .ff .mv .chips { display: flex; gap: 6px; overflow-x: auto; }
#full .ff .mv .chip { flex: none; min-width: 40px; padding: 7px 10px; border-radius: 9px; font-weight: 700; color: var(--ink); background: color-mix(in srgb, var(--c) 22%, transparent); border: 1.5px solid color-mix(in srgb, var(--c) 60%, transparent); }
#full button { font: 600 13px -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--btn); border: 1px solid var(--btnLine); border-radius: 10px; padding: 10px 14px; cursor: pointer; }
#full .ff .bt button { flex: 1; padding: 10px 4px; } #full .ff button.danger { color: #f87171; }
#full .fh button { padding: 6px 11px; font-size: 16px; line-height: 1; }
@media (max-width: 640px) {
  html, body { height: 100dvh; }
  #body { flex-direction: column; }
  #view { padding: 12px 10px 24px; }
  #side { z-index: 70; width: auto; flex-direction: row; justify-content: space-around; gap: 4px; padding: 6px 6px calc(6px + env(safe-area-inset-bottom)); border-left: 0; border-top: 1px solid var(--line); }
  #side .pick { width: 52px; }
  #side .panel { position: fixed; left: 8px; right: 8px; top: auto !important; bottom: calc(72px + env(safe-area-inset-bottom)); max-height: 70vh; overflow: auto; }
  #side .panel.pcp { width: auto; }
  #side .panel .g { justify-content: center; }
  #gate { inset: 0 0 64px 0; }
  #dock { right: 0; }
  #serveHint { left: 8px; right: 8px; width: auto; bottom: calc(76px + env(safe-area-inset-bottom)); }
}
#ask { position: fixed; inset: 0; z-index: 90; background: var(--veil); display: none; align-items: center; justify-content: center; padding: 30px; }
#ask.on { display: flex; }
#ask .box { background: var(--pop); border: 1px solid var(--popLine); border-radius: 10px; padding: 18px 20px; width: min(520px, 100%); max-height: 100%; overflow: auto; }
#ask h3 { margin: 0 0 10px; font-size: 15px; }
#ask p { margin: 0 0 12px; color: var(--txt); }
#ask ul { margin: 0 0 12px; padding-left: 18px; color: var(--muted); font-size: 12.5px; }
#ask .q { margin-bottom: 14px; }
#ask .q button, #ask .foot button { display: block; width: 100%; text-align: left; padding: 9px 12px; margin-top: 6px; border-radius: 7px; border: 1px solid var(--btnLine); background: var(--btn); cursor: pointer; }
#ask .q button:hover, #ask .foot button:hover { border-color: #8b90a0; }
#ask .q button.sel { border-color: var(--strong); background: var(--hover); }
#ask .q small { display: block; color: var(--muted); font-size: 11.5px; margin-top: 2px; }
#ask .foot { display: flex; gap: 8px; }
#ask .foot button { text-align: center; margin: 0; }
#ask .foot .go { background: var(--strong); color: var(--bg); border-color: var(--strong); font-weight: 600; }
`;

const JS = `
const TOKEN = __TOKEN__, COLORS = __COLORS__;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const colorOf = (n) => COLORS[(n - 1) % COLORS.length];
// 다른 PC(cdpm serve)의 슬롯: 서버가 붙인 번호(no, 예: 1005)와 별개로 그 PC 이름(pc)과 그 PC의 번호(n)를 함께 준다
const numOf = (s) => (s && s.pc ? s.n : s ? s.no : 0);
const labelOf = (no) => String(numOf(slots.find((x) => x.no === no)) || no);
// 슬롯 번호는 슬롯 아이콘과 같은 전자시계(7세그먼트) 숫자로 그린다
const LIT = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abfgcd' };
function seg(n) {
  const w = 12, h = 20, t = 2.8, g = .35, lh = w - t - g * 2, lv = (h - t) / 2 - g * 2, q = (h - t) / 4, text = String(n);
  const S = { a: [1, w / 2, t / 2, lh], g: [1, w / 2, h / 2, lh], d: [1, w / 2, h - t / 2, lh], f: [0, t / 2, t / 2 + q, lv], b: [0, w - t / 2, t / 2 + q, lv], e: [0, t / 2, h / 2 + q, lv], c: [0, w - t / 2, h / 2 + q, lv] };
  const poly = ([hz, cx, cy, len], x) => (hz ? [[cx - len / 2, cy], [cx - len / 2 + t / 2, cy - t / 2], [cx + len / 2 - t / 2, cy - t / 2], [cx + len / 2, cy], [cx + len / 2 - t / 2, cy + t / 2], [cx - len / 2 + t / 2, cy + t / 2]] : [[cx, cy - len / 2], [cx + t / 2, cy - len / 2 + t / 2], [cx + t / 2, cy + len / 2 - t / 2], [cx, cy + len / 2], [cx - t / 2, cy + len / 2 - t / 2], [cx - t / 2, cy - len / 2 + t / 2]]).map((p) => (p[0] + x).toFixed(2) + ',' + p[1].toFixed(2)).join(' ');
  // 꺼진 세그먼트도 옅게 깔아 준다: "1"처럼 막대 두 개만 켜지는 숫자도 전자시계 숫자로 읽힌다
  let x = 0, on = '', off = '';
  for (const ch of text) { for (const k of 'abcdefg') { const pg = '<polygon points="' + poly(S[k], x) + '"/>'; if (LIT[ch].includes(k)) on += pg; else off += pg; } x += w + 3.5; }
  return '<svg viewBox="0 0 ' + (x - 3.5).toFixed(2) + ' ' + h + '" fill="currentColor"><g opacity=".32">' + off + '</g>' + on + '</svg>';
}

const q = new URLSearchParams(location.search);
let slots = [], frames = new Map(), clientId = '', reviving = false, lastSkip = '';
// cdpm observe 1 2: 주소로 걸러 보지 않는다 (걸러 두면 나중에 켠 슬롯이 안 보인다).
// 처음 한 번만, 그 밖의 켜져 있는 슬롯을 '옵저버 끔'으로 해 둔다 → 번호를 누르면 다시 보이고, 새로 켠 슬롯은 늘 보인다
let onlyFirst = new Set((q.get('slots') || '').split(',').map(Number).filter(Boolean));
if (q.has('slots')) { q.delete('slots'); history.replaceState(null, '', location.pathname + (q.size ? '?' + q : '')); }
function showOnly(list) {
  const want = new Set(list);
  for (const s of slots) if (s.running) { const k = muteKey(s); want.has(numOf(s)) ? muted.delete(k) : muted.add(k); }
  saveMuted();
}
const remember = (k, v) => { try { localStorage.setItem('cdpm-watch-' + k, v); } catch {} };
const recall = (k) => { try { return localStorage.getItem('cdpm-watch-' + k); } catch { return null; } };
// 경고 띠(Dismiss)와 경고 칩(누르면 숨김)에서 숨긴 것 (이 브라우저에 기억)
let dismissed = new Set(); try { dismissed = new Set(JSON.parse(recall('alertOff') || '[]')); } catch {}
let warnOff = new Set(); try { warnOff = new Set(JSON.parse(recall('warnOff') || '[]')); } catch {}
const warnKey = (s) => (s.foreign && s.foreign.length ? s.no + '@' + s.foreign.map((f) => f.at).join(',') : '');
const EVERY = [250, 500, 1000, 2000, 5000, 10000, 30000];
// 숨은 탭도 간격마다 찍기 (이 브라우저에 기억. 휴먼 슬롯은 켜도 숨은 탭을 찍지 않는다)
let bgAll = recall('bgAll') === '1';
let every = [Math.round(Number(q.get('every')) * 1000), Number(recall('every'))].find((x) => EVERY.includes(x)) || 1000;
// 배경 (사이드바에서 고른다). [키, 카드에 보일 짧은 이름, 선택판 이름]
const BGS = [['none', 'None', 'None'], ['dots', 'Dots', 'Dots'], ['wide', 'Wide', 'Wide dots'], ['grid', 'Grid', 'Grid'], ['fine', 'Fine', 'Fine grid'], ['cross', 'Cross', 'Crosses'], ['diag', 'Diag', 'Diagonal'], ['blue', 'Blue', 'Blueprint'], ['glow', 'Glow', 'Slot glow'], ['grain', 'Grain', 'Grain']];
let bgKind = [q.get('bg'), recall('bg')].find((x) => BGS.some((b) => b[0] === x)) || 'wide';
function applyBg(L) {
  const v = $('view');
  for (const c of [...v.classList]) if (c.startsWith('bg-')) v.classList.remove(c);
  if (bgKind !== 'none') v.classList.add('bg-' + bgKind);
  (L || []).slice(0, 3).forEach((s, i) => v.style.setProperty('--g' + (i + 1), s.color));
  $('bgVal').textContent = BGS.find((b) => b[0] === bgKind)[1];
  document.querySelectorAll('[data-bg]').forEach((b) => b.classList.toggle('on', b.dataset.bg === bgKind));
}
// 보는 PC: 'local'(이 PC) 또는 Tailscale로 연결된 다른 PC의 기기 이름 (사이드바에서 고른다)
// 폰 등 다른 기기에서 'PC이름:14900'으로 연 옵저버: 늘 입력한 그 PC를 먼저 보여 준다 (지난번에 고른 기기를 되살리지 않는다)
const REMOTE_VIEW = !/^(127\\.0\\.0\\.1|localhost)$/.test(location.hostname);
let pcSel = [q.get('pc'), REMOTE_VIEW ? '' : recall('pc')].find((x) => x && /^[a-z0-9-]{1,63}$/.test(x)) || 'local', pcs = null;
const PC_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="8.5" rx="1.2"/><path d="M6 14h4M8 11v3" stroke-linecap="round"/></svg>';
// Tailscale 상태마다: 보여 줄 말, 단추 (data-ts: login=로그인, open=Tailscale 앱 열기)
const TS_ICON = {
  ok: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.3"/><path d="m5.3 8.2 1.8 1.8 3.6-3.8"/></svg>',
  wait: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="6.3"/><path d="M8 4.8V8l2.2 1.4"/></svg>',
  out: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 2.5h-2a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/><path d="M10 5l3 3-3 3M13 8H6.5"/></svg>',
  power: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 2v5.5"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/></svg>',
  dl: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7.5M4.8 7 8 10.2 11.2 7"/><path d="M3 13.2h10"/></svg>',
};
const TS_STATE = {
  on: { dot: 'on', k: 'ok', icon: 'ok', text: 'Signed in' },
  starting: { dot: 'wait', k: 'wait', icon: 'wait', text: 'Connecting…', note: 'Tailscale is connecting to its network.' },
  needsLogin: { k: 'off', icon: 'out', text: 'Signed out', note: 'Sign in to see your other devices here.', btn: ['login', 'Sign in'] },
  needsApproval: { dot: 'wait', k: 'wait', icon: 'wait', text: 'Waiting for approval', note: 'An admin of this Tailscale network has to approve this device.', link: ['https://login.tailscale.com/admin/machines', 'Open admin console'] },
  stopped: { k: 'off', icon: 'power', text: 'Disconnected', note: 'Tailscale is signed in but turned off.', btn: ['open', 'Open Tailscale'] },
  notRunning: { k: 'off', icon: 'power', text: 'Not running', note: 'Tailscale is installed but not running.', btn: ['open', 'Open Tailscale'] },
  missing: { k: 'off', icon: 'dl', text: 'Tailscale not installed', note: 'Tailscale links your devices so you can manage their slots here.', link: ['https://tailscale.com/download', 'Install Tailscale'] },
};
// 사이드바 버튼에는 기기 이름의 앞부분만: 첫 단어(공백·-·_ 앞)를 4자까지. "Kim의"처럼 영어 뒤에 한글이 붙으면 영어만, 한글 이름은 2자까지
function shortName(n) {
  const w = String(n || '').split(/[\\s\\-_.]+/).find(Boolean) || '';
  const latin = w.match(/^[A-Za-z0-9]+/);
  if (latin && latin[0].length >= 2) return latin[0].slice(0, 4);
  return [...w].slice(0, /[가-힣]/.test(w) ? 2 : 4).join('');
}
// Tailscale에는 들어와 있지만 cdpm serve가 꺼져 있어 슬롯을 볼 수 없는 내 기기: 오른쪽 아래에 켜는 법을 알린다
// (휴대폰처럼 CDPM을 돌릴 수 없는 기기는 빼고, 닫으면 그 기기들로는 다시 띄우지 않는다)
const CAN_SERVE = /^(windows|macos)$/i;
function renderServeHint(only) {
  const el = $('serveHint'), o = pcs;
  // only: Devices 판에서 흐린 기기를 눌렀을 때 그 기기 하나만 (닫아 둔 것과 상관없이 보여 준다)
  if (!only && el.dataset.only && o && o.pcs.some((p) => p.name === el.dataset.only && !p.serve)) return;
  el.dataset.only = only || '';
  const need = o && o.tailscale === 'on' ? o.pcs.filter((p) => p.online && !p.serve && CAN_SERVE.test(p.os || '') && (!only || p.name === only)) : [];
  const key = need.map((p) => p.name).sort().join(',');
  let closed = ''; try { closed = localStorage.getItem('cdpm-watch-serveHintClosed') || ''; } catch {}
  if (!need.length || (!only && key === closed)) { el.classList.remove('on'); el.dataset.only = ''; return; }
  const many = need.length > 1;
  el.innerHTML = '<button class="x" title="Dismiss">✕</button>'
    + '<div class="h"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="6.3"/><path d="M8 4.8v3.8"/><circle cx="8" cy="11.2" r=".8" fill="currentColor" stroke="none"/></svg>'
    + (many ? 'cdpm serve is off on ' + need.length + ' PCs' : 'cdpm serve is off on ' + esc(need[0].hostName)) + '</div>'
    + (many ? '<div class="devs">' + need.map((p) => '<span>' + esc(p.hostName) + '</span>').join('') + '</div>' : '')
    + '<p>Run on ' + (many ? 'each PC' : 'that PC') + ' to see its slots here:</p>'
    + '<pre>npm i -g cdpm-mcp\\ncdpm serve<button data-copy>Copy</button></pre>';
  el.classList.add('on');
  el.querySelector('.x').onclick = () => { if (!only) { try { localStorage.setItem('cdpm-watch-serveHintClosed', key); } catch {} } el.dataset.only = ''; el.classList.remove('on'); };
  el.querySelector('[data-copy]').onclick = () => navigator.clipboard.writeText('npm i -g cdpm-mcp\\ncdpm serve').then(() => toast('Copied'), () => toast('Copy failed'));
}
function renderPc() {
  const o = pcs; if (!o) return;
  renderServeHint();
  const ts = o.tailscale === 'on', S = TS_STATE[o.tailscale] || TS_STATE.starting, cur = pcSel === 'local' ? o.local : o.pcs.find((p) => p.name === pcSel);
  $('tsDot').className = 'tsdot ' + (S.dot || '');
  $('pcVal').textContent = shortName(cur ? cur.hostName : pcSel);
  $('pcBtn').title = 'Device: ' + (cur ? cur.hostName : pcSel) + ' · Tailscale: ' + S.text;
  const row = (key, name, sub, ok) => '<button data-pc="' + esc(key) + '"' + (key === pcSel ? ' class="on"' : '') + (ok ? '' : ' disabled') + '>' + PC_ICON + '<span><b>' + esc(name) + '</b><small>' + esc(sub) + '</small></span></button>';
  const sub = (p) => (p.os ? p.os + ' · ' : '') + (!p.online ? 'offline' : !p.serve ? 'cdpm serve off' : p.old ? 'Update CDPM there' : 'cdpm serve on');
  // 상태 카드: 상태 색으로 옅게 물든 칸에 아이콘·상태·계정(한 줄 통째로, 자르지 않음)·설명·작은 버튼
  let html = '<div class="t">Tailscale</div><div class="tscard k-' + S.k + '"><div class="hd">' + TS_ICON[S.icon] + '<span><b>' + S.text + '</b>' + (o.login ? '<small>' + esc(o.login) + '</small>' : '') + '</span></div>'
    + (S.note ? '<p>' + S.note + '</p>' : '')
    + (S.btn ? '<button class="act" data-ts="' + S.btn[0] + '">' + S.btn[1] + ' →</button>' : '')
    + (S.link ? '<a class="act" href="' + S.link[0] + '" target="_blank" rel="noopener">' + S.link[1] + ' →</a>' : '') + '</div>';
  html += '<div class="t">Devices</div><div class="g">' + row('local', o.local.hostName, 'This PC · ' + o.local.os + ' · ' + o.local.slots + ' slot' + (o.local.slots === 1 ? '' : 's'), true)
    // cdpm serve가 켜진 기기만 보여 준다 (꺼진 기기·오프라인 기기는 목록에 넣지 않는다)
    // 같은 계정의 기기는 모두 보여 준다. cdpm serve가 켜진 것만 고를 수 있고, 나머지는 흐리게
    // (serve가 꺼진 PC는 눌러서 켜는 법을 볼 수 있다. 오프라인 기기는 누를 수 없다)
    // 휴대폰 등 CDPM을 못 돌리는 기기는 아예 넣지 않는다 (윈도우·맥만. serve가 켜진 기기는 무엇이든 넣는다)
    + o.pcs.filter((p) => p.serve || CAN_SERVE.test(p.os || '')).map((p) => p.serve ? row(p.name, p.hostName, sub(p), !p.old) : (p.online && CAN_SERVE.test(p.os || '')) ? '<button class="dim" data-howto="' + esc(p.name) + '">' + PC_ICON + '<span><b>' + esc(p.hostName) + '</b><small>' + esc(sub(p)) + ' · how to turn on</small></span></button>' : row(p.name, p.hostName, sub(p), false)).join('');
  // 고른 기기가 목록에 없으면(로그아웃·기기 삭제 등) 그 칸도 흐리게 남겨 두어 무엇을 보고 있었는지 알게 한다
  if (pcSel !== 'local' && !cur) html += row(pcSel, pcSel, 'not available', false);
  html += '</div>';
  html += '<div class="hint">' + (ts ? (o.pcs.some((p) => p.serve) ? 'Dimmed: <code>cdpm serve</code> off, or offline.' : 'No other device is running <code>cdpm serve</code>. Run it on a device signed in to ' + (o.login ? esc(o.login) : 'the same Tailscale account') + ' to manage its slots here.') : 'Other devices appear here once Tailscale is signed in on this PC and on them, with <code>cdpm serve</code> running there.') + '</div>';
  // 폰에서도 볼 수 있다는 안내 (폰에서 연 옵저버에는 안 넣는다)
  if (ts && !REMOTE_VIEW && o.local && o.local.node) {
    const url = esc(o.local.node) + ':' + (o.local.phone || 14900);   // 폰 주소창에 이대로 쳐도 열린다 (http:// 생략)
    html += '<div class="hint phone">' + (o.local.phone && o.local.qr ? '<i class="qr">' + o.local.qr + '</i>' : '') + '<span><b>Watch on your phone</b>'
      + (o.local.phone ? 'Tailscale on, same account.' : 'Run <code>cdpm serve</code> here, Tailscale on the phone.') + '<br><code>' + url + '</code></span></div>';
  }
  $('pcList').innerHTML = html;
  renderGate();
}
function selectPc(key) {
  if (key === pcSel) return;
  pcSel = key; pcState = key === 'local' ? 'ok' : 'connecting'; remember('pc', key);
  slots = []; frames.clear(); known = null; big = null; render(); renderPc(); tell();
}
addEventListener('click', (e) => { const b = e.target.closest('#gate [data-pc]'); if (b) selectPc(b.dataset.pc); });
// 다른 기기를 보는데 연결이 안 되면: 화면 가운데에 이유와 '이 PC로 돌아가기'
let pcState = pcSel === 'local' ? 'ok' : 'connecting';
function renderGate() {
  const g = $('gate'); if (!g) return;
  if (pcSel === 'local' || pcState === 'ok') { g.classList.remove('on'); return; }
  const cur = pcs && pcs.pcs.find((p) => p.name === pcSel), name = esc(cur ? cur.hostName : pcSel);
  const why = pcState === 'connecting' ? ['Connecting to ' + name + '…', 'Waiting for cdpm serve on that device.']
    : pcState === 'old' ? ['Update CDPM on ' + name, 'The CDPM running there is too old to show its slots here. Update it there (npm i -g cdpm-mcp) and run cdpm serve again.']
    : pcs && pcs.tailscale !== 'on' ? [name + ' is out of reach', 'Tailscale on this PC is ' + (TS_STATE[pcs.tailscale] || TS_STATE.starting).text.toLowerCase() + '. Open the Devices panel on the right to fix it.']
    : !cur ? [name + ' is not available', 'It is no longer on this Tailscale account.']
    : !cur.online ? [name + ' is offline', 'Turn the device on, or check that Tailscale is running there.']
    : !cur.serve ? ['cdpm serve is off on ' + name, 'Run cdpm serve on that device to manage its slots here.']
    : ["Can't reach " + name, 'cdpm serve is running there but did not answer. A firewall on that device may be blocking it.'];
  g.innerHTML = '<div class="box">' + (pcState === 'connecting' ? '<div class="spin"></div>' : '') + '<b>' + why[0] + '</b><p>' + why[1] + '</p><button data-pc="local">Back to this PC</button></div>';
  g.classList.add('on');
  const em = $('empty'); if (em) em.textContent = '';
}
let cols = Number(q.get('cols')) || Number(recall('cols')) || (innerWidth <= 640 ? 1 : 4), drag = null, fresh = new Set(), known = null, big = null;
// 접어 둔 슬롯 (숫자만 남고 칸은 숨는다. 접어 둔 동안은 그 슬롯의 화면을 받지 않는다)
// 관제를 끈 슬롯 (이 브라우저에 기억)
// 옵저버를 끈 슬롯. "번호@켠 시각"으로 기억해서, 슬롯을 끄고 다시 켜면 기본값(옵저버 켜짐)으로 돌아간다
const muted = new Set((recall('muted') || '').split(',').filter((x) => x.includes('@')));
const saveMuted = () => remember('muted', [...muted].join(','));
const muteKey = (s) => s.no + '@' + (s.run || '');
const isMuted = (no) => { const s = slots.find((x) => x.no === no); return !!s && s.running && muted.has(muteKey(s)); };
const skipList = () => slots.filter((s) => isMuted(s.no)).map((s) => s.no);
const listed = () => slots;
const shown = () => listed().filter((s) => !isMuted(s.no));
const liveNow = (t) => t.last && Date.now() - Date.parse(t.last.at) < 12000;
const ago = (iso) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 5 ? 'now' : s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour12: false });

async function api(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CDPM-Watch': TOKEN }, body: JSON.stringify(body) });
  return r.json();
}
let toastTimer;
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3500); }

// 탭은 늘 탭 번호 순서(서버가 정해 준 순서)로 놓는다
// 탭은 탭 번호 순. 다만 크게 본 탭은 그 슬롯 묶음 안에서 맨 위로 올린다 (칸을 꽉 차게 보려고 눌렀으니 위에서 바로 보이게).
const order = (s) => {
  const items = s.tabs.map((t, i) => ({ t, i }));
  const bi = big && !narrow() ? items.findIndex((x) => s.no + ':' + x.t.targetId === big) : -1;
  if (bi > 0) items.unshift(items.splice(bi, 1)[0]);
  return items;
};
function meta(k, t) {
  return t.last ? esc(t.last.agent) + ' ' + esc(t.last.action) + ' ' + ago(t.last.at) : '';
}
const STAR_ON = '<i class="star on" title="front tab of its window">★</i>', STAR_OFF = '<i class="star">★</i>';
// 탭을 멈추게 하는 것 (알림창·권한 요청·응답 없음): 떠 있다는 것과 그 내용만 보여 준다 (답은 브라우저 창에서)
const DIALOG_NAME = { alert: 'Alert', confirm: 'Confirm', prompt: 'Prompt', beforeunload: 'Leave this page?' };
// 크롬이 실제로 그리는 모양대로: 페이지 위쪽 가운데 하얀 창, "<주소> 내용:", 메시지, 확인·취소 (눌리지는 않는다: 답은 브라우저 창에서)
const KO = /^ko/i.test(navigator.language);
const L = KO ? { says: (h) => h + ' 내용:', ok: '확인', cancel: '취소', leaveT: '사이트에서 나가시겠습니까?', leaveM: '변경사항이 저장되지 않을 수 있습니다.', leave: '나가기' }
  : { says: (h) => h + ' says', ok: 'OK', cancel: 'Cancel', leaveT: 'Leave site?', leaveM: 'Changes you made may not be saved.', leave: 'Leave' };
function chromeDialog(t) {
  const d = t.dialog;
  let host = '';
  try { const u = new URL(t.url); host = /^https?:$/.test(u.protocol) ? u.host : ''; } catch { /* about:blank 등 */ }
  const btn = (x, primary) => '<span' + (primary ? ' class="p"' : '') + '>' + esc(x) + '</span>';
  if (d.type === 'beforeunload') return '<div class="jsdlg"><div class="ti">' + esc(L.leaveT) + '</div><div>' + esc(L.leaveM) + '</div><div class="bt">' + btn(L.leave, true) + btn(L.cancel) + '</div></div>';
  return '<div class="jsdlg">' + (host ? '<div class="ti">' + esc(L.says(host)) + '</div>' : '') + '<div class="ms">' + esc(d.message || '') + '</div>'
    + (d.type === 'prompt' ? '<div class="in">' + esc(d.defaultPrompt || '') + '</div>' : '')
    + '<div class="bt">' + btn(L.ok, true) + (d.type === 'alert' ? '' : btn(L.cancel)) + '</div></div>';
}
// 사용자 차례 손 아이콘 (그 탭에서 에이전트가 사용자를 기다리는 동안만 보인다)
const HAND = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 8V3.2a1 1 0 0 1 2 0V7.5M7.5 7V2.4a1 1 0 0 1 2 0V7.5M9.5 7.2V3.4a1 1 0 0 1 2 0v5.4c0 2.8-1.8 5-4.4 5-1.8 0-2.8-.9-3.8-2.4L1.9 9.1a1 1 0 0 1 1.6-1.2l2 2"/></svg>';
const turnIcon = (t) => '<i class="turn"' + (t.userWait ? '' : ' hidden') + '>' + HAND + '</i>';
function notice(t) {
  if (t.dialog) return chromeDialog(t);
  // 관제가 붙기 전에 뜬 알림창은 Chrome이 알려 주지 않는다 (실측). 내용을 모르므로 따로 상자를 띄우지 않는다
  return '';
}
// 칸 제목: 앞 탭 별표, 인쇄 창이면 앞에 Print
const titleHtml = (t) => (t.print ? '<i class="pr">Print</i>' : t.front ? STAR_ON : STAR_OFF) + esc(t.title || t.url);
// Chrome 권한 요청 말풍선: 슬롯에 따로 한 칸 (화면 대신 말풍선 내용)
function bubbleCell(s, b) {
  const texts = (b.texts || []).filter((x) => x !== b.title);
  // macOS는 창 제목이 "example.com의 권한 요청: 내 위치 확인"처럼 내용까지 담는다 → 제목에서 내용 부분은 떼어 한 번만 보여 준다
  const cut = b.title.lastIndexOf(': ');
  const head = cut > 0 && texts.includes(b.title.slice(cut + 2)) ? b.title.slice(0, cut) : b.title;
  // 크롬 권한 말풍선 모양: 제목, 권한 한 줄(아이콘), 크롬이 단 버튼 이름 그대로 (눌리지는 않는다)
  const buttons = (b.buttons || []).filter((x) => !/^(닫기|close)$/i.test(x));
  return '<figure class="cell print perm" style="--c:' + s.color + '" data-b="' + esc(b.key) + '"><div class="head"><span class="t"><i class="pr">Permission</i>' + esc(head) + '</span></div>'
    + '<div class="shot"><div class="pbub"><div class="ti">' + esc(head) + '</div>' + texts.map((x) => '<div class="pl"><i></i>' + esc(x) + '</div>').join('')
    + (buttons.length ? '<div class="bt">' + buttons.map((x) => '<span>' + esc(x) + '</span>').join('') + '</div>' : '') + '</div></div></figure>';
}
function cell(s, t, i) {
  const k = s.no + ':' + t.targetId, f = frames.get(k);
  return '<figure class="cell ' + (t.front && !t.print ? 'front ' : '') + (liveNow(t) ? 'live ' : '') + (big === k ? 'big ' : '') + (fresh.has(k) ? 'fresh' : '') + (t.print ? ' print' : '') + '" draggable="' + (t.print ? 'false' : 'true') + '" style="--c:' + s.color + '" data-k="' + k + '"><div class="head"><span class="t" title="' + esc(t.url) + '">' + titleHtml(t) + '</span><b>' + (t.print ? '' : t.id || '#' + (i + 1)) + '</b><span class="m">' + meta(k, t) + '</span><i class="lamp"></i>' + (t.print ? '' : '<button class="x" title="Close tab" aria-label="Close tab">×</button>') + '</div><div class="shot">' + (f ? '<img src="data:image/jpeg;base64,' + f + '" alt="">' : '…') + '<div class="notice">' + notice(t) + '</div>' + turnIcon(t) + '</div></figure>';
}
// 브라우저 로고: 각 브라우저 설치 폴더의 공식 로고(VisualElements/Logo.png)를 48px로 줄여 넣었다 (크롬·엣지·크로미움·브레이브: 슬롯 색 테마가 적용되는 브라우저)
const LOGOS = {"chrome": "data:image/png;base64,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", "edge": "data:image/png;base64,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", "chromium": "data:image/png;base64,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", "brave": "data:image/png;base64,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"};
const FLAG_ICON = {
  pc: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="8.5" rx="1.2"/><path d="M6 14h4M8 11v3" stroke-linecap="round"/></svg>',
  headless: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="8" cy="8" r="1.8"/><path d="M2.5 13.5 13.5 2.5"/></svg>',
  incognito: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M3 7.2 4.4 3.3a1 1 0 0 1 1.2-.6L8 3.4l2.4-.7a1 1 0 0 1 1.2.6L13 7.2z"/><rect x="1.5" y="7.2" width="13" height="1.4" rx=".7"/><circle cx="5" cy="11.4" r="2" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11" cy="11.4" r="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7 11.2h2" stroke="currentColor" stroke-width="1.2"/></svg>',
  proxy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></svg>',
  off: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 2v5"/><path d="M4.4 4.6a5 5 0 1 0 7.2 0"/></svg>',
  warn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.8"/><circle cx="8" cy="11.2" r=".55" fill="currentColor"/></svg>',
  human: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="5" r="2.6"/><path d="M3 14c.6-3 2.6-4.5 5-4.5s4.4 1.5 5 4.5"/></svg>',
};
const BROWSER_NAME = { chrome: 'Chrome', edge: 'Edge', chromium: 'Chromium', brave: 'Brave' };
const logo = (b) => '<img alt="" src="' + (LOGOS[b] || LOGOS.chrome) + '">';
function ghead(s) {
  const b = s.browser || 'chrome';
  // 경고(다른 자동화 프로그램이 붙음)는 늘 맨 위. 누르면 이 브라우저에서 숨긴다 (새로 또 붙으면 다시 나온다)
  const wk = warnKey(s);
  const flags = [...(wk && !warnOff.has(wk) ? [['warn', FLAG_ICON.warn, 'Warning']] : []), ['browser', logo(b), BROWSER_NAME[b] || b], ...(s.running ? [] : [['off', FLAG_ICON.off, 'off']]), ...(s.headless ? [['headless', FLAG_ICON.headless, 'headless']] : []), ...(s.incognito ? [['incognito', FLAG_ICON.incognito, 'incognito']] : []), ...(s.proxy ? [['proxy', FLAG_ICON.proxy, 'proxy']] : []), ...(s.human ? [['human', FLAG_ICON.human, 'human']] : [])];
  return '<div class="ghead" data-s="' + s.no + '"><span class="num" style="--c:' + s.color + '" title="slot ' + labelOf(s.no) + (s.running ? ' · ' + s.tabs.length + ' tabs' : ' · off') + '">' + seg(numOf(s)) + '</span>' + flags.map(([k, ic, t]) => '<span class="fl ' + k + '"' + (k === 'warn' ? ' data-unwarn="' + esc(wk) + '" title="Another automation tool attached to this slot. Click to hide."' : '') + '>' + ic + t + '</span>').join('') + (s.paused ? '<span class="tag">PAUSED</span>' : '') + '</div>';
}
// 칸 구성 (이게 같으면 칸을 다시 만들지 않는다)
let drawnSig = '';
const layoutSig = () => JSON.stringify([cols, big, [...muted], slots.map((s) => [s.no, s.running, !!s.paused, !!s.headless, !!s.incognito, !!s.proxy, !!s.human, (s.foreign || []).length, s.browser || '', s.tabs.map((t) => t.targetId), (s.bubbles || []).map((b) => b.key + (b.texts ? '+' : ''))])]);
function patchCells() {
  for (const s of slots) for (const t of s.tabs) {
    const k = s.no + ':' + t.targetId, el = document.querySelector('.cell[data-k="' + k + '"]');
    if (!el) continue;
    const tt = el.querySelector('.t'), html = titleHtml(t);
    if (tt.innerHTML !== html) tt.innerHTML = html;
    if (tt.title !== t.url) tt.title = t.url;
    const m = el.querySelector('.m'), mh = meta(k, t);
    if (m.innerHTML !== mh) m.innerHTML = mh;
    const nt = el.querySelector('.notice'), nh = notice(t);
    if (nt && nt.dataset.h !== nh) { nt.dataset.h = nh; nt.innerHTML = nh; }
    const tw = el.querySelector('.turn');
    if (tw) tw.hidden = !t.userWait;
    el.classList.toggle('live', !!liveNow(t));
  }
}
function render() {
  drawnSig = layoutSig();
  // 모든 묶음이 같은 칸 수와 같은 여백 폭을 쓴다 → 칸 크기가 전부 같다
  const L = listed();
  const most = shown().reduce((a, s) => Math.max(a, s.tabs.length), 0);
  const n = cols || Math.max(1, Math.ceil(Math.sqrt(most)));
  const digits = L.reduce((a, s) => Math.max(a, String(numOf(s)).length), 1);
  // 번호 칸 폭: 번호 자릿수와 아래 표시 글자(아이콘 + Chrome·incognito 등)가 다 들어가게
  const gw = Math.max(78, Math.round((digits * 12 + (digits - 1) * 3.5) / 20 * 44));
  $('view').innerHTML = L.map((s) => '<div class="group ' + (isMuted(s.no) ? 'muted ' : '') + (s.running ? '' : 'off') + '" data-s="' + s.no + '" style="--c:' + s.color + ';--gw:' + gw + 'px">' + ghead(s) + '<div class="grid" style="--n:' + n + '">' + (isMuted(s.no) ? '<div class="muted-note">Observer is off for this slot. Right-click the number to turn it back on.</div>' : (order(s).map((x) => cell(s, x.t, x.i)).join('') + (s.bubbles || []).map((b) => bubbleCell(s, b)).join('')) || '<div class="empty">' + (s.running ? 'No tabs. Drop a tab here to move it to this slot.' : 'Slot is off.') + '</div>') + '</div></div>').join('') || '<div id="empty">' + (pcSel === 'local' ? 'No slots to show. Launch a slot and it appears here.' : pcState === 'ok' ? 'No slots running on ' + esc((pcs && (pcs.pcs.find((p) => p.name === pcSel) || {}).hostName) || pcSel) + '.' : '') + '</div>';
  document.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', Number(b.dataset.c) === cols));
  document.querySelectorAll('[data-e]').forEach((b) => b.classList.toggle('on', Number(b.dataset.e) === every));
  { const g = $('bgAll'); if (g) { g.classList.toggle('on', bgAll); g.setAttribute('aria-checked', String(bgAll)); } }
  applyBg(L);
  $('colsVal').textContent = cols; $('everyVal').textContent = every < 1000 ? '.' + String(every / 1000).split('.')[1] + 's' : every / 1000 + 's';
  fresh.clear();
  if (measure()) tell();   // 칸 수나 보는 슬롯이 바뀌어 칸 크기가 달라졌으면 알린다
}
// 칸이 화면에서 실제로 차지하는 폭(실제 픽셀)을 같이 알린다 → 서버가 그 크기에 맞는 그림을 받는다
let tileW = 0, viewW = 0;
function measure() {
  const el = document.querySelector('.cell:not(.big) .shot'), dpr = window.devicePixelRatio || 1;
  const w = el ? Math.round(el.clientWidth * dpr) : tileW, bw = Math.round($('view').clientWidth * dpr);
  // 몇 픽셀 달라진 정도로는 다시 알리지 않는다
  if (Math.abs(w - tileW) < 40 && Math.abs(bw - viewW) < 40) return false;
  tileW = w; viewW = bw; return true;
}
const tell = () => { measure(); return clientId && api('/api/view', { id: clientId, pc: pcSel, skip: skipList(), focus: big, idle: document.hidden, w: tileW, bw: viewW, every, bgAll }); };
let resizeTimer; addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (measure()) tell(); }, 300); });
// 관제 화면이 다른 탭·창 뒤로 가려지면 화면 받기를 쉬게 한다 (안 보는 동안 Chrome에 일을 시키지 않는다)
document.addEventListener('visibilitychange', () => tell());

// 다른 자동화 프로그램이 슬롯에 붙었다는 경고 (빨간 띠). 닫으면 그 건만 이 브라우저에서 다시 안 보인다 (다시 켜면 슬롯 기록에서 사라진다)
function agoText(at) { const s = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 1000)); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago'; }
function renderAlert() {
  const items = [];
  for (const s of slots) for (const f of s.foreign || []) { const k = s.no + '@' + f.at; if (!dismissed.has(k)) items.push([k, s, f]); }
  if (!items.length) { $('alert').innerHTML = ''; return; }
  const keys = esc(items.map((x) => x[0]).join(' '));
  const tail = ' Stealth may be off and downloads may not open until restart.';
  // 한 슬롯이면 그 슬롯만, 여러 슬롯이면 한 줄로 묶어 나열한다 (띠가 여러 줄 쌓이지 않게)
  const slotsHit = [...new Set(items.map((x) => x[1].no))];
  // 슬롯 ← 붙은 프로그램 (언제)
  const head = '<b>Other automation tool attached:</b> ' + slotsHit.map((no) => '<b>Slot ' + esc(labelOf(no)) + '</b> ← ' + items.filter((x) => x[1].no === no).map((x) => esc(x[2].name)).join(', ') + ' (' + agoText(items.filter((x) => x[1].no === no).pop()[2].at) + ')').join(' · ') + '.';
  $('alert').innerHTML = '<div class="al">' + FLAG_ICON.warn + '<span class="tx">' + head + tail + '</span><button data-dismiss="' + keys + '">Dismiss</button></div>';
}
document.addEventListener('click', (e) => { const w = e.target.closest('[data-unwarn]'); if (w) { e.stopPropagation(); warnOff.add(w.dataset.unwarn); remember('warnOff', JSON.stringify([...warnOff].slice(-50))); render(); return; } }, true);
document.addEventListener('click', (e) => { const b = e.target.closest('[data-dismiss]'); if (!b) return; for (const k of b.dataset.dismiss.split(' ')) dismissed.add(k); remember('alertOff', JSON.stringify([...dismissed].slice(-50))); renderAlert(); });

// ── 서버에서 오는 것 ──
let es;
function connect() {
  es = new EventSource('/events?token=' + TOKEN);
  es.addEventListener('hello', (e) => { clientId = JSON.parse(e.data).id; $('state').textContent = ''; tell(); });
  es.addEventListener('state', (e) => {
    slots = JSON.parse(e.data);
    renderAlert();
    // 폰에서 크게 띄운 탭: 닫혔으면 닫고, 제목이 바뀌었으면 고친다
    if ($('full').classList.contains('on')) { const fk = $('full').dataset.k, fno = Number(fk.split(':')[0]), ft = (slots.find((x) => x.no === fno) || { tabs: [] }).tabs.find((x) => fno + ':' + x.targetId === fk); if (!ft) closeFull(); else { const tb = $('full').querySelector('.fh b'); if (tb) tb.textContent = ft.title || ft.url || 'New tab'; } }
    // 꺼졌거나 다시 켜진 슬롯의 '옵저버 끔'은 버린다 (다시 켜면 기본값: 보임)
    const live = new Set(slots.filter((s) => s.running).map(muteKey));
    let pruned = false;
    for (const k of [...muted]) if (!live.has(k) && slots.some((s) => s.no === Number(k.split('@')[0]))) { muted.delete(k); pruned = true; }
    if (pruned) saveMuted();
    if (onlyFirst.size && slots.some((s) => s.running)) { showOnly([...onlyFirst]); onlyFirst = new Set(); }
    // 서버에 알린 '안 볼 슬롯'이 바뀌었으면 다시 알린다 (처음 열었을 때 꺼 둔 슬롯에 붙지 않게)
    const sk = skipList().join(',');
    if (sk !== lastSkip) { lastSkip = sk; tell(); }
    const now = new Set(slots.flatMap((s) => s.tabs.map((t) => s.no + ':' + t.targetId)));
    if (known) for (const k of now) if (!known.has(k)) fresh.add(k);   // 새로 열린 탭은 칸이 생길 때 한 번 튄다
    known = now;
    for (const k of frames.keys()) if (!now.has(k)) frames.delete(k);
    // 끄는 중에는 칸을 다시 만들지 않는다 (끌던 칸이 사라져 놓기가 꼬이지 않게). 놓거나 그만두면 그때 다시 그린다
    if (drag || (!fresh.size && layoutSig() === drawnSig)) { patchCells(); if (drag) laterRender = true; } else render();
  });
  // Claude가 바꾼 것 (cdpm observe --device … --cols … --interval … --bg …): 사이드바에서 고른 것처럼 바꾸고 기억한다
  es.addEventListener('control', (e) => {
    const d = JSON.parse(e.data), done = [];
    if (d.pc) { selectPc(d.pc); done.push('device'); }
    if (d.cols) { cols = d.cols; remember('cols', String(cols)); done.push('tiles per row'); }
    if (d.every) { every = d.every; remember('every', String(every)); done.push('interval'); }
    if (d.bg) { bgKind = d.bg; remember('bg', bgKind); done.push('background'); }
    if (Array.isArray(d.slots) && d.slots.length) { showOnly(d.slots); done.push('slots'); }
    render(); renderPc(); tell();
    if (done.length) toast('Claude changed the ' + done.join(', '));
  });
  es.addEventListener('pcs', (e) => {
    pcs = JSON.parse(e.data);
    renderPc();
  });
  es.addEventListener('pcstate', (e) => { const d = JSON.parse(e.data); if (d.pc === pcSel) { pcState = d.state; renderGate(); } });
  es.addEventListener('frame', (e) => {
    const f = JSON.parse(e.data), k = f.slot + ':' + f.id;
    frames.set(k, f.data);
    if ($('full').dataset.k === k && $('full').classList.contains('on')) { const fi = $('full').querySelector('.fb img'); if (fi) fi.src = 'data:image/jpeg;base64,' + f.data; else openFull(k); }
    const el = document.querySelector('.cell[data-k="' + k + '"] .shot');
    // 첫 화면이면 '…' 글자만 지우고 그림을 안내(.notice) 앞에 넣는다 (안내는 남긴다)
    if (el) { let img = el.querySelector('img'); if (!img) { for (const n of [...el.childNodes]) if (n.nodeType === 3) n.remove(); img = el.insertBefore(document.createElement('img'), el.firstChild); } img.src = 'data:image/jpeg;base64,' + f.data; }
  });
  es.onerror = () => {
    $('state').textContent = 'reconnecting…';
    // 서버가 다시 켜지면 표가 바뀌어 이 페이지의 접속은 거절된다(연결이 닫힘). 서버가 살아 있으면 새로고침해 새 표를 받는다.
    // 그냥 두면 마지막으로 받은 화면(이미 닫힌 탭 등)에 멈춰 있다.
    if (es.readyState === EventSource.CLOSED && !reviving) {
      reviving = true;
      const check = () => fetch('/ping', { cache: 'no-store' }).then((r) => (r.ok ? location.reload() : setTimeout(check, 3000)), () => setTimeout(check, 3000));
      setTimeout(check, 1000);
    }
  };
}
// 그림이 들어올 때마다 그 창의 모양을 보고 채울지(비슷함) 전체를 넣을지(많이 다름) 정한다
$('view').addEventListener('load', (e) => { const i = e.target; if (i.tagName !== 'IMG' || !i.naturalHeight) return; const r = i.naturalWidth / i.naturalHeight / (16 / 9); i.classList.toggle('fit', r < 0.85); }, true);
// 2초마다 칸 머리의 작은 글(누가 언제 조작했는지)만 새로 쓴다
setInterval(() => {
  for (const s of slots) for (const t of s.tabs) { const k = s.no + ':' + t.targetId, el = document.querySelector('.cell[data-k="' + k + '"]'); if (el) { el.querySelector('.m').innerHTML = meta(k, t); el.classList.toggle('live', !!liveNow(t)); } }
}, 2000);

// ── 한 줄 칸 수 (패널 맨 위) ──
// 한 줄 칸 수 (고른 값은 이 브라우저에 기억), 밝은/어두운 테마
const closePanels = () => document.querySelectorAll('#side .panel.on, #side .pick.open').forEach((x) => x.classList.remove('on', 'open'));
addEventListener('mousedown', (e) => { if (!e.target.closest('#side')) closePanels(); });
$('side').onclick = (e) => {
  const pk = e.target.closest('[data-pick]');
  if (pk) { const p = document.querySelector('#side .panel[data-panel="' + pk.dataset.pick + '"]'), was = p.classList.contains('on'); closePanels(); if (!was) { p.classList.add('on'); pk.classList.add('open'); } return; }
  if (e.target.closest('[data-c],[data-e],[data-bg],[data-pc]')) setTimeout(closePanels, 120);
  const tsb = e.target.closest('[data-ts]');
  if (tsb) {
    // 로그인 주소는 서버가 받아 오므로, 팝업이 막히지 않게 빈 탭을 먼저 연다
    const action = tsb.dataset.ts, label = tsb.textContent;
    const w = action === 'login' ? window.open('about:blank', '_blank') : null; tsb.disabled = true; if (action === 'login') tsb.textContent = 'Opening sign-in…';
    if (action === 'open') { w?.close(); tsb.disabled = true; return void api('/api/tailscale', { action }).then((r) => toast(r.message || (r.ok ? 'Opened Tailscale' : 'Failed')), () => toast('Failed')).finally(() => { tsb.disabled = false; }); }
    api('/api/tailscale', { action: 'login' }).then((r) => {
      if (r.ok && r.url) { if (w) w.location = r.url; else location.href = r.url; toast(r.preview ? 'Preview: this would open the Tailscale sign-in page' : 'Finish signing in on the Tailscale page'); }
      else { w?.close(); toast(r.message || (r.done ? 'Signed in' : 'Sign-in failed')); }
    }, () => { w?.close(); toast('Sign-in failed'); }).finally(() => { tsb.disabled = false; tsb.textContent = label; });
    return;
  }
  const how = e.target.closest('[data-howto]');
  if (how) { renderServeHint(how.dataset.howto); return; }
  const pcb = e.target.closest('[data-pc]');
  if (pcb && !pcb.disabled) selectPc(pcb.dataset.pc);
  const bgb = e.target.closest('[data-bg]');
  if (bgb) { bgKind = bgb.dataset.bg; remember('bg', bgKind); applyBg(); }
  const c = e.target.closest('[data-c]');
  if (c) { cols = Number(c.dataset.c); remember('cols', String(cols)); render(); }
  // 화면 받는 간격: 길게 하면 Chrome·관제 서버가 덜 바쁘다 (크게 보는 칸은 그대로 빠르게)
  const ev = e.target.closest('[data-e]');
  if (ev) { every = Number(ev.dataset.e); remember('every', String(every)); tell(); render(); }
  if (e.target.closest('#bgAll')) { bgAll = !bgAll; remember('bgAll', bgAll ? '1' : '0'); $('bgAll').classList.toggle('on', bgAll); $('bgAll').setAttribute('aria-checked', String(bgAll)); tell(); }
  if (e.target.closest('#theme')) { const light = !document.body.classList.contains('light'); document.body.classList.toggle('light', light); remember('theme', light ? 'light' : 'dark'); themeLabel(); }
};
document.body.classList.toggle('light', recall('theme') === 'light');
// 테마 버튼 아래 글자: 지금 테마
function themeLabel() { $('themeVal').textContent = document.body.classList.contains('light') ? 'Light' : 'Dark'; }
themeLabel();
// 슬롯 숫자를 누르면 그 슬롯을 접고 편다
// 슬롯 옵저버 끄기·켜기 (슬롯 번호를 누르거나 오른쪽 클릭 메뉴로). 예전의 '접기'를 합쳤다
function toggleObserve(no) {
  const s = slots.find((x) => x.no === no); if (!s || !s.running) return;
  const k = muteKey(s);
  muted.has(k) ? muted.delete(k) : muted.add(k);
  saveMuted(); tell(); render();
}

// ── 크게 보기: 칸을 누르면 그 자리에서 한 줄을 다 차지하고, 그 탭만 빠르고 크게 받는다 ──
const narrow = () => matchMedia('(max-width: 640px)').matches;
// 폰: 칸 순서는 그대로 두고 그 탭만 화면 가득 띄운다. 뒤로 가기(안드로이드)로도 닫힌다
function openFull(k) {
  const no = Number(k.split(':')[0]), id = k.slice(k.indexOf(':') + 1), s = slots.find((x) => x.no === no), t = s && s.tabs.find((x) => x.targetId === id);
  if (!t) return closeFull();
  const el = $('full');
  if (!el.classList.contains('on')) { el.classList.add('on'); try { history.pushState({ full: 1 }, ''); } catch {} }
  el.dataset.k = k;
  el.innerHTML = '<div class="fh"><span class="num" style="--c:' + s.color + '">' + seg(numOf(s)) + '</span><b>' + esc(t.title || t.url || 'New tab') + '</b><small>' + esc((t.id || '').replace(/[[\]]/g, '')) + '</small><button data-f="x" title="Close">✕</button></div>'
    + '<div class="fb">' + (frames.has(k) ? '<img src="data:image/jpeg;base64,' + frames.get(k) + '">' : '<span class="empty">…</span>') + '</div>'
    + fullActs(s, t, no);
}
// 크게 본 탭의 조작: PC에서 칸 오른쪽 클릭 메뉴와 같은 것 (앞으로·새로고침·주소 복사·다른 슬롯으로 옮기기·닫기)
function fullActs(s, t, no) {
  const others = slots.filter((x) => x.no !== no && x.running);
  return '<div class="ff">'
    + (others.length ? '<div class="mv"><span>Move to</span><div class="chips">' + chips('move', 'Move to', others) + '</div></div>' : '')
    + '<div class="bt">' + (s.headless ? '' : '<button data-f="front">Front</button>') + '<button data-f="reload">Reload</button><button data-f="copy">Copy URL</button><button data-f="close" class="danger">Close tab</button></div></div>';
}
function closeFull(fromBack) {
  const el = $('full'); if (!el.classList.contains('on')) return;
  el.classList.remove('on'); el.innerHTML = ''; big = null; tell();
  if (!fromBack) { try { if (history.state && history.state.full) history.back(); } catch {} }
}
addEventListener('popstate', () => closeFull(true));
$('full').addEventListener('click', (e) => {
  const k = $('full').dataset.k, no = Number(k.split(':')[0]), id = k.slice(k.indexOf(':') + 1);
  const mv = e.target.closest('[data-a="move"]'); if (mv) return void move(k, Number(mv.dataset.s));
  const b = e.target.closest('[data-f]');
  // 크게 띄운 화면을 다시 누르면 줄어든다 (원래 목록으로)
  if (!b) { if (e.target.closest('.fb')) closeFull(); return; }
  if (b.dataset.f === 'x') return closeFull();
  if (b.dataset.f === 'copy') { const t = (slots.find((x) => x.no === no) || { tabs: [] }).tabs.find((x) => x.targetId === id); return void navigator.clipboard.writeText(t ? t.url : '').then(() => toast('URL copied'), () => toast('Copy failed')); }
  api('/api/tab', { slot: Number(k.split(':')[0]), targetId: k.slice(k.indexOf(':') + 1), action: b.dataset.f }).then((r) => { if (!r.ok) toast(r.message || 'Failed'); else if (b.dataset.f === 'close') closeFull(); });
});
function zoom(k) {
  if (narrow()) { big = k; tell(); return openFull(k); }
  big = big === k ? null : k; tell(); render(); if (big) document.querySelector('.cell.big')?.scrollIntoView({ block: 'nearest' }); }
$('view').addEventListener('click', (e) => {
  const x = e.target.closest('.cell .x'); if (x) { e.stopPropagation(); const c = x.closest('.cell'), k = c.dataset.k; c.classList.add('busy'); return void api('/api/tab', { slot: Number(k.split(':')[0]), targetId: k.slice(k.indexOf(':') + 1), action: 'close' }).then((r) => { if (!r.ok) { c.classList.remove('busy'); toast(r.message || 'Failed'); } }, () => c.classList.remove('busy')); } const num = e.target.closest('.ghead .num'); if (num) return toggleObserve(Number(num.closest('.ghead').dataset.s)); const t = e.target.closest('.cell'); if (t?.dataset.k) zoom(t.dataset.k); });

// ── 다른 슬롯으로 넘기기 ──
function dialog(title, text, notes, questions, buttons) {
  return new Promise((resolve) => {
    const answers = {};
    const box = $('ask').querySelector('.box');
    box.innerHTML = '<h3>' + esc(title) + '</h3>' + (text ? '<p>' + esc(text) + '</p>' : '')
      + (questions || []).map((qu) => '<div class="q" data-q="' + qu.id + '"><p>' + esc(qu.text) + '</p>' + qu.options.map((o) => '<button data-v="' + o.value + '">' + esc(o.label) + (o.hint ? '<small>' + esc(o.hint) + '</small>' : '') + '</button>').join('') + '</div>').join('')
      + (notes?.length ? '<ul>' + notes.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '')
      + '<div class="foot">' + buttons.map((b, i) => '<button data-b="' + b.value + '" class="' + (b.primary ? 'go' : '') + '">' + esc(b.label) + '</button>').join('') + '</div>';
    $('ask').classList.add('on');
    box.onclick = (e) => {
      const v = e.target.closest('[data-v]'), b = e.target.closest('[data-b]');
      if (v) { const id = v.closest('.q').dataset.q; answers[id] = v.dataset.v; v.closest('.q').querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === v)); if (v.dataset.v === 'no') { $('ask').classList.remove('on'); resolve(null); } }
      if (b) { if (b.dataset.b === 'go' && (questions || []).some((qu) => !answers[qu.id])) return toast('Choose an option first'); $('ask').classList.remove('on'); resolve(b.dataset.b === 'cancel' ? null : { button: b.dataset.b, answers }); }
    };
  });
}
// 탭을 다른 슬롯으로 넘긴다: 받는 슬롯에 같은 주소를 열고 원래 탭을 닫는다. 쿠키·로그인은 넘기지 않는다 (받는 슬롯이 가진 상태 그대로).
async function move(k, to) {
  const from = Number(k.split(':')[0]), targetId = k.slice(k.indexOf(':') + 1);
  if (from === to) return;
  const el = document.querySelector('.cell[data-k="' + k + '"]'); el?.classList.add('busy');
  try {
    const r = await api('/api/move', { from, targetId, to });
    if (r.status !== 'moved') return dialog('Not moved', r.message, r.notes, null, [{ value: 'cancel', label: 'OK', primary: true }]);
    toast(r.message);
    // 액티비티 기록은 서버가 짧게 남긴다 (여기서 긴 안내를 또 쌓지 않는다)
  } finally { el?.classList.remove('busy'); }
}

$('view').addEventListener('dragstart', (e) => { const t = e.target.closest('.cell'); if (!t) return; drag = t.dataset.k; t.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag); openDock(); });
// 아래 슬롯 막대: 켜져 있고 이 관제 화면에서 보고 있는(옵저버를 끄지 않은) 슬롯만. 끈 슬롯·옵저버를 끈 슬롯은 안 나온다
function openDock() {
  const from = Number(drag.split(':')[0]);
  const list = shown().filter((s) => s.running);
  $('dock').innerHTML = list.map((s) => '<div class="slot ' + (s.no === from ? 'from' : '') + '" data-s="' + s.no + '" style="--c:' + s.color + '"><span style="color:' + s.color + '">' + seg(numOf(s)) + '</span><span class="lbl">' + (s.no === from ? 'from' : '') + '</span></div>').join('');
  $('dock').classList.toggle('on', list.length > 1);
}
function closeDock() { $('dock').classList.remove('on'); }
// 놓일 자리 미리보기: 끌고 있는 칸을 본뜬 반투명 칸을 받을 슬롯 칸들의 맨 끝에 하나만 둔다
let ghostAt = null, laterRender = false;
const afterDrag = () => { if (laterRender) { laterRender = false; render(); } };
function clearGhost() {
  document.querySelectorAll('.cell.ghost:not(.landing)').forEach((el) => el.remove());
  document.querySelectorAll('.empty.hide').forEach((el) => el.classList.remove('hide'));
  document.querySelectorAll('#dock .slot.over').forEach((el) => { el.classList.remove('over'); el.querySelector('.lbl').textContent = ''; });
  ghostAt = null;
}
function showGhost(z) {
  if (ghostAt === z && z.isConnected && z.querySelector('.cell.ghost')) return;
  clearGhost();
  const grid = z.querySelector('.grid'), src = document.querySelector('.cell[data-k="' + drag + '"]');
  if (!grid || !src) return;
  const g = src.cloneNode(true);
  g.className = 'cell ghost';
  g.removeAttribute('data-k'); g.removeAttribute('draggable');
  g.style.setProperty('--c', getComputedStyle(z).getPropertyValue('--c'));
  // 머리: "+ 제목 · slot N" (어느 슬롯에 무엇이 생기는지)
  const no = Number(z.dataset.s), head = g.querySelector('.head b'); if (head) head.textContent = 'slot ' + labelOf(no);
  const d = $('dock').querySelector('.slot[data-s="' + no + '"]'); if (d) { d.classList.add('over'); d.querySelector('.lbl').textContent = 'drop'; }
  grid.querySelector('.empty')?.classList.add('hide');
  grid.append(g);
  ghostAt = z;
}
addEventListener('dragend', () => { drag = null; closeDock(); clearGhost(); document.querySelectorAll('.dragging').forEach((el) => el.classList.remove('dragging')); afterDrag(); });
// 관제 화면 밖에 놓거나 다른 것을 놓아도 끌던 상태를 지운다
addEventListener('drop', () => { if (drag) setTimeout(() => { drag = null; closeDock(); clearGhost(); afterDrag(); }, 0); });
const zoneOf = (e) => {
  const d = e.target.closest?.('#dock .slot'); if (d) return document.querySelector('#view .group[data-s="' + d.dataset.s + '"]') || d;
  const g = e.target.closest?.('.group'); if (g) return g;
  if (e.target.closest?.('#view, #dock')) return ghostAt;   // 틈: 바로 전 목표 유지
  return null;
};
const slotOfZone = (z) => Number(z?.dataset.s);
for (const root of [$('view'), $('dock')]) {
  root.addEventListener('dragover', (e) => {
    if (!drag) return;
    const z = zoneOf(e), no = slotOfZone(z);
    if (!z || no === Number(drag.split(':')[0]) || z.classList.contains('off')) return clearGhost();
    e.preventDefault();
    if (z.classList.contains('group')) showGhost(z);
    else if (ghostAt !== z) { clearGhost(); z.classList.add('over'); z.querySelector('.lbl').textContent = 'drop'; ghostAt = z; }   // 화면에 없는(접힌) 슬롯: 막대 번호만 표시
  });
  root.addEventListener('drop', async (e) => {
    const z = zoneOf(e); if (!z || !drag || !e.dataTransfer?.types.includes('text/plain') || e.dataTransfer.getData('text/plain') !== drag) return;
    const no = slotOfZone(z); if (!no || no === Number(drag.split(':')[0])) return;
    e.preventDefault();
    const k = drag; drag = null; closeDock();
    // 옮기는 동안 미리보기 칸을 그 자리에 남겨 둔다 (진짜 칸이 생기면 지운다)
    const g = document.querySelector('#view .group[data-s="' + no + '"] .cell.ghost'); g?.classList.add('landing'); ghostAt = null;
    try { await move(k, no); } finally { g?.remove(); document.querySelectorAll('.empty.hide').forEach((el) => el.classList.remove('hide')); afterDrag(); }
  });
}

// ── 오른쪽 버튼 메뉴 ──
function openMenu(html, e, onPick) {
  const m = $('menu'); m.innerHTML = html; m.classList.add('on');
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(e.clientX, innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(4, Math.min(e.clientY, innerHeight - r.height - 8)) + 'px';
  m.onclick = (ev) => { const b = ev.target.closest('button'); if (!b) return; m.classList.remove('on'); onPick(b.dataset); };
}
async function act(path, body) { const r = await api(path, body); toast(r.message || (r.ok ? 'Done' : 'Failed')); }
// 탭을 다른 슬롯으로 넘긴다 (받는 슬롯에 주소를 열고 원래 탭은 닫는다)
const SEND = [['move', 'Move to']];
const chips = (a, label, list) => list.map((x) => '<button class="chip" data-a="' + a + '" data-s="' + x.no + '" style="--c:' + x.color + '" title="' + label + ' slot ' + labelOf(x.no) + '">' + labelOf(x.no) + '</button>').join('');
$('view').addEventListener('contextmenu', (e) => {
  const head = e.target.closest('.ghead'); if (head) { e.preventDefault(); return slotMenu(Number(head.dataset.s), e); }
  const el = e.target.closest('.cell'); if (!el) return;
  e.preventDefault();
  if (el.classList.contains('print')) return;   // 인쇄 창 칸에는 탭 메뉴가 없다
  const k = el.dataset.k, no = Number(k.split(':')[0]), id = k.slice(k.indexOf(':') + 1), s = slots.find((x) => x.no === no), t = s.tabs.find((x) => x.targetId === id);
  const others = slots.filter((x) => x.no !== no && x.running);
  openMenu('<div class="h">slot ' + esc(labelOf(no)) + ' · ' + esc(t.id || '') + ' · ' + esc(t.title || t.url) + '</div>'
    + (s.headless ? '' : '<button data-a="front">Bring to front in its window</button>') + '<button data-a="reload">Reload</button><button data-a="copy">Copy URL</button>'
    // 슬롯으로 보내는 동작은 종류마다 한 줄뿐이다. 슬롯이 몇 개 없으면 그 줄에 번호를 바로 늘어놓고,
    // 많으면 줄을 눌렀을 때 번호 고르는 판이 따로 뜬다 (슬롯이 99개여도 이 메뉴는 세 줄 그대로다).
    + (others.length ? '<hr>' + SEND.map(([a, label]) => others.length <= 6 ? '<div class="row"><span>' + label + '</span><div class="chips">' + chips(a, label, others) + '</div></div>' : '<button data-a="pick" data-k="' + a + '">' + label + '<span class="more">›</span></button>').join('') : '')
    + '<hr><button data-a="close" class="danger">Close tab</button>', e, pick);
  function pick(d) {
    if (d.a === 'pick') { const [, label] = SEND.find((x) => x[0] === d.k); return void setTimeout(() => openMenu('<div class="h">' + label + ' · ' + esc(t.title || t.url) + '</div><div class="chips grid">' + chips(d.k, label, others) + '</div>', e, pick)); }
    if (d.a === 'copy') return navigator.clipboard.writeText(t.url).then(() => toast('URL copied'), () => toast('Copy failed'));
    if (d.a === 'move') return move(k, Number(d.s));
    act('/api/tab', { slot: no, targetId: id, action: d.a });
  }
});
function slotMenu(no, e) {
  const s = slots.find((x) => x.no === no); if (!s || !s.running) return;   // 꺼진 슬롯에는 메뉴가 없다 (빈 메뉴를 띄우지 않는다)
  e.stopPropagation?.();
  openMenu('<div class="h">slot ' + esc(labelOf(no)) + '</div>' + (s.running ? '<button data-a="mute">' + (isMuted(no) ? 'Observe this slot again' : 'Stop observing this slot') + '</button><hr>' : '') + (s.running ? '<button data-a="' + (s.paused ? 'resume' : 'pause') + '">' + (s.paused ? 'Resume (let agents act)' : 'Pause (stop agents)') + '</button><button data-a="newtab">New tab…</button>' : '') + (s.running ? '<hr><button data-a="close" class="danger">Close slot…</button>' : ''), e, async (d) => {
    if (d.a === 'close') {
      const a = await dialog('Close slot ' + labelOf(no) + '?', 'Its browser and all ' + s.tabs.length + ' tab(s) close. Logins stay in the profile; typed input on pages is lost.', null, null, [{ value: 'close', label: 'Close slot', primary: true }, { value: 'cancel', label: 'Cancel' }]);
      if (a?.button === 'close') act('/api/slot', { slot: no, action: 'close' });
      return;
    }
    if (d.a === 'mute') return toggleObserve(no);
    if (d.a === 'newtab') { const url = prompt('URL to open in slot ' + labelOf(no), 'https://'); if (!url) return; return act('/api/slot', { slot: no, action: 'newtab', url }); }
    act('/api/slot', { slot: no, action: d.a });
  });
}
addEventListener('click', (e) => { if (!e.target.closest('#menu')) $('menu').classList.remove('on'); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeFull(); closePanels(); $('menu').classList.remove('on'); if (big) zoom(big); } });
connect();
`;

export function watchPage(token: string): string {
  const js = JS.replace('__TOKEN__', JSON.stringify(token)).replace('__COLORS__', JSON.stringify(SLOT_COLORS));
  return `<!doctype html>
<html lang="en" translate="no"><head><meta charset="utf-8"><meta name="google" content="notranslate"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CDPM Observer</title><style>${CSS}</style></head>
<body>
<div id="body"><div id="view"></div>
  <div id="side"><button id="theme" class="pick" title="Light / dark"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 1.8a6.2 6.2 0 0 1 0 12.4z" fill="currentColor"/></svg><b id="themeVal"></b></button><div style="position:relative"><button id="pcBtn" class="pick" data-pick="pc" title="Device" style="position:relative"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="1.8" y="2.3" width="12.4" height="8.7" rx="1.3"/><path d="M5.8 14h4.4M8 11v3" stroke-linecap="round"/></svg><i id="tsDot" class="tsdot"></i><b id="pcVal" class="pcv">…</b></button><div class="panel pcp" data-panel="pc" style="top:0"><div id="pcList"><div class="t">Devices</div><div class="hint">Loading…</div></div></div></div><div style="position:relative"><button class="pick" data-pick="c" title="Tiles per row"><svg viewBox="0 0 16 16" fill="currentColor"><rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.2"/><rect x="9" y="1.5" width="5.5" height="5.5" rx="1.2"/><rect x="1.5" y="9" width="5.5" height="5.5" rx="1.2"/><rect x="9" y="9" width="5.5" height="5.5" rx="1.2"/></svg><b id="colsVal"></b></button><div class="panel" data-panel="c" style="top:0"><div class="t">Tiles per row</div><div class="g" style="grid-template-columns:repeat(5,auto)"><button data-c="1">1</button><button data-c="2">2</button><button data-c="3">3</button><button data-c="4">4</button><button data-c="5">5</button><button data-c="6">6</button><button data-c="7">7</button><button data-c="8">8</button><button data-c="9">9</button><button data-c="10">10</button></div></div></div><div style="position:relative"><button class="pick" data-pick="e" title="Update every"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.5V8l2.4 1.6"/></svg><b id="everyVal"></b></button><div class="panel" data-panel="e" style="top:0"><div class="t">Update every</div><div class="g" style="grid-template-columns:repeat(4,auto)"><button data-e="250">.25s</button><button data-e="500">.5s</button><button data-e="1000">1s</button><button data-e="2000">2s</button><button data-e="5000">5s</button><button data-e="10000">10s</button><button data-e="30000">30s</button></div><div class="enote"><b>Front tabs</b> refresh at this interval. <b>Background tabs</b> refresh only when they change, when an agent acts on them, or while enlarged, so they stay idle and sites can\'t notice.</div><div class="etg" id="bgAll" role="switch" tabindex="0"><span class="sw"></span><span class="l">Background tabs too<span class="s">Capture them every interval as well. Sites may notice. Human-input slots never.</span></span></div></div></div><div style="position:relative"><button class="pick" data-pick="bg" title="Background"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.4"/><g fill="currentColor" stroke="none"><circle cx="5.3" cy="5.3" r=".9"/><circle cx="8" cy="5.3" r=".9"/><circle cx="10.7" cy="5.3" r=".9"/><circle cx="5.3" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="10.7" cy="8" r=".9"/><circle cx="5.3" cy="10.7" r=".9"/><circle cx="8" cy="10.7" r=".9"/><circle cx="10.7" cy="10.7" r=".9"/></g></svg><b id="bgVal" class="sm"></b></button><div class="panel bgp" data-panel="bg" style="top:0"><div class="t">Background</div><div class="g"><button data-bg="none"><i class="bg-none"></i><span>None</span></button><button data-bg="dots"><i class="bg-dots"></i><span>Dots</span></button><button data-bg="wide"><i class="bg-wide"></i><span>Wide dots</span></button><button data-bg="grid"><i class="bg-grid"></i><span>Grid</span></button><button data-bg="fine"><i class="bg-fine"></i><span>Fine grid</span></button><button data-bg="cross"><i class="bg-cross"></i><span>Crosses</span></button><button data-bg="diag"><i class="bg-diag"></i><span>Diagonal</span></button><button data-bg="blue"><i class="bg-blue"></i><span>Blueprint</span></button><button data-bg="glow"><i class="bg-glow"></i><span>Slot glow</span></button><button data-bg="grain"><i class="bg-grain"></i><span>Grain</span></button></div></div></div></div></div>
<div id="alert"></div><div id="state"></div><div id="gate"></div>
<div id="full"></div><div id="menu"></div><div id="dock"></div><div id="toast"></div><div id="serveHint"></div>
<div id="ask"><div class="box"></div></div>
<script>${js}</script>
</body></html>`;
}
