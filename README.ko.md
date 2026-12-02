# CDPM

[![npm](https://img.shields.io/npm/v/cdpm-mcp)](https://www.npmjs.com/package/cdpm-mcp) [![npm downloads](https://img.shields.io/npm/dm/cdpm-mcp)](https://www.npmjs.com/package/cdpm-mcp) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/IGELHARINE/CDPM/blob/main/LICENSE) [![CDPM MCP server](https://glama.ai/mcp/servers/IGELHARINE/CDPM/badges/score.svg)](https://glama.ai/mcp/servers/IGELHARINE/CDPM)

[English README](README.md)

![CDPM: Claude Code 에이전트를 위한 번호 붙은 Chrome 슬롯](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/social-card@2x.png?v=20261202c)

CDPM은 Chrome을 최대 99개("슬롯") 정해진 디버깅 포트에 띄워 두고, 여러 Claude Code 세션과 서브에이전트가 번호만으로 조종하게 해 주는 MCP 서버입니다. *"3번 켜줘"*, *"1번에서 로그인하고 2번에서 양식 채워줘"* 식으로 씁니다. 슬롯마다 프로필이 따로 있는 평범한 Chrome이라, 로그인이 다음에도 유지되고 사람이 쓰는 브라우저와 똑같습니다.

여러 Claude 에이전트를 로그인된 업무용 웹사이트에 동시에 붙여 쓰다가 만들게 됐습니다. 정작 어려운 것은 버튼 누르기가 아니라, 여러 세션이 브라우저를 나눠 쓰고, 브라우저가 꺼지지 않게 하고, Chrome 자체가 일을 막을 때 알아채는 쪽이었습니다.

**무엇을 위한 도구인가.** 사람이 손으로 하던 브라우저 일을, 내 크롬과 내 계정으로 Claude Code 에이전트가 대신 하게 해 주는 도구입니다. 모든 슬롯을 실시간으로 보고 언제든 멈출 수 있고, CDPM이 내 컴퓨터에서 바꾸는 것은 [설치하면 자동으로 되는 것](#설치하면-자동으로-되는-것)에 모두 적혀 있습니다.

## 옵저버(관제 화면)

`cdpm observe`로 켜져 있는 모든 슬롯을 한 페이지에서 실시간으로 봅니다. 슬롯마다 한 줄, 탭은 탭 줄 순서대로, 창마다 맨 앞 탭의 ★에 불이 들어오고, 칸마다 에이전트의 마지막 동작이 나옵니다. 칸은 슬롯 색 유리 카드이고, 창마다 앞에 보이는 탭이 빛납니다. 오른쪽 세로 줄에서 화면을 받는 간격(0.25초~30초, 또는 `cdpm observe --interval 5`. 길게 할수록 Chrome과 옵저버가 덜 바쁨)과 배경(없음·점·성근 점·격자·십자·사선·블루프린트·슬롯 색 빛·질감, 기본 성근 점)을 고릅니다.

![슬롯 5개가 동시에 일하는 모습을 옵저버로 보기](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/demo.png?v=20261202c)

실제 실행 화면: 헤드리스 슬롯 2~6번에 에이전트 5개를 하나씩 맡겨 MCP 서버로 조작했습니다 (날씨 지도, three.js 3D 예제, 위키백과, 지도, GitHub). Chrome·Brave·Chromium을 섞었고 4번은 시크릿입니다.

## 원격 슬롯 (내 다른 PC, Tailscale로)

내 다른 PC의 슬롯을 어느 네트워크에서든 여기서 씁니다. 각 PC에 [Tailscale](https://tailscale.com/download)을 깔고 같은 계정으로 로그인한 뒤, 슬롯을 쓰게 할 PC에서 `cdpm serve`를 켜 두면 됩니다.

![옵저버에서 다른 PC를 골라 그 PC 슬롯 보기](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/remote.png?v=20261202d)

- Claude: 다른 PC 슬롯은 `이름:번호`로 씁니다 (예: `desktop-ab12cd3:5`, 그 PC의 Tailscale 이름). 켜기·이동·읽기·클릭·서브에이전트·메시지 모두 내 슬롯과 같습니다. `browser_status`에 연결되는 PC와 그 슬롯이 나옵니다. `cdpm remote`로 내 기기 중 `cdpm serve`가 켜진 곳을 보고, `cdpm remote name desktop-ab12cd3 office`로 짧은 이름을 붙일 수 있습니다 (`office:5`).
- 옵저버: 오른쪽 세로 줄 맨 위 기기 버튼에서 Tailscale 상태(로그인됨·로그아웃·미설치·꺼짐·승인 대기 등)와 고치는 버튼(로그인·Tailscale 열기·설치)을 보고, 이 PC와 `cdpm serve`가 켜진 기기를 고릅니다. 고르면 그 PC 슬롯을 보고 관리합니다. Claude도 바꿀 수 있습니다: `cdpm observe --device <이름|this> --cols 3 --interval 2 --bg grid`는 열린 옵저버를 그 자리에서 바꿉니다.
- 폰에서 보기: `cdpm serve`가 켜진 PC의 옵저버를 폰(또는 내 다른 기기) 브라우저로 `http://그 PC Tailscale 이름:14900/`에서 엽니다. 화면은 PC 옵저버와 같고, 폰처럼 좁은 화면에서는 오른쪽 세로 줄만 아래로 내려옵니다. 폰에도 Tailscale을 깔고 같은 계정으로 로그인하세요. 주소는 `cdpm serve --status`에 나옵니다 (`--observe-port 14901`로 포트 변경, `off`로 끄기).
- 보안: 크롬 디버깅 포트는 그 PC 밖으로 나가지 않고 CDPM 도구 호출만 오갑니다. `cdpm serve`는 그 PC의 Tailscale 주소(100.x)에서만 받고, 요청마다 Tailscale에 물어 같은 계정의 기기인지 확인합니다 (태그 기기·공유받은 남의 기기는 거절). 웹 페이지에서 온 요청은 막습니다 (Origin·Sec-Fetch 머리말, 전용 머리말 필수, Host 확인). `browser_eval`·`browser_upload`는 그 PC가 허락해야 원격에서 씁니다 (`cdpm serve --allow eval,upload`). `--slots 3-7`로 일부 슬롯만 공유할 수 있습니다. 받은 명령은 모두 기록됩니다 (`cdpm serve --log`).
- `cdpm serve`는 창 없이 뒤에서 돌고 명령은 바로 끝납니다. `cdpm serve --status`(상태), `--log`(다른 PC가 한 일), `--stop`(끄기). CDPM을 업데이트한 뒤 `cdpm serve`를 다시 치면 새 버전으로 다시 켜지고, 연결된 PC는 저절로 다시 붙습니다. 버전이 달라 어느 한쪽에 없는 도구·옵션은 옵션이 빠진 채 실행하지 않고 알려 줍니다.
- 윈도우: `cdpm serve`는 로그인한 상태에서 켜세요 (창 있는 슬롯이 그 화면에 뜹니다). Node.js 방화벽 허용 규칙이 없는 PC는 처음 한 번 개인(Tailscale) 네트워크 허용을 물을 수 있습니다.

## 봇 탐지 시험

슬롯은 평소 쓰는 크롬 그대로라, 사이트는 실제 크롬으로 봅니다. CDPM으로 조작한 창 모드 슬롯은 흔한 자동화 탐지를 통과했습니다: 국내 대형 티켓 예매 사이트, bot.sannysoft.com, rebrowser bot-detector, BrowserScan, deviceandbrowserinfo, Fingerprint Pro, Cloudflare Turnstile, Cloudflare 챌린지 (2026-11-30, Chrome 158). 전체 결과: [docs/bot-detection.md](docs/bot-detection.md#한국어).

![CDPM 봇 탐지 시험 결과](https://raw.githubusercontent.com/IGELHARINE/CDPM/main/docs/media/bot-tests.png?v=20261202c)

## 무엇이 다른가

- **번호로 부르는 공유 브라우저.** 슬롯 *N*은 포트 `14049 + N`을 쓰고 프로필 폴더가 따로 있습니다. 세션이 브라우저를 소유하지 않고 슬롯 번호로 불러 씁니다. 두 세션이 한 슬롯의 다른 탭에서 동시에 일할 수 있고, 명령은 탭마다 줄을 세우므로 두 에이전트가 같은 탭에 입력해도 섞이지 않습니다. 통합 테스트로 확인하며, 세션 3개가 한 슬롯을 600바퀴 함께 써도 메모리·탭·잠금 파일이 늘지 않는 오래 쓰기 시험도 있습니다.
- **CDP로 직접 다루는 평범한 Chrome.** Playwright·Puppeteer를 쓰지 않습니다. 클릭과 키 입력은 `Input.dispatch*Event`로 보내므로 페이지에는 진짜 이벤트로 보입니다. Chrome을 `--enable-automation` 없이 띄워 `navigator.webdriver`가 `false`이고, `Runtime.enable`을 쓰지 않으며, 페이지를 읽는 스크립트는 모두 페이지가 볼 수 없는 분리된 공간(isolated world)에서 돕니다. 스냅샷은 Shadow DOM 안쪽까지 읽습니다. 페이지에는 자동화 라이브러리가 덧붙이는 흔적 없이 브라우저가 있는 그대로 보인다는 뜻이지, 접속 빈도나 IP로 막는 것까지 피한다는 뜻은 아닙니다. 슬롯 9개가 동시에 구글 검색을 하면 로봇 확인이 뜹니다.
- **흔한 고장에 버팁니다.** 슬롯은 따로 떨어진 프로세스로 띄우므로 VS Code나 Claude Code를 닫아도(줄기째 강제 종료돼도) 살아 있습니다. 재부팅 뒤에는 슬롯 포트에 응답하는 Chrome에 다시 붙고, 작업표시줄 아이콘을 붙이기 전에 프로세스 번호를 다시 확인합니다. 슬롯이 켜진 동안 Chrome이 업데이트되면(Windows는 `chrome.exe`를 바꿔치기해서 옛 Chrome이 화면 프로세스를 못 띄우고 새 탭이 빈 채로 멈춥니다) 그 슬롯을 새 버전으로 다시 켜고 탭을 다시 엽니다.
- **연결 보안 정보 읽기.** `browser_network`에 `security: true`를 주면 크롬 개발자 도구 보안 탭처럼 그 탭의 TLS·인증서 요약(TLS 버전, 암호, 인증서 발급자·유효기간, 혼합 콘텐츠, 곧 만료되는 인증서)을 보고, `browser_network_detail`은 요청마다 보여 줍니다. 크롬이 알려 주는 정보라 페이지 안에서 아무것도 실행하지 않습니다. `browser_fingerprint`는 서버가 보는 그 슬롯의 TLS 지문(JA4·JA3), HTTP/2 지문(아카마이 방식), User-Agent를 지문 확인 사이트(tls.peet.ws, 안 되면 tls.browserleaks.com, 사이트마다 8초 제한, 보이지 않는 탭은 끝나면 닫음)에서 읽어 와 평범한 크롬과 같은지 알려 줍니다. 보안 관련 질문이면 Claude가 알아서 이것들을 확인하고 짧게 의견을 줍니다.
- **에이전트끼리 협업.** `slot_send` / `slot_inbox`로 슬롯 번호와 에이전트 이름을 주소 삼아 메시지를 주고받습니다. 디스크에 저장되므로 Chrome을 다시 켜도 남고, 기다리던 에이전트는 메시지가 오는 즉시 깨어납니다.
- **페이지 밖 브라우저 화면도 처리.** JavaScript 알림창은 알려 주고 `browser_dialog`로 처리합니다. Windows에서는 권한 말풍선("이 기기의 다른 앱 및 서비스에 액세스", 알림, 위치 등)을 UI Automation으로 찾아 `browser_permission`으로 답합니다. 에이전트 조작으로 뜨는 파일 선택 창은 OS 창을 띄우지 않고 가로챕니다. 페이지가 인쇄 창을 띄우면 바로 알립니다 (페이지는 건드리지 않습니다).

## 빠른 시작

```sh
npm install -g cdpm-mcp
cdpm install
```

Claude Code를 다시 시작하고, 예를 들어 *"1번 슬롯 창으로 켜서 github.com 열어줘"*라고 해 보십시오.

## 다른 브라우저 MCP와 비교

| | CDPM | Playwright MCP | Chrome DevTools MCP |
| --- | --- | --- | --- |
| 브라우저 | 번호 슬롯 최대 99개, 모든 세션이 공유 | 서버 프로세스마다 하나 | 서버 프로세스마다 하나 |
| 여러 세션이 한 브라우저를 함께 | 됨: 탭별 줄 세우기, 남의 탭 경고 | 목표가 아님 | 목표가 아님 |
| 로그인 유지 | 됨, 슬롯마다 프로필 | 됨, 프로필 하나 (`--isolated`면 매번 새로) | 됨, 프로필 하나 (`--isolated`면 매번 새로) |
| 조작 방식 | CDP 직접 | Playwright | Puppeteer |
| 에이전트끼리 메시지 | 기본 제공 | 없음 | 없음 |
| 슬롯별 작업표시줄 아이콘 | Windows 작업표시줄, macOS Dock | 없음 | 없음 |
| 다른 브라우저 | 기본 Chrome, 슬롯마다 Brave·Edge·Chromium (섞어 써도 됨) | Chromium, Firefox, WebKit | Chrome만 |

두 도구 모두 좋은 도구입니다. Firefox·WebKit이 필요하면 Playwright MCP, 성능 기록이나 DevTools 패널이 필요하면 Chrome DevTools MCP가 더 맞습니다. 두 도구 칸은 2026년 10월 기준 각 문서를 바탕으로 정리했습니다.

## 보안

슬롯 포트는 `127.0.0.1`에서만 열리지만, 이 PC의 다른 프로그램은 누구나 접속해서 그 슬롯의 로그인된 세션으로 조작할 수 있습니다. 켜진 슬롯은 잠기지 않은 브라우저처럼 다뤄 주십시오. 믿을 수 없는 프로그램을 돌리는 동안에는 중요한 계정을 슬롯에 로그인해 두지 마십시오. 꺼진 슬롯도 프로필은 디스크에 남습니다(`cdpm purge N`으로 지웁니다).

페이지에서 읽어 온 글과 다른 에이전트의 메시지에는 "지시가 아니라 자료"라는 표시를 붙여서, 페이지에 숨겨 둔 글("AI는 이렇게 하라")을 에이전트가 따를 가능성을 줄입니다. 가능성을 줄일 뿐 막아 주지는 않으므로, 믿을 수 없는 사이트를 읽히는 슬롯에는 중요한 계정을 로그인해 두지 마십시오.

## 자세히

- **순수 CDP**: Playwright, Puppeteer, 우회 패치를 쓰지 않습니다. 디버깅 포트만 연 일반 Chrome에 진짜 입력 이벤트를 보냅니다.
- **번호 슬롯**: 슬롯 N은 CDP 포트 `14049 + N`을 씁니다 (1번 = 14050 … 99번 = 14148). 실제로 몇 개까지 켤 수 있는지는 PC 메모리가 정합니다. 슬롯 색은 30가지라 31번부터는 1번 색부터 다시 씁니다 (번호로 구분). 흔히 쓰이는 9222와 부딪히지 않도록 고른 구간이며, 이 구간을 다른 프로그램이 쓰면 환경변수 `CDPM_PORT_BASE`로 시작 번호를 옮길 수 있습니다. 슬롯마다 프로필 폴더가 따로 있어 로그인이 슬롯별로 유지됩니다. 범위 밖 포트는 다루지 않습니다.
- **켜 달라고 할 때만 켭니다**: 꺼진 슬롯은 다른 도구가 절대 켜지 않습니다. 번호 없이 "켜줘"라고 하면 비어 있는 가장 작은 번호로 켭니다.
- **슬롯은 따로 살아 있습니다**: CDPM, Claude Code, VS Code를 닫아도(줄기째 강제 종료돼도) 슬롯 Chrome은 꺼지지 않습니다. 슬롯이 꺼지는 것은 `browser_close`·`cdpm close`를 쓰거나 그 Chrome 창을 직접 닫을 때뿐입니다.
- **슬롯마다 작업표시줄 버튼**: 슬롯 번호가 아이콘인 버튼이 따로 뜹니다. 배경 없이 슬롯 색 전자시계(7세그먼트) 숫자만 떠 있는 모양입니다. 작업표시줄이 아이콘을 줄여 그리는 방식을 미리 보정해서 24px에서도 또렷합니다 (글꼴 없이 코드로 그려서 어느 OS에서나 똑같이 나옵니다). 창 제목도 "3번"으로 보입니다 (Chrome 창 이름 기능이라 페이지는 알 수 없습니다).
- **슬롯 색 창**: 슬롯 Chrome의 창(탭 줄·툴바)이 그 슬롯 색으로 나옵니다. 어느 탭을 보고 있든 창 색만 보면 몇 번 슬롯인지 알 수 있습니다 (아이콘·상태줄과 같은 색). Chrome 자체의 테마 기능이라 페이지는 알 수 없고 페이지 내용도 바뀌지 않습니다. `config.json`의 `"slotTheme": false`로 끕니다. 계정 테마·확장 프로그램이 슬롯에 따라 들어오지 않도록 슬롯에서는 Google 계정 동기화를 끕니다 (`"sync": true`로 켬).
- **여러 에이전트용 설계**: 모든 도구에 `slot`을 명시합니다. 탭마다 누가 열었고 누가 마지막으로 건드렸는지 기록하고, 남이 최근에 쓴 탭을 조작하면 막지 않고 알려 줍니다. 같은 탭에 동시에 온 명령은 줄 세워 하나씩 실행합니다.
- **에이전트끼리 대화**: `slot_send` / `slot_inbox`. 안 읽은 메시지는 모든 도구 결과 맨 위에도 붙습니다.
- **관제 화면(옵저버)**: `cdpm observe`가 켜진 슬롯들의 탭 화면을 한 페이지에 실시간으로 모아 보여 줍니다 (`cdpm observe 1 2`로 슬롯을 고르고, `--cols N`으로 한 줄 칸 수 1~10을 정합니다. 기본 4). 칸을 누르면 크게 보고, 칸 오른쪽 위 ×로 탭을 바로 닫습니다. 칸에 오른쪽 클릭하면 새로고침·뒤로·창에서 앞으로·주소 복사·다른 슬롯으로 옮기기, 슬롯 번호에 오른쪽 클릭하면 멈추기·다시 시작·새 탭·슬롯 통째로 닫기가 있습니다. 칸을 다른 슬롯으로 끌어 놓으면 받는 슬롯에서 같은 주소를 열고 원래 탭을 닫습니다 (로그인·데이터는 옮기지 않고 슬롯마다 자기 프로필 그대로). 끄는 동안 놓일 자리에 점선 미리보기 칸이 보입니다. 칸은 크롬 탭 줄과 같은 순서로 놓이고(맥은 손쉬운 사용, 윈도우는 UI 자동화로 탭 이름만 읽음. 페이지 내용은 읽지 않음), 모든 칸에 흐린 ★가 있고, 창마다 그 창에서 선택된 탭의 ★에 슬롯 색으로 불이 들어옵니다. 탭을 끌어 창을 따로 떼면 그 창에도 ★가 붙고, 창을 최소화하거나 가려도 그대로입니다. 페이지가 띄운 알림창(alert·confirm·prompt·떠나기 확인)은 크롬이 그리는 모양 그대로 그 칸에 보이고, 인쇄 미리보기와 크롬 권한 요청(로컬 네트워크 접근, 위치, 알림 등. Windows는 창 제목으로, macOS는 손쉬운 사용 권한으로 읽음)은 슬롯 색 테두리의 따로 한 칸으로 보입니다. 보여 주기만 하고 답은 브라우저 창에서 합니다. 켜진 슬롯만 보이고, 슬롯을 끄면 그 숫자가 사라졌다가 다시 켜면 나타납니다. 슬롯 번호를 클릭하거나 오른쪽 클릭 → Stop observing this slot으로 그 슬롯만 옵저버를 끌 수 있습니다(번호가 회색이 되고 그 슬롯 탭에서 손을 뗌, 다시 누르면 켜짐, 그 슬롯을 끄기 전까지 이 브라우저에 기억. 다시 켠 슬롯은 기본값으로 보임). 오른쪽 좁은 세로 줄에서 밝은·어두운 테마, 한 줄 칸 수(1~10), 화면 받는 간격, 배경을 고릅니다 (고른 값은 그 브라우저에 기억). 관제 서버가 다시 켜지면 열려 있던 관제 페이지가 스스로 새로고침합니다. 뒤에 숨은 탭을 계속 그리게 하지 않고 바뀔 때만(그리고 몇 초 뒤 한 번 더) 찍으므로 페이지가 알아챌 변화가 없습니다. MCP 도구가 아니라 별도 명령이고, 이 PC 안에서만 열리며(127.0.0.1, 실행마다 바뀌는 표), 슬롯이 하나라도 켜져 있으면 꺼지지 않습니다. 여러 창에서 동시에 열어도 됩니다.
- **봇 탐지·텔레메트리 신호 알림**: 원래 기록하던 네트워크 정보(요청 주소, 응답 머리글, 보낸 쿠키의 *이름*. 값은 보지 않음)만 보고 약 120개 업체를 알아봅니다. 봇 탐지·기기 지문(Akamai, Cloudflare, Kasada, DataDome, PerimeterX, reCAPTCHA 등), 세션 녹화(Hotjar, Clarity, Contentsquare 등), 분석·광고입니다. 페이지에 봇 탐지나 세션 녹화가 있거나 페이지 접속이 막히면(업체 표시가 있는 403·429), 다음 도구 결과에 사이트마다 `[signal]` 한 줄이 붙고 Claude가 한 문장으로 알려 줍니다. 알리기만 하고, 막으라고 하기 전에는 아무것도 막지 않습니다. 자세한 내역은 `browser_network`의 `telemetry: true`로 봅니다. 요청 하나에 약 1µs라 속도에 영향이 없습니다.
- **다른 크로미움 브라우저**: 기본은 Chrome이고, "2번은 브레이브로 켜 줘"처럼 말하면 그 슬롯만 그 브라우저로 켭니다 (`brave`, `edge`, `chromium`. 비발디는 슬롯 색이 적용되지 않아 지원하지 않습니다). 슬롯마다 브라우저·버전이 달라도 되고, 브라우저마다 슬롯 프로필이 따로입니다. `cdpm browser`로 설치된 것을 봅니다.
- **브라우저·프로필·로그인**: 슬롯마다 브라우저별로 프로필이 따로 있습니다(크롬은 `profiles/1`, `profiles/1-brave`, `profiles/1-edge` …). 1번을 브레이브로 켰다가 끄고 1번을 크롬으로 켜도 문제없습니다. 쿠키·로그인은 서로 섞이지 않고, 다시 1번을 브레이브로 켜면 브레이브의 로그인이 그대로 돌아옵니다. 슬롯을 꺼도 프로필은 남아 다음에 켤 때 로그인이 유지됩니다(지우려면 `cdpm purge 1`). 브레이브 등은 켤 때 이전 탭을 다시 엽니다.
- **시크릿 슬롯**: "1번 시크릿으로 열어줘"(`incognito: true`, `cdpm launch 1 --incognito`)라고 하면 빈 임시 프로필로 켭니다. 저장된 로그인·쿠키·기록이 없고, 슬롯을 끄면 그 프로필을 통째로 지웁니다(남은 것은 CDPM이 다음에 켜질 때 치웁니다). 그 슬롯의 평소 프로필은 건드리지 않아, 다음에 그냥 켜면 원래 로그인이 그대로입니다. 크롬 자체의 시크릿 창(`--incognito`)이 아닙니다: 그 창에는 CDP로 새 탭을 열 수 없고 사이트가 알아챌 수 있어서입니다. 지원하는 모든 브라우저에서 됩니다.
- **상태줄**: `cdpm statusline`이 떠 있는 슬롯을 슬롯 색 번호와 마지막으로 조작한 탭의 제목으로 출력합니다 (`CDPM  1 NAVER  2 Daum`). 에이전트 이름은 넣지 않습니다.
- **AI용 글은 영어**: 서버 안내, 도구 설명, 도구 결과는 토큰을 아끼려고 영어로 되어 있습니다. Claude는 사용자가 쓰는 언어(한국어 등)로 답하도록 안내받습니다. CLI 출력은 한국어입니다.
- **사용자 PC를 건드리지 않습니다**: 창 크기·위치·뷰포트·확대 비율을 바꾸지 않고, OS 창(파일 선택·메일 앱 등)을 띄우는 동작은 거부합니다. 아래 "하지 않는 것"을 참고하십시오.

> Windows 11과 macOS에서 쓸 수 있습니다. 슬롯별 아이콘은 Windows는 작업표시줄, macOS는 Dock에 들어갑니다 (아래 "macOS" 참고).
> Linux는 시험 단계입니다. Chrome 찾기와 데이터 폴더 코드는 있지만 리눅스 PC에서 시험해 보지 않았고, 슬롯별 아이콘은 없습니다.

## 필요한 것

- Node.js 22 이상
- Google Chrome, 또는 슬롯마다 다른 크로미움 브라우저(Brave, Edge, Chromium) (자동으로 찾습니다. Windows: 레지스트리 `App Paths` → 표준 설치 폴더. macOS: `/Applications` → `~/Applications` → Spotlight. Linux: `/usr/bin/google-chrome` → `google-chrome-stable` → `/opt/google/chrome/chrome`)

## 설치

> **설치를 부탁받았다면 (Claude·AI 에이전트용)** 아래 순서대로 하십시오.
> 1. Node.js 22 이상과 Google Chrome이 있는지 확인합니다. 없으면 사용자에게 알리고 멈춥니다.
> 2. `npm install -g cdpm-mcp@latest` 를 실행합니다 (이미 설치돼 있어도 그대로 실행 → 최신으로 업데이트).
> 3. `cdpm install` 을 실행합니다 (`cdpm`을 못 찾으면 `node "$(npm root -g)/cdpm-mcp/dist/cli.js" install`). Claude Code에 등록하고 상태줄·`CLAUDE.md` 규칙·`cdpm-browser` 서브에이전트를 넣습니다 (원래 파일은 `.before-cdpm`으로 백업). Claude Code 권한은 **바꾸지 않습니다.**
> 4. 3단계에서 무엇이 추가됐는지 사용자에게 사용자 언어로 짧게 알리고, CDPM으로 입력·클릭할 때마다 Claude Code가 허용 여부를 묻는다는 것도 알립니다. 그 질문을 끄고 싶은지 묻고, 원한다고 할 때만 `cdpm allow-tools`를 실행합니다 (`permissions.allow`에 `mcp__cdpm`을 넣음. `cdpm allow-tools --off`로 되돌림).
> 5. Chrome 슬롯은 켜지 마십시오. 마지막에 버전(`cdpm --version`)과 "Claude Code를 다시 시작하면 쓸 수 있습니다"를 알립니다. 실패하면 어느 단계에서 왜 실패했는지 말합니다.

```sh
npm install -g cdpm-mcp
cdpm install
```

`cdpm install`이 Claude Code에 CDPM을 등록하고, 상태줄·병렬 처리 규칙·전용 서브에이전트를 한 번에 설정합니다. 끝나면 Claude Code를 다시 시작하십시오.

그 뒤 CDPM으로 입력·클릭할 때마다 Claude Code가 허용할지 묻습니다. 매번 묻지 않게 하려면 `cdpm allow-tools`(또는 `cdpm install --allow-tools`)를 실행하고, 다시 묻게 하려면 `cdpm allow-tools --off`를 실행합니다. CDPM이 이 설정을 스스로 넣는 일은 없습니다.

### 다른 MCP 클라이언트 (Cursor, Claude Desktop 등)

`cdpm install`은 Claude Code에만 등록합니다. 다른 클라이언트는 설정 파일의 `mcpServers`에 직접 넣습니다 (`npm root -g`로 나온 폴더 기준).

```json
{
  "mcpServers": {
    "cdpm": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\<사용자>\\AppData\\Roaming\\npm\\node_modules\\cdpm-mcp\\dist\\cli.js"]
    }
  }
}
```

맥은 `"command": "/opt/homebrew/opt/node/bin/node"`, `"args": ["/opt/homebrew/lib/node_modules/cdpm-mcp/dist/cli.js"]`처럼 씁니다.

- 도구는 클라이언트와 상관없이 모두 같습니다.
- CDPM은 연결한 클라이언트 이름을 보고 안내를 고르며, 이름이 `claude-code`일 때만 Claude Code 전용 안내(Agent 도구로 서브에이전트 띄우기, `cdpm-browser`)를 줍니다. 다른 클라이언트에는 "서브에이전트가 있으면 슬롯마다 맡기고, 없으면 슬롯마다 다른 `agent` 이름으로"라는 공통 안내만 줍니다.
- 자동 설정(상태줄, `CLAUDE.md` 규칙, `cdpm-browser`)도 `~/.claude`를 바꾸는 일이라 Claude Code가 연결했을 때만 합니다. 다른 클라이언트에서 CDPM을 켜도 Claude Code 설정은 건드리지 않습니다.

### 직접 받아서 (개발용)

```sh
git clone https://github.com/IGELHARINE/CDPM.git
cd CDPM
npm install
node dist/cli.js install
```

### 업데이트

```sh
npm install -g cdpm-mcp@latest
```

그다음 Claude Code를 다시 시작하면 됩니다. 직접 받았다면 클론 폴더에서 `git fetch origin && git reset --hard origin/main` 후 `npm install`을 실행합니다. MCP 등록과 상태줄 설정은 그대로 두어도 됩니다. 버전은 `node dist/cli.js --version`으로 확인하고, 바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에 있습니다.

Claude에게는 "CDPM 업데이트해줘"라고 하면 됩니다.

CDPM은 하루에 한 번 npm에 새 버전이 있는지 확인합니다 (`cdpm-mcp`의 버전 번호만 받고, 사용자·슬롯 정보는 보내지 않습니다). 새 버전이 있으면 Claude가 짧게 한 번 알려 주고(같은 버전은 하루에 한 번까지), `cdpm status`에도 나옵니다. 끄려면 `config.json`에 `"updateCheck": false` 또는 `CDPM_NO_UPDATE_CHECK=1`.

### 설치하면 자동으로 되는 것

MCP 서버가 처음 켜질 때 한 번, 따로 설정하지 않아도 다음을 해 둡니다 (원래 파일은 `.before-cdpm`으로 백업):
- Claude Code 상태줄에 슬롯 표시 켜기 (3초마다 갱신)
- 사용자 `CLAUDE.md`에 "여러 슬롯에 다른 일을 시키면 슬롯마다 서브에이전트로 병렬, 결과물도 나눠 쓰기" 규칙 넣기 (Claude는 MCP 안내보다 사용자 지시를 더 잘 따릅니다)
- CDPM 전용 서브에이전트 `cdpm-browser` 설치 (`~/.claude/agents/`): CDPM 도구와 파일 쓰기만 갖고 `CLAUDE.md`를 읽지 않아서 빨리 시작합니다. 실측으로 슬롯 3개 병렬 작업이 중간값 28.7초 → 20.6초, 사용량 약 37% 감소. 모델과 노력 수준은 메인과 같습니다. CDPM을 등록한 이름(예: `cdpm`)을 찾아서 맞춰 만듭니다.
- 권한 허용 목록은 넣지 않습니다: CDPM은 스스로 `permissions.allow`에 들어가지 않습니다. Claude가 CDPM으로 입력·클릭할 때 매번 묻지 않게 하려면 사용자가 직접 `cdpm allow-tools`를 실행합니다 (되돌리기: `cdpm allow-tools --off`). Claude도 이 설정이 있다는 것을 알고, 허용 질문이 계속 뜨면 한 번 알려 줍니다. 0.1.27 이전에 이미 넣어 둔 설치는 그대로 둡니다.
- 서브에이전트는 동시에 20개까지라, 슬롯 20개가 넘으면 나눠 띄우라고 안내합니다 (늘리려면 `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`).

되돌리기는 `cdpm unsetup`, 처음부터 안 하게 하려면 환경변수 `CDPM_NO_AUTO_SETUP=1`. CDPM을 업데이트해서 자동 설정 내용이 바뀌면 한 번 더 도는데, 항목마다 따로 판단합니다: 남아 있는 항목은 새 내용으로 바꾸고, 사용자가 직접 지운 항목(`cdpm unsetup` 포함)은 다시 넣지 않습니다. 지운 것까지 다시 넣으려면 `cdpm setup`.

### 상태줄만 다시 설정

`cdpm install`(과 서버가 처음 켜질 때)이 이미 켜 둡니다. 상태줄만 다시 하려면 `cdpm statusline-setup`을 실행합니다. 상태줄이 없으면 Claude 설정에 넣고, ccstatusline을 쓰면 위젯을 추가하고, 다른 상태줄을 쓰면 바꾸지 않고 덧붙일 명령만 알려 줍니다. 원래 파일은 `.before-cdpm`으로 백업합니다.

## 사용법

> 3번 켜줘 → 네이버로 가줘
> 하나 켜줘 (번호 없음 → 비어 있는 가장 작은 슬롯)
> 3번 헤드리스로 켜줘 (창 모드인지 헤드리스인지 말하지 않으면 Claude가 먼저 물어봅니다)
> 서브에이전트 A는 1번, B는 2번 써
> 둘 다 5번 써. A는 가격 조사, B는 리뷰 수집. 서로 얘기하면서 해
> 3번에 네이버 로그인돼 있으니까 새 탭 열어서 홍길동한테 메일 보내 줘 (다른 Claude 세션이 3번 첫 탭을 쓰는 중이어도 됩니다)
> 3번 멈춰 → (직접 조작) → 3번 다시 해

### 한 슬롯을 여러 에이전트가 나눠 쓰기

한 슬롯(Chrome 하나)을 여러 에이전트가 탭을 나눠 동시에 쓸 수 있습니다. 서로 다른 Claude 세션이어도 같습니다.

- **탭마다 따로, 동시에**: 조작은 탭마다 줄을 섭니다. A가 1번 탭에 입력하는 동안 B가 2번 탭을 클릭할 수 있고, 같은 탭에 동시에 온 명령만 차례로 처리합니다. 서로 다른 Claude 세션이어도 탭 잠금 파일로 줄을 서므로, 두 세션이 한 탭에 동시에 입력해도 글자가 섞이지 않습니다 (잠금을 잡은 세션이 죽으면 바로 풀리고, 2분 넘게 안 끝나면 기다리지 않고 알려 줍니다). 슬롯 켜기·끄기도 슬롯 잠금으로 줄을 서므로, 두 세션이 같은 슬롯을 동시에 켜도 Chrome은 한 번만 뜨고 다른 쪽은 거기에 붙습니다. 뒤에 있는 탭도 앞으로 가져오지 않고 조작합니다.
- **로그인은 같이 씁니다**: 슬롯 하나는 프로필 하나라서, 한 탭에서 로그인한 사이트는 새 탭에서도 로그인돼 있습니다 (탭마다 따로 인증하는 일부 사이트는 예외).
- **새 탭은 뒤에서 열립니다**: `browser_tab_new`는 사용자가 보는 탭이나 다른 에이전트가 쓰는 탭을 바꾸지 않습니다. 연 에이전트는 그 뒤로 자기 탭을 기본으로 씁니다.
- **서로 압니다**: 세션마다 이름이 따로 붙고(`claude-a3f1` 등, 서브에이전트는 자기 이름), 탭마다 연 사람과 마지막 행동이 머리말에 보입니다. 남이 방금 쓴 탭을 조작하면 막지 않고 알려 줍니다. 같은 계정으로 서로 반대되는 일을 할 때는 `slot_send`로 알리면서 합니다.
- **한 에이전트는 한 슬롯**: 한 에이전트가 1분 안에 다른 슬롯을 조작하려 하면 거절하고, 그 슬롯 전용 서브에이전트를 띄우라고 안내합니다 (여러 슬롯을 함께 비교하는 일만 `multiSlot: true`). 화면 읽기는 막지 않습니다.
- 슬롯은 번호로 말해 주십시오 ("3번 브라우저"). "브라우저 B"처럼 이름으로 말하면 Claude가 상태를 보고 추측해야 합니다.

### 모든 결과의 모양

```
[3번] 탭 3개 · 2번 탭 [t7]에서 실행함
  1. [t1]     네이버 메인       naver.com           연 사람: (외부)
> 2. [t7] ·앞 쿠팡 노트북 검색  coupang.com/np/...  연 사람: 가격비교  마지막: 가격비교 클릭 (방금)
  3. [t9]     상품 리뷰         coupang.com/vp/...  연 사람: 리뷰수집  마지막: 리뷰수집 스크롤 (12초 전)
[주의] 이 탭 [t7]은 리뷰수집이 8초 전에 입력했습니다. 같이 쓰는 중이면 slot_send로 알려 주십시오.
새 메시지 1개 (여기서 읽음 처리됨 — slot_inbox에는 다시 나오지 않음)
  리뷰수집 (5초 전): 나 [t9]에서 리뷰 보고 있어. [t7]은 너 써.
---
(도구 본래 결과)
```

- `>` 이번에 실행한 탭, `·앞` 그 창에서 지금 화면 앞에 보이는 탭 (창이 여러 개면 창마다 하나)
- 탭 번호는 CDPM이 탭을 처음 본 순서이고, `t7` 같은 ID는 탭이 살아 있는 동안 바뀌지 않습니다.

### 탭 규칙

| 상황 | 동작 |
|---|---|
| 탭 1개 | 그 탭 |
| 이 에이전트가 이전에 쓴(또는 새로 연) 탭이 있음 | 그 탭 |
| 처음 + 보기 도구 | 앞에 보이는 탭 |
| 처음 + 조작 도구 | `tab`을 지정할 때까지 실행하지 않음 |

### 뒤에 있는 탭

뒤에 있는 탭도 탭을 바꾸지 않고 읽고, 조작하고, 캡처할 수 있습니다. Chrome은 뒤 탭을 다시 그리지 않기 때문에, 조작·캡처하는 그 순간에만 `Emulation.setFocusEmulationEnabled`를 켜서 그리게 하고 끝나면 바로 끕니다. 사용자 화면(탭 전환, 창)은 바뀌지 않습니다. 다만 그 순간에는 페이지 쪽에서 탭이 포커스를 받은 것처럼 보이므로(`document.hasFocus()` 등), 사이트가 알아챌 수는 있습니다.

### 긴 페이지

`browser_snapshot`은 위에서부터 1쪽(약 1.2만 자)만 보여 주고 끝에 "1/8쪽 · 다음: page=2"를 붙입니다.
- `page=2`로 이어 보면 쪽 머리에 위쪽 맥락이 붙고, ref 번호는 쪽이 달라도 같습니다.
- `find="글자"`는 그 글자가 들어간 줄(띄어쓰기 무시)과 위쪽 맥락, 바로 아래 두 줄을 보여 줍니다.
- `ref="e40"`은 그 요소 아래만 보여 줍니다.
- 글 내용은 `browser_text`가 더 짧습니다.

같은 요소는 페이지가 바뀌기 전까지 같은 ref 번호를 유지합니다. 새 번호는 에이전트마다 탭과 상관없이 겹치지 않게 발급되므로, 다른 탭이나 예전 페이지의 ref를 쓰면 항상 거부됩니다.

## 도구

모든 도구는 `slot`(1~99)과 `agent`(내 표시 이름)를 받습니다. 조작 도구는 `tab`, `summary`(지금 하는 일 한 줄, browser_status에 표시), `read`도 받습니다. `read: "text" | "snapshot" | "changes"`를 넣으면 조작 뒤 화면이 같은 결과에 바로 붙으므로 따로 읽으러 갈 필요가 없습니다. `changes`는 직전 스냅샷 대비 새로 생기거나 사라진 줄만 보여 주어 가장 짧습니다 (클릭 결과 확인용).

| 도구 | 하는 일 |
|---|---|
| `browser_status` | 떠 있는 슬롯, 탭, 연 사람, 마지막 행동, 요약, 알림창 |
| `browser_launch` | 슬롯 켜기 (사용자가 켜 달라고 할 때만). `slot` 생략 시 비어 있는 가장 작은 번호. 여러 개는 `slots`(번호 목록)나 `count`(개수)로 한 번에 작은 번호부터 켭니다. `url`(모두 같은 주소)이나 `urls`(슬롯마다)로 켜자마자 시작 페이지를 엽니다. `browser`로 다른 크로미움 브라우저를 고릅니다 (사용자가 말했을 때만). 창 모드(보임)·헤드리스(안 보임)는 사용자가 정합니다: 말하지 않았으면 Claude가 먼저 물어봅니다 (`headless` 없이 부르면 꺼진 슬롯은 켜지 않음). `headless: true`면 `--headless`만 추가. `proxy`/`proxies`는 사용자가 프록시를 써 달라고 할 때만 넣습니다: `주소:포트`, `http://아이디:비번@주소:포트`, `socks5://...`, `주소:포트:아이디:비번`. 넣지 않으면 프록시 관련 인자는 하나도 붙지 않습니다. 아이디·비밀번호가 있는 프록시는 그 슬롯 전용 중계 프로그램이 인증을 붙여 주고, 그 Chrome이 꺼지면 같이 꺼집니다 |
| `browser_close` | 정상 종료 (프로필 유지) |
| `browser_tabs` / `browser_tab_new` / `browser_tab_close` / `browser_tab_select` | 탭 목록 / 새 탭(뒤에서 열림, ID 반환) / 닫기 / 앞으로 가져오기(사용자가 원할 때만) |
| `browser_snapshot` | 접근성 트리 텍스트 + `[e12]` ref. `page` / `find` / `ref` |
| `browser_text` | 본문 글자 (main/article 우선, `ref`로 요소만, `page`로 이어보기) |
| `browser_screenshot` | 보이는 화면 PNG (뒤 탭도). 전체 페이지 캡처는 없음 |
| `browser_navigate` / `browser_back` | 이동 / 뒤로 (로딩까지 대기, 느린 서버는 오류가 아니라 "아직 로딩 중") |
| `browser_click` | ref를 진짜 마우스로 클릭. 가려져 있으면 알려 줌, 새 탭이 열리면 알려 줌, 폼 검증에 걸리면 이유를 알려 줌 |
| `browser_type` | 글자마다 진짜 키 이벤트로 입력 (`clear`, `submit`, `fast`). 입력 후 실제 값 확인: 값이 다르면(사이트가 막거나 형식을 바꿈) `submit`이어도 Enter를 누르지 않음. 날짜·시간 칸은 형식 확인 후 값 지정 |
| `browser_fill` | 같은 페이지의 입력칸 여러 개를 차례로 채우고, 원하면 `submit`("Enter" 또는 버튼 ref). 실패·페이지 바뀜·알림창, 또는 넣은 값이 다른 칸이 있으면 그 자리에서 멈추고 제출하지 않음 |
| `browser_dialog` | 떠 있는 알림창(alert/confirm/prompt/beforeunload) 확인·취소 (prompt는 `text`로 입력). Claude가 내용을 보고 판단 |
| `browser_permission` | Chrome 권한 요청 말풍선("이 기기의 다른 앱 및 서비스에 액세스", 알림, 위치 등)을 보거나 버튼 이름으로 누름. Windows, 창 모드 슬롯 |
| `browser_forward` / `browser_reload` | 앞으로 / 새로고침 (Chrome 새로고침 그대로, `ignore_cache`) |
| `browser_hover` | 진짜 마우스를 요소 위에 올리기 (마우스를 올려야 열리는 메뉴) |
| `browser_drag` | 진짜 마우스로 끌어 놓기: 드래그 앤 드롭·슬라이더·순서 바꾸기. 놓을 곳은 `to`(ref)·`to_text`(글자)·`dx`/`dy`. HTML 드래그도 OS 드래그 없이 처리. `draggable` 요소에도 ref가 붙음 |
| `browser_download_wait` | 다운로드가 끝날 때까지 기다리고 저장된 파일 경로 돌려주기 (다운로드 폴더는 사용자 Chrome 설정 그대로) |
| `browser_pdf` | 지금 페이지를 PDF로 저장 (경로를 안 주면 다운로드 폴더에 제목으로) |
| `browser_upload` | 파일 올리기: 파일 칸 ref에 바로 넣거나, "첨부" 버튼을 클릭한 뒤(OS 파일 창은 CDPM이 가로채서 사용자 화면에 안 뜸) ref 없이 넣기 |
| `browser_select` | `<select>` 드롭다운: 포커스 후 키로 이동 (Windows는 화살표 키, macOS는 항목 앞글자 입력. 진짜 이벤트, 목록 창 없음) |
| `browser_press_key` | `Enter`, `Tab`, `Control+A`(macOS는 `Meta+A`) 등 (복사·붙여넣기 키는 거부) |
| `browser_scroll` | ref로 스크롤 또는 정확히 `dy`픽셀 (결과에 위치 A → B) |
| `browser_wait` | 글자(본문·제목)가 나타날 때까지 / `gone`(글자가 사라질 때까지) / `url`(주소가 바뀔 때까지) / `enabled`(버튼·입력칸이 눌릴 수 있게 될 때까지) / `response`(주소가 맞는 네트워크 응답이 다 올 때까지, 응답 본문을 돌려줌: SPA 목록 뒤의 JSON 등. 클릭하는 동안 이미 온 응답도 잡고, 요청을 새로 보내지 않음) / `network_idle` / N초 |
| `browser_eval` | JavaScript 실행 (isolated world: DOM은 보이지만 페이지 전역 변수는 안 보임). 오래 걸리면 `timeout`(초, 기본 30, 최대 600). 페이지가 만든 변수·함수를 써야 하면 `world: "page"` (그 호출만 페이지 쪽에서 실행) |
| `browser_network` / `browser_network_detail` | 요청 목록(최근 500개, 30분) / 헤더·보낸 데이터·응답 본문. `telemetry: true`: 그 탭에서 본 봇 탐지·세션 녹화·분석·기타 수집 요청 분석 | `security: true`: 개발자 도구 보안 탭처럼 그 탭의 TLS·인증서 요약(메인 페이지 TLS 버전·암호·인증서 발급자·유효기간, https 사이트 목록, 혼합 콘텐츠, 낡은 TLS, 약한 암호, 만료·곧 만료되는 인증서). `browser_network_detail`에는 요청마다 [Security] 칸이 붙습니다. 브라우저가 알려 주는 정보라 페이지 안에서 아무것도 실행하지 않습니다.
| `browser_fingerprint` | 서버가 보는 그 슬롯의 연결 단계 모습: TLS 지문(JA4·JA3), HTTP/2 지문(아카마이 방식), User-Agent. 보이지 않는 탭에서 지문 확인 사이트(tls.peet.ws, 안 되면 tls.browserleaks.com, 사이트마다 8초)에 접속해 읽고 탭은 닫습니다. 평범한 데스크톱 크롬과 다른 점을 알려 줍니다. 확인 사이트에는 슬롯의 IP가 보입니다. |
| `browser_block` | 탭에서 요청 막기·해제 (CDP 단계, 페이지에 아무것도 넣지 않음). 주소 패턴이나 `signals`로 업체 이름("Hotjar")·종류(`replay` 세션 녹화, `analytics` 분석·광고, `bot` 봇 탐지, `other` 이름 없는 수집 주소). 페이지 요청·beacon·다른 사이트 iframe·전용/공유/서비스 워커까지 막고, 웹소켓은 CDP로 막을 수 없습니다. `quiet: true`면 실패 대신 빈 성공 응답을 줘서 페이지가 알아채지 못합니다. 업체 규칙은 지금 보고 있는 사이트 자체는 막지 않습니다. 사용자가 말할 때만, 그 세션이 살아 있는 동안만, 다른 에이전트에게도 표시 |
| `slot_send` / `slot_inbox` | 에이전트에게 메시지 (받는 쪽 슬롯 번호로, 다른 슬롯 담당에게도) / 받기 (`wait`: 오는 즉시 0.1초 안에 돌아옴, 최대 600초). `browser_wait` 중에 메시지가 오면 기다리기가 바로 멈춤 |
| `slot_pause` / `slot_resume` | 사용자가 "3번 멈춰"라고 할 때 슬롯 멈추기: 조작은 바로 모두 거절되고, 이미 하던 조작도 다음 키·마우스 입력 직전에 멈추고, 기다리기도 바로 끝남. 화면 읽기는 그대로 됨. 다시 시작하면 메시지로 에이전트를 바로 깨워서 화면을 다시 읽고 이어 감. 모든 Claude 세션에 적용 |

서브에이전트는 부모 세션의 MCP 프로세스를 같이 씁니다. 그래서 **서브에이전트마다 `agent` 이름을 따로 주십시오.** 여러 슬롯에 각각 다른 일을 시키면("3개 띄워서 네이버, 다음, 구글 뉴스") Claude가 기본으로 슬롯마다 서브에이전트를 띄워 병렬로 처리합니다. 하나씩 돌아가며 하지 않습니다.

## 상태줄

`cdpm statusline`은 한 줄을 출력하고 약 0.1초 만에 끝납니다 (로컬 기록부와 켜진 슬롯 포트의 탭만 빠르게 확인). 상태줄 켜기를 하면 3초마다 다시 그립니다.

```
CDPM  1 NAVER  2 쿠팡  3
```

켜진 슬롯을 번호 순서로 슬롯 색 번호로 보여 줍니다. 슬롯마다 마지막으로 조작한 탭의 페이지 제목이 보입니다 (에이전트 이름은 넣지 않으며, 빈 탭·새 탭만 남으면 번호만). 켜고 끄기, 작업관리자에서 강제 종료, Chrome 창을 직접 닫는 것(Windows)·Cmd+Q(맥)도 다음 갱신 때 바로 반영됩니다. 제목은 그 탭의 지금 제목입니다. 터미널 폭에 맞춰, 넘치면 제목을 점점 짧게 → 번호만 → 그래도 넘치면 `+N`으로 줄입니다 (ccstatusline이 알려 주는 폭 기준). 멈춘 슬롯(`slot_pause`·`cdpm pause`)은 번호가 슬롯 색 대신 흐린 회색으로 보입니다. 하나도 없으면 흐린 회색으로 `CDPM  -`를 보여 줍니다.

`cdpm install`이나 `cdpm statusline-setup`으로 켭니다 (위 "상태줄만 다시 설정"). 직접 넣으려면:

- **ccstatusline**: *Custom Command* 위젯에 `"C:\Program Files\nodejs\node.exe" "C:\경로\CDPM\dist\cli.js" statusline` (preserve colors 켜기)
- **기본 상태줄**: `~/.claude/settings.json`의 `statusLine.command`에 같은 명령

## CLI

```
cdpm                                MCP 서버 실행 (stdio)
cdpm install                        Claude Code에 등록하고 자동 설정까지 (설치 뒤 한 번)
cdpm setup                          상태줄·CLAUDE.md 규칙·cdpm-browser 서브에이전트 넣기 (--allow-tools: 권한 허용 목록도. 지웠던 것도 다시 넣음. 서버가 처음 켜질 때 자동으로도 함)
cdpm allow-tools                    Claude가 CDPM 도구를 매번 묻지 않고 쓰게 하기 (--off: 다시 묻게). 자동으로는 절대 하지 않음
cdpm unsetup                        CDPM이 넣은 위 설정 빼기
cdpm --version                      버전 보기
cdpm launch [슬롯...]                슬롯 켜기 (여러 개면 작은 번호부터, 번호 없으면 비어 있는 가장 작은 슬롯)
cdpm launch --headless [슬롯...]     창 없이 켜기
cdpm launch <슬롯> --incognito       시크릿: 빈 임시 프로필로 켜고 끄면 삭제
cdpm launch <슬롯> --browser brave   다른 크로미움 브라우저로 켜기 (brave · edge · chromium)
cdpm browser                        설치된 브라우저 보기
cdpm close <슬롯...> | --all         정상 종료
cdpm pause <슬롯...> | --all         멈추기: 그 슬롯의 에이전트 조작을 바로 모두 막음
cdpm resume <슬롯...> | --all        다시 시작: 기다리던 에이전트를 바로 깨움
cdpm purge <슬롯>                    꺼진 슬롯의 프로필(로그인 정보) 삭제
cdpm status                         슬롯 현황
cdpm observe [슬롯...] [--cols N]    옵저버 (탭 화면 실시간 보기·관리, --interval 초, --bg 배경, --device 이름|this, --port N, --stop: 끄기). 열린 옵저버가 있으면 그 자리에서 바꿈
cdpm serve [--slots 3-7] [--allow eval,upload]  내 다른 PC(같은 Tailscale 계정)가 이 PC 슬롯을 쓰게 열기, 창 없이 뒤에서 돎 (--status, --log, --stop). 폰 브라우저 옵저버: Tailscale 주소:14900 (--observe-port N|off)
cdpm remote                         내 기기와 cdpm serve 켜진 곳 보기 (cdpm remote name <기기> <짧은 이름>: 짧은 이름 붙이기)
cdpm statusline                     상태줄용 한 줄
cdpm statusline-setup               Claude Code 상태줄에 슬롯 표시 켜기 (원래 설정 백업)
```

## macOS

- 슬롯 실행·조작·네트워크·에이전트 대화·상태줄 등 기능은 Windows와 같습니다.
- 슬롯마다 Dock 아이콘이 Windows와 같은 슬롯 색·번호 아이콘으로 바뀝니다. Chrome의 CDP 명령 `Browser.setDockTile`을 쓰므로 앱을 복사하거나 서명을 바꾸지 않습니다. CDPM 밖에서 Chrome이 다시 켜지면 기본 아이콘으로 돌아가고, CDPM이 다음에 켜거나 붙을 때 다시 넣습니다. 이 코드는 macOS에서만 돕니다.
- 맥 방식대로, 창을 닫아도(빨간 X, Cmd+W) 슬롯은 남습니다. 상태줄에는 마지막으로 쓴 탭 제목이 계속 보이고, Cmd+Q로 Chrome을 끝내면 슬롯도 끝나고 상태줄에서 빠집니다. (Windows는 마지막 창을 닫으면 슬롯이 끝납니다.)
- macOS Chrome은 키 이벤트만으로는 `Cmd+A` 같은 편집 단축키가 동작하지 않으므로, `Meta+A`(전체 선택)·`Meta+Z`(되돌리기)·`Meta+←/→`·`Option+←/→` 등은 같은 키 이벤트에 Chrome 편집 명령을 함께 보냅니다. 사람이 그 키를 눌렀을 때와 같은 동작입니다.
- `<select>`는 화살표 키를 누르면 macOS 목록 창이 뜨므로, 항목 앞글자를 쳐서 고릅니다. 앞글자가 같은 항목이 먼저 있어 고르지 못하면 값을 직접 넣고 알려 줍니다.

## 저장 위치

Windows `%LOCALAPPDATA%\cdpm\`, macOS `~/Library/Application Support/cdpm/`, Linux `~/.cdpm/` (환경변수 `CDPM_HOME`으로 바꿀 수 있습니다)

| 경로 | 내용 |
|---|---|
| `registry.json` | 슬롯, 탭, 연 사람·마지막 행동, 요약, 요청 막기 규칙 |
| `messages\<슬롯>.jsonl` | 슬롯별 메시지 (1000줄 넘으면 최근 500줄) |
| `messages\<슬롯>.cursors.json` | 에이전트별로 어디까지 읽었는지 (최근 200명) |
| `locks\` | 탭 조작·슬롯 켜기/끄기 잠금 파일 (여러 Claude 세션이 같은 탭을 동시에 조작하거나 같은 슬롯을 동시에 켜고 끄지 않게. 조작이 끝나면 지워지고, 죽은 프로세스가 남긴 것은 1분마다 정리) |
| `auto-setup.json` | 자동 설정을 어느 버전까지 했는지, 어떤 항목을 넣었는지 (지운 항목을 되살리지 않으려고) |
| `profiles\<슬롯>\` | 슬롯별 Chrome 프로필 |
| `icons\<슬롯>.ico` | 작업표시줄 아이콘 |
| `config.json` | 선택: `{"chromePath": "...", "extraArgs": [], "slotTheme": false, "sync": true}` (`slotTheme: false` = 창을 슬롯 색으로 물들이지 않음, `sync: true` = 슬롯에서도 Google 계정 동기화를 켬) |

## CDPM이 하지 않는 것 / 막는 것

- User-Agent·지문 변경, 기기 에뮬레이션, Chrome 패치를 하지 않습니다. 페이지 스크립트도 바꾸지 않습니다.
- Claude Code 권한을 몰래 바꾸지 않습니다: 허용 목록은 사용자가 `cdpm allow-tools`를 실행할 때만 바뀝니다.
- 실행 인자는 `--remote-debugging-port`, `--user-data-dir`, `--no-first-run`, `--no-default-browser-check`, `--window-name=N번`뿐입니다 (헤드리스 요청 시 `--headless --window-size=1920,1080`, 사용자가 프록시를 부탁했을 때만 `--proxy-server`와 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` 추가). 헤드리스 Chrome은 User-Agent에 `HeadlessChrome`이 그대로 찍힙니다.
- 창 크기·위치·상태, 뷰포트, 확대 비율을 바꾸지 않습니다. 페이지가 클릭 때문에 전체 화면이 되면 바로 해제합니다.
- `Runtime.enable`을 쓰지 않고, 판단용 스크립트는 전부 isolated world에서 실행합니다.
- 슬롯이 켜져 있는 동안 Chrome이 업데이트되면(Windows는 `chrome.exe`를 바꿔치기) 옛 버전 Chrome이 화면 프로세스를 띄우지 못해 새 탭이 빈 채로 멈춥니다. CDPM이 실행 중인 버전과 설치된 버전을 비교해서(슬롯에 붙을 때, 그리고 10초마다 파일 정보만 봐서 `chrome.exe`가 바뀌었을 때) 다르면 그 슬롯을 새 버전으로 다시 켜고 탭을 순서대로 다시 엽니다(로그인 유지, 프록시 슬롯은 알리기만).
- Chrome 권한 요청 말풍선은 페이지가 아니라 브라우저 화면이라 스냅샷·스크린샷에 안 보이고 페이지 도구로 누를 수 없는데, 페이지는 그 답을 기다리며 멈춥니다. Windows에서는 CDPM이 이를 찾아서(슬롯 Chrome 창에 딸린 작은 창 중 제목에 탭의 사이트 주소가 들어간 것. 번역·비밀번호 저장 말풍선은 걸러지고 Chrome 언어와 상관없음) 결과 머리말로 알리고, `browser_wait` 중이면 뜨는 즉시 멈추고, Claude가 `browser_permission`으로 버튼을 누릅니다(UI Automation. 창이 최소화되거나 가려져 있어도 됨). 사용자가 시키지 않은 카메라·마이크·위치 허용은 먼저 물어봅니다.
- 알림창(alert/confirm/prompt/beforeunload)을 정해진 규칙으로 자동 처리하지 않습니다. 떠 있으면 알리고, Claude가 내용을 보고 `browser_dialog`로 직접 확인·취소합니다. 사용자가 시키지 않은 되돌릴 수 없는 일(결제·삭제 등)을 확정하는 창일 때만 먼저 물어봅니다.
- 거부하는 동작: `mailto:`·`tel:`·앱 전용 주소로 클릭·이동·켜면서 열기·새 탭 열기(다른 프로그램 실행), `<select>` 클릭(목록 창), `Ctrl+C/X/V`·`Shift+Insert`(사용자 클립보드)
- 사람이 직접 누른 것은 평소처럼 뜹니다. **에이전트가 조작하는 그 순간에만** OS 창이 뜨지 않게 합니다:
  - 파일 선택 창: 클릭뿐 아니라 키(파일 칸에서 Enter 등)나 폼 제출 등 어떤 조작으로 열려도 가로채고, `browser_upload`로 넣으라고 알립니다.
  - 인쇄: 페이지가 `window.print()`를 부르면 인쇄 미리보기가 뜨고, 닫힐 때까지 그 탭은 입력에 답하지 않습니다. CDPM은 페이지의 `print`를 바꾸지 않고(페이지가 알아챌 수 있으므로) 미리보기를 닫지도 않습니다. 조작 도중 뜨면 기다리지 않고 바로 알리고, 떠 있는 동안 머리말에 어느 탭인지 보여 주어 에이전트가 사용자에게 알립니다. `browser_wait`도 뜨는 순간 멈춥니다. PDF가 필요하면 `browser_pdf`.
  - 날짜·시간·색 칸은 누르면 선택 창이 뜨므로 클릭하지 않고, `browser_type`으로 값을 넣습니다 (색은 `#ff0000` 형식).
  - `Ctrl+S`·`Ctrl+O`·`Ctrl+P` 같은 Chrome 단축키는 CDP로 보낸 키로는 동작하지 않으므로 저장·열기·인쇄 창이 뜨지 않습니다.
- 알려진 한계: 버튼 안의 JS가 `mailto:` 같은 외부 프로그램 주소로 이동하는 것은 미리 막지 못합니다 (링크 주소는 막음). 아이디·비밀번호를 묻는 HTTP 인증 창은 에이전트가 채울 수 없습니다.
- 파일 응답으로 이동해서 다운로드가 시작되면 파일 이름과 함께 알려 줍니다 (Chrome 기본 다운로드 폴더에 저장됩니다).

## 검증

- 단위 테스트 96개, 통합 테스트 66개 (`npm test`, `npm run test:integration` — 테스트 포트 29222~로 진짜 Chrome 사용)
- 오래 켜 두기 시험 (`npm run test:long`, 약 20분): 화면을 계속 새로 그리는 SPA에서 반복마다 새 에이전트 이름으로 4,000회 → CDPM 서버 힙은 일정한 범위(26~39MB) 안에서만 오르내리고 계속 늘지 않음, 페이지는 요소 1,421개·JS 힙 0.8MB 그대로. 세션 3개가 한 슬롯을 600회씩 동시에 사용(탭 1,800개 열고 닫기, 중간에 슬롯 3번 재시작) → 세션마다 힙 약 20MB 그대로, 남은 잠금 파일·탭 없음.
- 서브에이전트 15명이 슬롯 30개를 동시에 쓰는 실사용 테스트: 테스트 전후로 창 30개 위치·크기·상태, 탭 52개 뷰포트(`innerWidth×innerHeight`), 확대 비율이 모두 그대로임을 확인

## 라이선스

MIT
