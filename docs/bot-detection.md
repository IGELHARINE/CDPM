# Bot-detection test results

[한국어](#한국어)

![CDPM vs. bot detection](media/bot-tests.png)

**Setup.** 2026-11-30, macOS, Google Chrome 158, one residential IP. CDPM 0.1.25 drove the slots over its MCP tools (`browser_navigate`, `browser_text`, `browser_screenshot`). Each page was opened in a fresh tab, given about 12 seconds, then read. No extensions, no user-agent or fingerprint changes, no stealth patches: CDPM starts plain Chrome without `--enable-automation`, sends input with `Input.dispatch*Event`, never calls `Runtime.enable`, and runs its own scripts in an isolated world.

## Windowed slot (normal use)

| Site | Result |
|---|---|
| [Ticketlink](https://www.ticketlink.co.kr/) (home, category, search) | All three pages load normally; searching "밴드" returns 597 results. No block or challenge page. |
| [bot.sannysoft.com](https://bot.sannysoft.com/) | Intoli table all passed (WebDriver missing, Chrome present, plugins, languages, WebGL). Fingerprint Scanner tests: 20 of 20 `ok`. |
| [rebrowser bot-detector](https://bot-detector.rebrowser.net/) | 17 green, 0 red, including `runtimeEnableLeak`, `navigatorWebdriver`, `cdpBindingGlobals`, `headless`, `workerConsistency`, `nativeTampering`. The 4 white rows are tests that only run when a script calls a specific function in the page (CDPM does not). |
| [CreepJS](https://abrahamjuliot.github.io/creepjs/) | 0% headless, 0% stealth (31% "like headless"). |
| [BrowserScan](https://www.browserscan.net/bot-detection) | **Normal** (WebDriver, User-Agent, CDP, Navigator). |
| [deviceandbrowserinfo](https://deviceandbrowserinfo.com/are_you_a_bot) | **You are human** (`isBot: false`, `isAutomatedWithCDP: false`). |
| [Fingerprint Pro playground](https://demo.fingerprint.com/playground) | Bot: not detected. Browser tampering: not detected. Developer tools: not detected. |
| [Cloudflare challenge (scrapingcourse)](https://www.scrapingcourse.com/cloudflare-challenge) | Passed without any click ("You bypassed the Cloudflare challenge"). |
| [nowsecure.nl](https://nowsecure.nl/) (Cloudflare Turnstile) | **Not passed automatically.** The "verify you are human" checkbox was shown. It was not clicked: solving CAPTCHAs is left to the user. |

## Headless slot (`headless: true`)

Headless Chrome announces itself: its user agent says `HeadlessChrome` and its screen is 800×600. CDPM does not hide this (it does not change the user agent or fingerprint), so most detectors flag it:

| Site | Result |
|---|---|
| Ticketlink | Loads normally. |
| bot.sannysoft.com | 18 of 20 (`HEADCHR_UA`, `CHR_MEMORY` fail). |
| rebrowser bot-detector | `headless` red (HeadlessChrome in the user agent); screen 800×600 flagged. Other checks green. |
| CreepJS | 67% headless. |
| BrowserScan | **Robot**. |
| deviceandbrowserinfo | Bot (bot user agent). |
| Fingerprint Pro playground | Bad bot (`headless_chrome`). |
| Cloudflare challenge | Stuck on "Performing security check". |

Use a windowed slot for sites that check for bots. Headless is fine for sites that don't.

## What this does not mean

These are one run from one IP. Detection also looks at IP reputation, request rate and behavior: many slots hitting the same site at once (for example nine slots searching Google together) still get rate limits and CAPTCHAs. CDPM reports bot-detection and session-recording scripts it sees (`[signal]` lines) but does not try to defeat them.

---

## 한국어

**조건.** 2026-11-30, macOS, Google Chrome 158, 가정용 IP 하나. CDPM 0.1.25의 MCP 도구로 열고 읽었습니다. 각 페이지를 새 탭에서 열고 약 12초 뒤에 읽었습니다. 확장 프로그램·User-Agent 변경·지문 위장 없이 평범한 Chrome입니다 (`--enable-automation` 없음, 입력은 `Input.dispatch*Event`, `Runtime.enable` 안 씀, 페이지를 읽는 스크립트는 격리된 공간에서 실행).

**창 모드 슬롯 (평소 쓰는 방식)**: 티켓링크(메인·분류·검색) 정상, bot.sannysoft.com 전부 통과(20/20), rebrowser 초록 17·빨강 0, CreepJS headless 0%·stealth 0%, BrowserScan "Normal", deviceandbrowserinfo "You are human", Fingerprint 봇·변조 감지 안 됨, Cloudflare 챌린지(scrapingcourse) 클릭 없이 통과. **nowsecure.nl(Cloudflare Turnstile)은 "사람인지 확인" 칸이 떠서 자동으로 통과하지 못했습니다** (CAPTCHA는 사용자가 푸는 것으로 두고 누르지 않았습니다).

**창 없는 슬롯 (headless)**: Chrome이 User-Agent에 `HeadlessChrome`을 넣고 화면이 800×600이라 대부분의 탐지에 걸립니다 (BrowserScan "Robot", Fingerprint "headless_chrome", CreepJS headless 67%, Cloudflare 챌린지 통과 못 함). 티켓링크는 정상으로 열렸습니다. 봇을 검사하는 사이트에는 창 모드 슬롯을 쓰세요.

한 번, IP 하나로 한 결과입니다. 탐지는 IP 평판·요청 속도·행동도 봅니다. 여러 슬롯이 같은 사이트를 동시에 두드리면 여전히 속도 제한이나 CAPTCHA를 만납니다.
