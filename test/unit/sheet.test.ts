// 시트 도구(browser_sheet)의 순수 계산: 주소, R1C1 → A1, 구글 복사 데이터 풀기, 탭 구분 글, 병합 HTML
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { colName, colNum, htmlMerges, parseCell, parseTsv, r1c1ToA1, rangeFrom, splitRange, toTsv, unRle } from '../../src/page/sheet.js';
import { charKey } from '../../src/page/keys.js';

describe('시트 주소', () => {
  it('열 글자 ↔ 번호', () => {
    for (const [s, n] of [['A', 1], ['Z', 26], ['AA', 27], ['AZ', 52], ['BA', 53], ['ZZ', 702], ['AAA', 703]] as const) {
      assert.equal(colNum(s), n);
      assert.equal(colName(n), s);
    }
  });
  it('칸·범위·시트 이름', () => {
    assert.deepEqual(parseCell('$C$12'), { c: 3, r: 12 });
    assert.equal(parseCell('C'), undefined);
    assert.deepEqual(splitRange('b2:d5'), { addr: 'B2:D5' });
    assert.deepEqual(splitRange('시트1!b2'), { sheet: '시트1', addr: 'B2' });
    assert.deepEqual(splitRange("'My ''x'' sheet'!A1:B2"), { sheet: "My 'x' sheet", addr: 'A1:B2' });
    assert.equal(rangeFrom('B2', 1, 1), 'B2');
    assert.equal(rangeFrom('B2', 5, 4), 'B2:E6');
    assert.equal(rangeFrom('Y10', 1, 3), 'Y10:AA10');
  });
});

describe('R1C1 → A1 (구글 복사 데이터의 수식)', () => {
  it('상대·절대·섞인 참조', () => {
    assert.equal(r1c1ToA1('=SUM(R[-4]C[0]:R[-2]C[0])', 5, 6), '=SUM(F1:F3)');
    assert.equal(r1c1ToA1('=R1C6*2', 5, 7), '=$F$1*2');
    assert.equal(r1c1ToA1('=R2C[-2]+R[-2]C6', 5, 8), '=F$2+$F3');
    assert.equal(r1c1ToA1('=SUM(RC[-3]:RC[-1])', 4, 6), '=SUM(C4:E4)');
    assert.equal(r1c1ToA1('=R[-1]C', 5, 2), '=B4');
  });
  it('시트 이름·글·함수 이름은 그대로', () => {
    assert.equal(r1c1ToA1("='매출'!R10C6", 2, 2), "='매출'!$F$10");
    assert.equal(r1c1ToA1('="R1C1 텍스트 ""RC"""&R1C1', 3, 3), '="R1C1 텍스트 ""RC"""&$A$1');
    assert.equal(r1c1ToA1('=ROUND(COUNT(R1C1:R3C1),0)', 5, 5), '=ROUND(COUNT($A$1:$A$3),0)');
    assert.equal(r1c1ToA1('=VLOOKUP("3월",\'매출\'!R4C2:R9C6,5,FALSE)', 6, 2), '=VLOOKUP("3월",\'매출\'!$B$4:$F$9,5,FALSE)');
  });
  it('행 전체·열 전체', () => {
    assert.equal(r1c1ToA1('=SUM(R2:R5)', 1, 1), '=SUM($2:$5)');
    assert.equal(r1c1ToA1('=SUM(C[0]:C[1])', 1, 3), '=SUM(C:D)');
  });
});

describe('구글 복사 데이터', () => {
  it('반복 줄임 풀기', () => {
    assert.deepEqual(unRle([-6, 194, -4, 203]), [194, 194, 194, 194, 194, 194, 203, 203, 203, 203]);
    assert.deepEqual(unRle([0, 1, 2]), [0, 1, 2]);
    assert.deepEqual(unRle([-3, 0, 5]), [0, 0, 0, 5]);
    assert.deepEqual(unRle(undefined), []);
  });
  it('병합 HTML → [행, 열, 행 수, 열 수]', () => {
    const html = '<table><tr><td rowspan="1" colspan="4">가</td></tr><tr><td></td><td></td><td></td><td></td></tr><tr><td rowspan="3" colspan="1">세1</td><td></td><td rowspan="2" colspan="2">전1</td></tr><tr><td></td></tr><tr><td></td><td></td><td></td></tr></table>';
    assert.deepEqual(htmlMerges(html), [[0, 0, 1, 4], [2, 0, 3, 1], [2, 2, 2, 2]]);
    assert.deepEqual(htmlMerges('<table><tr><td>a</td></tr></table>'), []);
  });
});

describe('탭 구분 글', () => {
  it('칸 안 줄바꿈·따옴표·탭이 그대로 오간다', () => {
    const rows = [['이름', '메모', '수'], ['철수', '첫줄\n둘째줄', 3], ['영희', '그는 "안녕"', null], ['"인용"', 'a\tb', true]];
    const tsv = toTsv(rows);
    assert.deepEqual(parseTsv(tsv), [['이름', '메모', '수'], ['철수', '첫줄\n둘째줄', '3'], ['영희', '그는 "안녕"', ''], ['"인용"', 'a\tb', 'TRUE']]);
  });
  it('구글이 내주는 복사 글 읽기', () => {
    assert.deepEqual(parseTsv('줄바꿈\t"첫줄\n둘째줄"\n따옴표\t그는 "안녕" 했다'), [['줄바꿈', '첫줄\n둘째줄'], ['따옴표', '그는 "안녕" 했다']]);
    assert.deepEqual(parseTsv('\t\t\n\ta\t'), [['', '', ''], ['', 'a', '']]);
  });
});

describe('입력 글자', () => {
  it('탭 문자는 Tab 키 (글자를 넣지 않음)', () => {
    const k = charKey('\t');
    assert.equal(k.def.key, 'Tab');
    assert.equal(k.def.text, '');
  });
});
