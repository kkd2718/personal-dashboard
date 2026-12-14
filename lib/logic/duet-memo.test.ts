import { describe, expect, it } from 'vitest';
import { cleanMemoBody, isMemoSubject, isOwnerAddress, memoText, planMemos, type MemoMail } from './duet-memo';

const mail = (o: Partial<MemoMail> & { messageId: string }): MemoMail => ({
  threadId: 't', from: 'me@x.com', subject: '[CC] ok', body: '', sentAt: '2026-12-14T00:00:00Z', ...o,
});

describe('duet memo logic', () => {
  it('D1 isMemoSubject', () => {
    expect(isMemoSubject('[CC] 회의')).toBe(true);
    expect(isMemoSubject('  [cc]x')).toBe(true);
    expect(isMemoSubject('Re: [CC] 회의')).toBe(false);
    expect(isMemoSubject('CC 회의')).toBe(false);
    expect(isMemoSubject('[CC2] x')).toBe(false);
  });

  it('D2 isOwnerAddress is an exact match', () => {
    const o = ['me@x.com'];
    expect(isOwnerAddress('Me <ME@x.com>', o)).toBe(true);
    expect(isOwnerAddress('me@x.com.evil.org', o)).toBe(false);
    expect(isOwnerAddress('evil-me@x.com', o)).toBe(false);
    expect(isOwnerAddress('x.com', o)).toBe(false);
  });

  it('D3 quoted replies are cut', () => {
    expect(cleanMemoBody('할 일\n\n2026년 12월 14일 (월) 오전 6:30, 홍길동 <a@b.com>님이 작성:\n> 원문')).toBe('할 일');
    expect(cleanMemoBody('note\nOn Mon, Dec 14, 2026 at 6:30 AM\nKim <k@x.org> wrote:\n> q')).toBe('note');
  });

  it('plain "작성:" / "wrote:" lines are content, not quote headers', () => {
    expect(cleanMemoBody('리비전 응답서 작성:\n- 리뷰어1 코멘트')).toBe('리비전 응답서 작성:\n- 리뷰어1 코멘트');
    expect(memoText({ subject: '[CC] 할 일', body: '' })).toBe('할 일\n#duet');
    expect(memoText({ subject: '[CC] x', body: '응답서 작성:\n- A\n- B' })).toBe('x\n응답서 작성:\n- A\n- B\n#duet');
    expect(cleanMemoBody('hi\nKim <k@x.org> wrote:\n> q')).toBe('hi');
  });

  it('D4 forwarded content is cut', () => {
    expect(cleanMemoBody('메모\n---------- Forwarded message ---------\nFrom: x@y.com\n본문')).toBe('메모');
  });

  it('D5 signature, footer, blank runs', () => {
    expect(cleanMemoBody('a\n-- \n서명')).toBe('a');
    expect(cleanMemoBody('a\nSent from my iPhone')).toBe('a');
    expect(cleanMemoBody('a\n\n\n\nb')).toBe('a\n\nb');
  });

  it('D6 attachment names are stripped per line, newlines kept', () => {
    expect(cleanMemoBody('CV.pdf 확인\n둘째 줄')).toBe('확인\n둘째 줄');
  });

  it('D7 cap after cleaning', () => {
    const out = cleanMemoBody('가'.repeat(3000));
    expect(out).toHaveLength(2000);
    expect(out.endsWith('…')).toBe(true);
  });

  it('D8 memoText', () => {
    expect(memoText({ subject: '[CC] 논문 리비전 @cac #급함', body: '' })).toBe('논문 리비전 @cac #급함\n#duet');
    expect(memoText({ subject: '[CC]', body: '  ' })).toBeNull();
    expect(memoText({ subject: '[CC] a', body: 'b #duet' })).toBe('a\nb #duet');
    expect(memoText({ subject: '[CC] 같은 줄', body: '같은 줄\n다음' })).toBe('같은 줄\n다음\n#duet');
  });

  it('D9 planMemos', () => {
    const owners = ['me@x.com'];
    const plan = planMemos(
      [
        mail({ messageId: 'm1' }),
        mail({ messageId: 'm2', from: 'evil@x.org' }),
        mail({ messageId: 'm3', subject: 'hi' }),
        mail({ messageId: 'm4', subject: '[CC]' }),
        mail({ messageId: 'm5' }),
        mail({ messageId: 'm5' }),
      ],
      ['m1'],
      owners
    );
    expect(plan.create.map((c) => c.mail.messageId)).toEqual(['m5']);
    expect(plan.skipped).toEqual([
      { messageId: 'm1', reason: 'duplicate' },
      { messageId: 'm2', reason: 'not-owner' },
      { messageId: 'm3', reason: 'not-memo-subject' },
      { messageId: 'm4', reason: 'empty' },
      { messageId: 'm5', reason: 'duplicate' },
    ]);
  });
});
