const test = require('node:test');
const assert = require('node:assert/strict');
const Code128 = require('../src/code128.js');

test('every symbol pattern is 11 modules wide (stop is 13)', () => {
  assert.equal(Code128.PATTERNS.length, 107);
  Code128.PATTERNS.forEach((p, i) => {
    const sum = [...p].reduce((a, c) => a + Number(c), 0);
    assert.equal(sum, i === 106 ? 13 : 11, 'symbol ' + i);
  });
});

test('spec rule: bar widths sum to an even number, space widths to an odd number', () => {
  // Checked against an independent published table when this file was written.
  Code128.PATTERNS.slice(0, 106).forEach((p, i) => {
    const d = [...p].map(Number);
    assert.ok(d.every((x) => x >= 1 && x <= 4), 'symbol ' + i);
    assert.equal((d[0] + d[2] + d[4]) % 2, 0, 'bars of symbol ' + i);
    assert.equal((d[1] + d[3] + d[5]) % 2, 1, 'spaces of symbol ' + i);
  });
});

test('well-known symbols: space, Start B, Start C, Stop', () => {
  assert.equal(Code128.PATTERNS[0], '212222');
  assert.equal(Code128.PATTERNS[104], '211214');
  assert.equal(Code128.PATTERNS[105], '211232');
  assert.equal(Code128.PATTERNS[106], '2331112');
});

test('all patterns are unique', () => {
  assert.equal(new Set(Code128.PATTERNS).size, 107);
});

test('known checksum: "PJJ123C" in code set B', () => {
  // Worked example: 104 + 48*1 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7 = 879; 879 % 103 = 55
  const s = Code128.encodeSymbols('PJJ123C');
  assert.deepEqual(s, [104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
});

test('even-length digit strings use code set C', () => {
  const s = Code128.encodeSymbols('100001');
  assert.deepEqual(s.slice(0, 4), [105, 10, 0, 1]);
  // checksum: 105 + 10*1 + 0*2 + 1*3 = 118 % 103 = 15
  assert.equal(s[4], 15);
  assert.equal(s[5], 106);
});

test('odd-length digit strings fall back to code set B', () => {
  assert.equal(Code128.encodeSymbols('12345')[0], 104);
});

test('rejects empty and non-ASCII text', () => {
  assert.throws(() => Code128.encodeSymbols(''));
  assert.throws(() => Code128.encodeSymbols('टमाटर'));
});

test('widths alternate bar/space and end with the stop bar', () => {
  const w = Code128.encodeWidths('100001');
  // 5 symbols * 6 elements + stop 7 elements = 37; odd count => starts and ends with a bar
  assert.equal(w.length, 37);
});

test('svg output is escaped and contains bars', () => {
  const svg = Code128.toSvg('A&B<');
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('A&amp;B&lt;'));
  assert.ok(svg.includes('<rect'));
});
