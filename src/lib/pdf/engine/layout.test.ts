import { describe, expect, it } from 'vitest';
import { layoutLines } from './layout';

const measure = (s: string) => s.length * 10; // 10 units per character

describe('layoutLines', () => {
  it('keeps explicit line breaks and does not wrap without a width', () => {
    expect(layoutLines('one two\nthree\r\nfour', null, measure)).toEqual([
      'one two',
      'three',
      'four',
    ]);
  });

  it('wraps greedily at spaces within the width', () => {
    expect(layoutLines('aa bb cc dd', 50, measure)).toEqual(['aa bb', 'cc dd']);
    expect(layoutLines('aa bb cc', 80, measure)).toEqual(['aa bb cc']);
  });

  it('breaks words longer than the box', () => {
    expect(layoutLines('abcdefgh ij', 30, measure)).toEqual(['abc', 'def', 'gh', 'ij']);
  });

  it('wraps each paragraph separately', () => {
    expect(layoutLines('aa bb\ncc', 30, measure)).toEqual(['aa', 'bb', 'cc']);
  });
});
