// 이 프로세스가 어떤 모양으로 도는지.

/** 창용 연결(relay.ts)이 띄운 엔진인지: 업데이트되면 연결 쪽이 새 엔진으로 갈아타므로 "다시 연결하라"는 안내를 하지 않는다 */
export function isManagedEngine(): boolean { return process.env.CDPM_ENGINE === '1'; }
