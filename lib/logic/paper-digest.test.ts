import { describe, expect, it } from 'vitest';
import { paperAlertText, paperSubjectDate, splitPaperDigest, splitPlain } from './paper-digest';

const D = '2026-12-20';

describe('paperSubjectDate', () => {
  it('S1 exact subject only', () => {
    expect(paperSubjectDate('[Paper Digest] 2026-12-20')).toBe(D);
    expect(paperSubjectDate('[paper digest] 2026-12-20 ')).toBe(D);
    expect(paperSubjectDate('Re: [Paper Digest] 2026-12-20')).toBeNull();
    expect(paperSubjectDate('[Paper Digest] 2026-02-30')).toBeNull();
    expect(paperSubjectDate('[Paper Digest] 2026-12-20 extra')).toBeNull();
    expect(paperSubjectDate('[Paper Digest]2026-12-20')).toBeNull();
  });
});

describe('splitPaperDigest', () => {
  it('S2 header merged with the first paper', () => {
    expect(splitPaperDigest('오늘의 논문 2편\n\nA 본문\n=====\nB 본문', D)).toEqual([`📚 ${D} 오늘의 논문 2편\n\nA 본문`, 'B 본문']);
  });
  it('S3 header-only first piece is merged into the next', () => {
    expect(splitPaperDigest('오늘의 논문 2편\n=====\nA\n=====\nB', D)).toEqual([`📚 ${D} 오늘의 논문 2편\n\nA`, 'B']);
  });
  it('S4 CRLF, separator variants', () => {
    expect(splitPaperDigest('오늘의 논문 2편\r\n=====\r\nA\r\n  =======  \r\nB', D)).toHaveLength(2);
    const four = splitPaperDigest('A\n====\nB', D);
    expect(four).toHaveLength(1);
    expect(four[0]).toContain('====');
    expect(splitPaperDigest('x ===== y', D)).toHaveLength(1);
  });
  it('S5 empty pieces dropped', () => {
    expect(splitPaperDigest('오늘의 논문 1편\n=====\n\n=====\nA\n=====\n', D)).toEqual([`📚 ${D} 오늘의 논문 1편\n\nA`]);
  });
  it('S6 no header', () => {
    expect(splitPaperDigest('A\n=====\nB', D)).toEqual([`📚 ${D} 논문 다이제스트\n\nA`, 'B']);
  });
  it('S9 empty body', () => {
    expect(splitPaperDigest('', D)).toEqual([`📚 ${D} 논문 다이제스트 (본문 없음)`]);
    expect(splitPaperDigest(' \n=====\n ', D)).toEqual([`📚 ${D} 논문 다이제스트 (본문 없음)`]);
  });
  it('S10 message cap', () => {
    const body = Array.from({ length: 100 }, (_, i) => `p${i}`).join('\n=====\n');
    const msgs = splitPaperDigest(body, D);
    expect(msgs).toHaveLength(40);
    expect(msgs[39]).toBe('(이하 61개 메시지 생략 — Gmail 원문 확인)');
  });
  it('S11 truncation notice stays last, also under the cap', () => {
    const msgs = splitPaperDigest('A\n=====\nB', D, { truncated: true });
    expect(msgs).toHaveLength(3);
    expect(msgs[2]).toContain('paper-digest/sent');
    const body = Array.from({ length: 100 }, (_, i) => `p${i}`).join('\n=====\n');
    const capped = splitPaperDigest(body, D, { truncated: true });
    expect(capped).toHaveLength(40);
    expect(capped[39]).toContain('paper-digest/sent');
    expect(capped[38]).toContain('메시지 생략');
  });
  it('S12 deterministic; alert text escapes and omits inputs', () => {
    const body = 'A\n=====\n' + 'x '.repeat(5000);
    expect(splitPaperDigest(body, D)).toEqual(splitPaperDigest(body, D));
    const t = paperAlertText('failed', D, '1/3 · <b>x');
    expect(t).toContain('&lt;b&gt;');
    expect(t).not.toContain('<b>');
    expect(t.includes('\n')).toBe(false);
  });
});

describe('splitPlain', () => {
  it('S7 long piece breaks at paragraph ends', () => {
    const paras = Array.from({ length: 9 }, (_, i) => String(i).repeat(999));
    const chunks = splitPlain(paras.join('\n\n'));
    expect(chunks).toHaveLength(3);
    chunks.forEach((c, i) => {
      expect(c.length).toBeLessThanOrEqual(4000);
      expect(c.endsWith(paras[i * 3 + 2])).toBe(true);
    });
    expect(chunks.join('').replace(/\s/g, '')).toBe(paras.join('').replace(/\s/g, ''));
  });
  it('S8 hard cuts, surrogates, blank', () => {
    expect(splitPlain('x'.repeat(9000)).map((c) => c.length)).toEqual([4000, 4000, 1000]);
    const emoji = splitPlain('a' + '😀'.repeat(3000));
    for (const c of emoji) {
      expect(c.length).toBeLessThanOrEqual(4000);
      expect(/[\ud800-\udbff]$/.test(c)).toBe(false);
      expect(/^[\udc00-\udfff]/.test(c)).toBe(false);
    }
    expect(emoji.join('')).toBe('a' + '😀'.repeat(3000));
    expect(splitPlain('  ')).toEqual([]);
  });
});
