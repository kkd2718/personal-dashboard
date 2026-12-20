// Spec: docs/plans/paper-digest.md
import { escapeHtml } from '@/lib/telegram/format';

export const PAPER_SUBJECT_RE = /^\s*\[Paper Digest\]\s+(\d{4}-\d{2}-\d{2})\s*$/i;
export const PAPER_SEPARATOR_RE = /^[ \t]*={5,}[ \t]*$/;
export const PAPER_HEADER_RE = /^오늘의 논문\s*\d+\s*편/;
export const PAPER_MSG_MAX = 4000; // below Telegram's 4096 (UTF-16 units)
export const PAPER_MAX_MESSAGES = 40;
export const PAPER_BODY_MAX = 60_000;
export const PAPER_SENT_KEY = 'paper:sent';
export const PAPER_LAST_DATE_KEY = 'paper:lastDate';
export const paperProgressKey = (messageId: string) => `paper:progress:${messageId}`;
export const paperAlertKey = (date: string, kind: 'missing' | 'failed') => `paper:alert:${date}:${kind}`;

export interface PaperProgress {
  sent: number;
  total: number;
  failures: number;
}

/** Date of an exact `[Paper Digest] YYYY-MM-DD` subject, or null (also for impossible dates). */
export function paperSubjectDate(subject: string): string | null {
  const m = PAPER_SUBJECT_RE.exec(subject);
  if (!m) return null;
  const d = new Date(`${m[1]}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === m[1] ? m[1] : null;
}

/** Plain-text splitter (no tag handling): prefers paragraph, then line, then word breaks; never leaves a lone surrogate. */
export function splitPlain(text: string, max = PAPER_MSG_MAX): string[] {
  let rest = text.trim();
  if (!rest) return [];
  const out: string[] = [];
  const half = max / 2;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut < half) cut = rest.lastIndexOf('\n', max);
    if (cut < half) cut = rest.lastIndexOf(' ', max);
    if (cut < half) cut = max;
    const prev = rest.charCodeAt(cut - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) cut--;
    const chunk = rest.slice(0, cut).trimEnd();
    if (chunk) out.push(chunk);
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) out.push(rest);
  return out;
}

/** Digest body -> ordered Telegram messages. Deterministic: relay resume relies on identical output per input. */
export function splitPaperDigest(body: string, date: string, opts?: { truncated?: boolean }): string[] {
  const truncated = opts?.truncated === true;
  const notice = '(본문이 길어 뒷부분이 생략됐어요 — Gmail 라벨 paper-digest/sent에서 원문 확인)';
  const pieces: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    const t = cur.join('\n').trim();
    if (t) pieces.push(t);
    cur = [];
  };
  for (const line of body.replace(/\r\n|\r/g, '\n').split('\n')) {
    if (PAPER_SEPARATOR_RE.test(line)) flush();
    else cur.push(line);
  }
  flush();

  if (pieces.length === 0) return [`📚 ${date} 논문 다이제스트 (본문 없음)`, ...(truncated ? [notice] : [])];

  const lines = pieces[0].split('\n');
  if (PAPER_HEADER_RE.test(lines[0])) {
    lines[0] = `📚 ${date} ${lines[0].trim()}`;
    pieces[0] = lines.join('\n');
    if (lines.length === 1 && pieces.length > 1) {
      pieces[1] = `${pieces[0]}\n\n${pieces[1]}`;
      pieces.shift();
    }
  } else {
    pieces[0] = `📚 ${date} 논문 다이제스트\n\n${pieces[0]}`;
  }

  let msgs = pieces.flatMap((p) => splitPlain(p));
  // The truncation notice always stays last, so it reserves its slot before the cap applies.
  const limit = PAPER_MAX_MESSAGES - (truncated ? 1 : 0);
  if (msgs.length > limit) {
    const total = msgs.length;
    msgs = [...msgs.slice(0, limit - 1), `(이하 ${total - (limit - 1)}개 메시지 생략 — Gmail 원문 확인)`];
  }
  if (truncated) msgs.push(notice);
  return msgs;
}

/** One-line CC-bot alert (HTML). Never carries subject or body; dynamic parts are escaped. */
export function paperAlertText(kind: 'missing' | 'failed' | 'not-configured', date: string, detail?: string): string {
  const d = escapeHtml(date);
  if (kind === 'missing') return `📭 논문 다이제스트: 오늘(${d}) 메일이 아직 안 왔어요`;
  if (kind === 'failed') return `⚠️ 논문 다이제스트 전송 실패 (${d}${detail ? ` · ${escapeHtml(detail)}` : ''}) — 자동 재시도 중`;
  return `⚠️ 논문 봇 미설정 (PAPER_BOT_TOKEN/PAPER_CHAT_ID) — ${d} 다이제스트 대기 중`;
}
