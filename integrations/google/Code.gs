/**
 * Command Center — Google sync.
 *
 * One copy of this script per Google account (each tagged with its own ACCOUNT
 * label in Script Properties). Pushes calendar events + candidate reviewer mail
 * to POST /api/google/sync. Reading needs no OAuth client — this script runs
 * entirely inside the user's own Google account using CalendarApp/GmailApp, and
 * only ever sends data outward over HTTPS with a bearer token. (Only Telegram's
 * /cal writes to Google Calendar, via a separate OAuth client — docs/SETUP.md §10.)
 *
 * Never logs CC_TOKEN or any mail/event body — only the HTTP response status.
 *
 * Script Properties (Project Settings > Script Properties):
 *   CC_URL         e.g. https://your-app.vercel.app
 *   CC_TOKEN       GOOGLE_SYNC_TOKEN from the app's .env.local / Vercel env
 *   ACCOUNT        a short label for this account, e.g. 'main' or 'lab'
 *   CALENDAR_IDS   comma-separated calendar ids (default: 'primary')
 *   GMAIL_QUERY    Gmail search query for candidate reviewer mail (default below)
 *   DAYS_BACK      how many days of past calendar events to sync (default 7)
 *   DAYS_AHEAD     how many days of future calendar events to sync (default 60)
 *   WRITE_DEADLINES 'true' on ONE account only: mirror the dashboard's due dates
 *                  (paper revisions, accepted reviews, other deadlines) into this
 *                  account's default calendar as all-day events tagged [CC:...]
 *   WORK_SHEET_ID  (optional, opt-in) id of the clinic's shared shift sheet. Unset = no
 *                  work sync and no `work` key in the payload.
 *   WORK_NAME      the name cell of YOUR row in that sheet. Only that row is read; only
 *                  {date, code} pairs are sent (never the name or other rows).
 *   WORK_MONTHS_BACK months before the current one to read (default 1)
 *   WRITE_SUMMARY  'true' on ONE account (main) only: overwrite one Google Doc with the dashboard
 *                  state summary twice a day (GET /api/google/summary)
 *   SUMMARY_DOC_ID managed by the script (set on first run); clear it to create a new Doc
 *   SUMMARY_TITLE  optional Doc title (default 'Command Center 요약 (자동)')
 *   DUET_MEMO      'true' on ONE account (main) only: turn self-sent '[CC] ...' mails into dashboard
 *                  memos on the 5-minute triage run (needs Services > Gmail API enabled)
 *   MEMO_SOURCE    'sent' (default, mail to yourself) or 'drafts'
 *   MEMO_LABEL     label added to handled threads (default 'cc-memo/done'; 'none' = no label)
 *   MEMO_ALIASES   optional comma list of your send-as addresses besides the account's own
 *   MEMO_LAST      managed by the script (epoch seconds of the newest memo handled)
 *   PAPER_DIGEST   'true' on ONE account (main) only: relay self-sent '[Paper Digest] YYYY-MM-DD' mails to the
 *                  paper Telegram bot (rides on the 5-minute triage run; needs the Gmail API advanced service)
 *   PAPER_DIGEST_AT 'HH:mm' KST from which the relay runs (default '08:10'; invalid -> default)
 *   PAPER_DIGEST_GRACE_MIN minutes after PAPER_DIGEST_AT before a missing digest is reported (default 30)
 *   PAPER_DIGEST_LABEL label added (and the mail moved to trash) once relayed (default 'paper-digest/sent')
 *   PAPER_DIGEST_DAYS catch-up window in days (default 7)
 *   PAPER_RETRY_AT, PAPER_DONE_DATE, PAPER_MISSING_DATE   managed by the script
 *
 * Manual functions: setup, teardown, setupTriage, setupSummary, setupMemo, setupPaperDigest, paperDigestNow, dedupeDeadlineEvents (removes duplicate
 * [CC:...] deadline events, capped per run — rerun until it logs left=0).
 */

var DEFAULT_GMAIL_QUERY =
  'newer_than:21d -category:promotions -category:social ' +
  '(subject:(review OR reviewer OR reviewing OR 심사 OR decision OR revision OR revise OR 수정) ' +
  'OR "invitation to review" OR "review is due")';

function getProp_(name, fallback) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  return value ? value : fallback;
}

function requireProps_() {
  var ccUrl = getProp_('CC_URL', null);
  var ccToken = getProp_('CC_TOKEN', null);
  var account = getProp_('ACCOUNT', null);
  if (!ccUrl || !ccToken || !account) {
    throw new Error('CC_URL, CC_TOKEN, and ACCOUNT must all be set in Script Properties.');
  }
  return { ccUrl: ccUrl, ccToken: ccToken, account: account };
}

/** Validates properties, runs sync() once, and installs the hourly trigger (idempotent). */
function setup() {
  requireProps_();
  sync();
  installTrigger_();
  Logger.log('Setup complete: ran one sync and installed the hourly trigger. (Mail alerts: run setupTriage once.)');
}

/** Removes every trigger created by this script (hourly sync, 5-minute triage, summary export). */
function teardown() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    var handler = triggers[i].getHandlerFunction();
    if (handler === 'sync' || handler === 'triage' || handler === 'exportSummary') ScriptApp.deleteTrigger(triggers[i]);
  }
  Logger.log('Removed ' + triggers.length + ' trigger(s).');
}

function installTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sync') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('sync').timeBased().everyHours(1).create();
}

/** Main entry point: gathers calendar events + candidate mail and POSTs them once. */
function sync() {
  var props = requireProps_();
  var calendarIds = getProp_('CALENDAR_IDS', 'primary').split(',').map(function (s) {
    return s.trim();
  }).filter(function (s) {
    return s.length > 0;
  });
  var daysBack = parseInt(getProp_('DAYS_BACK', '7'), 10);
  var daysAhead = parseInt(getProp_('DAYS_AHEAD', '60'), 10);

  var now = new Date();
  var from = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
  var to = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

  var events = collectEvents_(calendarIds, from, to);
  var mails = collectMails_();
  var trashedMessageIds = collectTrashedIds_();
  var work = collectWorkShifts_();

  var payload = {
    account: props.account,
    calendar: {
      from: formatDate_(from),
      to: formatDate_(to),
      events: events,
    },
    mails: mails,
    trashedMessageIds: trashedMessageIds,
  };
  if (work !== null) payload.work = work;
  var waiting = collectWaiting_(props);
  if (waiting !== null) payload.waiting = waiting;

  var response = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/sync', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props.ccToken },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  var code = response.getResponseCode();
  var written = '-';
  if (code === 200 && getProp_('WRITE_DEADLINES', '') === 'true') {
    var body = JSON.parse(response.getContentText());
    written = writeDeadlines_(body.deadlines || []);
  }
  // Log status only — never the token or the payload body.
  Logger.log('sync() -> HTTP ' + code + ', events=' + events.length + ', mails=' + mails.length +
    ', trashed=' + trashedMessageIds.length + ', deadlines=' + written +
    (work !== null ? ', work=' + work.shifts.length : '') +
    (waiting !== null ? ', waiting=' + waiting.length : ''));
}

/** Reply-waits: asks the app which Gmail searches to run (GET /api/google/waiting), then
 * sends back up to 3 matching messages per item (received after the item was created,
 * not sent by this account). Returns null on any error so the payload is unchanged.
 * Never logs mail content. */
function collectWaiting_(props) {
  try {
    var res = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/waiting', {
      method: 'get',
      headers: { Authorization: 'Bearer ' + props.ccToken },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) return null;
    var items = JSON.parse(res.getContentText()).items;
    if (!items || !items.length) return [];
    var me = Session.getActiveUser().getEmail();
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var since = new Date(items[i].after);
      var matches = [];
      var threads = GmailApp.search(items[i].query, 0, 5);
      for (var t = 0; t < threads.length && matches.length < 3; t++) {
        var messages = threads[t].getMessages();
        for (var m = 0; m < messages.length && matches.length < 3; m++) {
          var msg = messages[m];
          if (msg.getDate() < since) continue;
          var from = msg.getFrom();
          if (me && from.indexOf(me) !== -1) continue;
          matches.push({
            messageId: msg.getId(),
            from: from.slice(0, 300),
            subject: (msg.getSubject() || '').slice(0, 500),
            snippet: stripAttachmentNames_(msg.getPlainBody() || '').slice(0, 300),
            receivedAt: msg.getDate().toISOString(),
          });
        }
      }
      if (matches.length > 0) out.push({ id: items[i].id, matches: matches });
    }
    return out;
  } catch (e) {
    Logger.log('waiting: error ' + e.name);
    return null;
  }
}

// --- Mail triage: a separate 5-minute trigger, independent of sync() ---
//
// Script Properties (all optional):
//   TRIAGE_BODY   'snippet' (default) | 'none' (kill switch: no body text is sent)
//   TRIAGE_QUERY  Gmail search for mail worth triaging (default below)
//   TRIAGE_LAST   managed by the script: epoch seconds of the newest message already sent
// Never reads attachments (no getAttachments()) and never logs mail content.

var DEFAULT_TRIAGE_QUERY = 'in:inbox -category:promotions -category:social -category:forums';
var ATTACHMENT_NAME_RE = /\S+\.(pdf|hwpx?|docx?|xlsx?|pptx?|csv|zip|7z|dcm|jpe?g|png|tiff?)\b/gi;

/** Removes file names such as "report.pdf" from text, then collapses whitespace. */
function stripAttachmentNames_(text) {
  return text.replace(ATTACHMENT_NAME_RE, '').replace(/\s+/g, ' ').trim();
}

/** Validates properties, installs the 5-minute triage trigger (idempotent) and runs triage() once. */
function setupTriage() {
  requireProps_();
  installMailTrigger_();
  triage();
  Logger.log('Triage setup complete: installed the 5-minute trigger and ran one pass.');
}

function installMailTrigger_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'triage') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('triage').timeBased().everyMinutes(5).create();
}

/** Every 5 minutes: inbox triage, then (main account) Duet memo collection and the paper digest relay. They run in
 * `finally` blocks so they are not held back by an early return or an error in triage; neither throws. */
function triage() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return; // a previous run is still going
  try {
    var props = requireProps_();
    try {
      triageInbox_(props);
    } finally {
      if (getProp_('DUET_MEMO', '') === 'true') collectMemos_(props);
      if (getProp_('PAPER_DIGEST', '') === 'true') paperDigest_(props, false);
    }
  } finally {
    lock.releaseLock();
  }
}

/** Sends new inbox mail (since TRIAGE_LAST) to POST /api/google/mail-triage. No fetch when nothing is new. */
function triageInbox_(props) {
  var nowSec = Math.floor(Date.now() / 1000);
  var last = Number(getProp_('TRIAGE_LAST', '')) || nowSec - 10 * 60; // first run: last 10 minutes only
  var me = Session.getActiveUser().getEmail();
  var withBody = getProp_('TRIAGE_BODY', 'snippet') !== 'none';

  var threads = GmailApp.search(getProp_('TRIAGE_QUERY', DEFAULT_TRIAGE_QUERY) + ' after:' + last, 0, 20);
  var entries = [];
  var scannedNewest = last;
  for (var t = 0; t < threads.length; t++) {
    var msgs = threads[t].getMessages();
    for (var m = 0; m < msgs.length; m++) {
      var msg = msgs[m];
      var sec = Math.floor(msg.getDate().getTime() / 1000);
      if (sec <= last) continue;
      if (sec > scannedNewest) scannedNewest = sec;
      var from = msg.getFrom();
      if (me && from.indexOf(me) !== -1) continue;
      var item = {
        messageId: msg.getId(),
        threadId: threads[t].getId(),
        from: from.slice(0, 300),
        subject: (msg.getSubject() || '').slice(0, 500),
        receivedAt: msg.getDate().toISOString(),
        link: 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(me) + '#all/' + threads[t].getId(),
      };
      if (withBody) item.snippet = stripAttachmentNames_(msg.getPlainBody() || '').slice(0, 300);
      entries.push({ sec: sec, item: item });
    }
  }
  if (entries.length === 0) {
    // Nothing to send (e.g. only mail from this account itself): skip the request, but move on.
    if (scannedNewest > last) PropertiesService.getScriptProperties().setProperty('TRIAGE_LAST', String(scannedNewest));
    return;
  }
  // Oldest first, at most 50: TRIAGE_LAST only advances to the newest message actually sent, so
  // any overflow is picked up by the next run instead of being skipped.
  entries.sort(function (a, b) { return a.sec - b.sec; });
  entries = entries.slice(0, 50);
  var newest = entries[entries.length - 1].sec;
  var messages = entries.map(function (e) { return e.item; });

  var response = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/mail-triage', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props.ccToken },
    payload: JSON.stringify({ account: props.account, messages: messages }),
    muteHttpExceptions: true,
  });
  var code = response.getResponseCode();
  // Advance only on success; on failure the next run resends and the server dedupes by message id.
  if (code === 200) PropertiesService.getScriptProperties().setProperty('TRIAGE_LAST', String(newest));
  Logger.log('triage() -> HTTP ' + code + ', messages=' + messages.length);
}

/** Main account only: checks the Gmail advanced service, makes sure the 5-minute trigger exists (memos ride
 * on `triage`) and runs one pass. */
function setupMemo() {
  requireProps_();
  if (getProp_('DUET_MEMO', '') !== 'true') throw new Error('Set DUET_MEMO=true (on ONE account) first.');
  if (typeof Gmail === 'undefined') throw new Error('Enable the Gmail advanced service (Services > Gmail API) first.');
  installMailTrigger_();
  collectMemos_(requireProps_());
  Logger.log('Memo setup complete: installed the 5-minute trigger and ran one pass.');
}

/** Own addresses: the active user plus MEMO_ALIASES (comma list of send-as addresses), lower-cased. */
function memoOwners_() {
  var list = [Session.getActiveUser().getEmail()].concat(getProp_('MEMO_ALIASES', '').split(','));
  return list.map(function (s) { return String(s).trim().toLowerCase(); }).filter(function (s) { return s; });
}

/** 'A <a@x>, b@y' -> ['a@x', 'b@y'], lower-cased. */
function headerAddresses_(value) {
  var text = value || '';
  var angle = text.match(/<[^<>\s]+@[^<>\s]+>/g);
  var found = angle ? angle.map(function (s) { return s.slice(1, -1); }) : text.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || [];
  return found.map(function (s) { return s.toLowerCase(); });
}

function headerValue_(msg, name) {
  var headers = (msg.payload && msg.payload.headers) || [];
  for (var i = 0; i < headers.length; i++) {
    if (headers[i].name.toLowerCase() === name.toLowerCase()) return headers[i].value || '';
  }
  return '';
}

function allIn_(addresses, owners) {
  return addresses.every(function (a) { return owners.indexOf(a) !== -1; });
}

/** Duet hand-off: messages this account itself sent (or drafted) with a `[CC]` subject -> POST /api/google/memo.
 * Only message-level labels SENT/DRAFT prove the account wrote the message (inbound mail never gets them,
 * whatever its From says), so the checks run per message via the Advanced Gmail service, never per thread.
 * Never throws; logs status and counts only. */
function collectMemos_(props) {
  try {
    if (typeof Gmail === 'undefined') { Logger.log('memo: Gmail advanced service not enabled'); return; }
    var source = getProp_('MEMO_SOURCE', 'sent') === 'drafts' ? 'drafts' : 'sent';
    var required = source === 'sent' ? 'SENT' : 'DRAFT';
    var nowSec = Math.floor(Date.now() / 1000);
    var last = Number(getProp_('MEMO_LAST', '')) || nowSec - 86400; // first run: 1 day back
    var owners = memoOwners_();

    var ids = [];
    var pageToken = null;
    do {
      var page = Gmail.Users.Messages.list('me', {
        q: 'in:' + source + ' subject:CC after:' + last,
        maxResults: 50,
        pageToken: pageToken || undefined,
      });
      var found = page.messages || [];
      for (var i = 0; i < found.length && ids.length < 200; i++) ids.push(found[i]);
      pageToken = page.nextPageToken || null;
    } while (pageToken && ids.length < 200);

    var entries = [];
    var rejected = 0;
    var scannedNewest = last;
    for (var k = 0; k < ids.length; k++) {
      var msg = Gmail.Users.Messages.get('me', ids[k].id, {
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Cc', 'Bcc', 'Subject'],
      });
      var sec = Math.floor(Number(msg.internalDate) / 1000);
      if (!(sec > last)) continue;
      if (sec > scannedNewest) scannedNewest = sec;
      var labels = msg.labelIds || [];
      if (labels.indexOf(required) === -1 || labels.indexOf('SPAM') !== -1 || labels.indexOf('TRASH') !== -1) { rejected++; continue; }
      var subject = headerValue_(msg, 'Subject');
      if (!/^\s*\[CC\]/i.test(subject)) { rejected++; continue; }
      var from = headerAddresses_(headerValue_(msg, 'From'))[0];
      // A draft may carry no From header; the DRAFT label already proves this account wrote it.
      if (!from && source === 'drafts') from = String(Session.getEffectiveUser().getEmail()).toLowerCase();
      if (!from || owners.indexOf(from) === -1) { rejected++; continue; }
      if (source === 'sent') {
        var to = headerAddresses_(headerValue_(msg, 'To'));
        var everyone = to.concat(headerAddresses_(headerValue_(msg, 'Cc')), headerAddresses_(headerValue_(msg, 'Bcc')));
        if (to.length === 0 || !allIn_(everyone, owners)) { rejected++; continue; }
      }
      entries.push({ sec: sec, id: ids[k].id, threadId: ids[k].threadId, from: from, subject: subject.slice(0, 300) });
    }

    var store = PropertiesService.getScriptProperties();
    if (entries.length === 0) {
      if (scannedNewest > last) store.setProperty('MEMO_LAST', String(scannedNewest));
      if (rejected > 0) Logger.log('memo: nothing to send, rejected=' + rejected);
      return;
    }
    // Oldest first, at most 20 and ~100KB of payload: MEMO_LAST only advances to the newest message actually
    // sent, so the overflow is picked up by the next run.
    entries.sort(function (a, b) { return a.sec - b.sec; });
    var items = [];
    var newest = last;
    var size = 0;
    for (var n = 0; n < entries.length && items.length < 20; n++) {
      var e = entries[n];
      var item = {
        messageId: e.id,
        threadId: e.threadId,
        from: e.from,
        subject: e.subject,
        body: (GmailApp.getMessageById(e.id).getPlainBody() || '').slice(0, 4000),
        sentAt: new Date(e.sec * 1000).toISOString(),
      };
      size += JSON.stringify(item).length;
      if (items.length > 0 && size > 100000) break;
      items.push({ sec: e.sec, item: item });
      newest = e.sec;
    }
    entries = items;

    var response = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/memo', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + props.ccToken },
      payload: JSON.stringify({ account: props.account, memos: entries.map(function (e) { return e.item; }) }),
      muteHttpExceptions: true,
    });
    var code = response.getResponseCode();
    if (code === 200) {
      labelMemoThreads_(response, entries);
      store.setProperty('MEMO_LAST', String(newest));
    }
    Logger.log('memo -> HTTP ' + code + ', memos=' + entries.length + ', rejected=' + rejected);
  } catch (e) {
    Logger.log('memo: error ' + e.name);
  }
}

/** Marks threads whose memo the server accepted. Mail is only labelled, never deleted, archived or marked read. */
function labelMemoThreads_(response, entries) {
  var name = getProp_('MEMO_LABEL', 'cc-memo/done');
  if (name === 'none') return;
  try {
    var accepted = JSON.parse(response.getContentText()).accepted || [];
    var label = GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
    entries.forEach(function (e) {
      if (accepted.indexOf(e.item.messageId) === -1) return;
      var thread = GmailApp.getThreadById(e.item.threadId);
      if (thread) thread.addLabel(label);
    });
  } catch (e) {
    Logger.log('memo: label error ' + e.name);
  }
}

/** Main account only: validates PAPER_DIGEST_AT, checks the Gmail advanced service and makes sure the 5-minute
 * trigger exists (the relay rides on `triage`). Sends nothing. */
function setupPaperDigest() {
  requireProps_();
  if (getProp_('PAPER_DIGEST', '') !== 'true') throw new Error('Set PAPER_DIGEST=true (on ONE account) first.');
  if (typeof Gmail === 'undefined') throw new Error('Enable the Gmail advanced service (Services > Gmail API) first.');
  var at = paperAt_();
  installMailTrigger_();
  Logger.log('Paper digest setup complete: the relay runs on the 5-minute trigger from ' + at + ' KST.');
}

/** Manual test: runs one relay pass now, ignoring the time gate and the retry/done markers. */
function paperDigestNow() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('paper: another run holds the lock'); return; }
  try {
    paperDigest_(requireProps_(), true);
  } finally {
    lock.releaseLock();
  }
}

/** PAPER_DIGEST_AT as 'HH:mm', falling back to 08:10 when invalid. */
function paperAt_() {
  var at = getProp_('PAPER_DIGEST_AT', '08:10');
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return at;
  Logger.log('paper: invalid PAPER_DIGEST_AT, using 08:10');
  return '08:10';
}

function hmToMin_(hm) {
  return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
}

function kstNow_() {
  var now = new Date();
  return {
    date: Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd'),
    hm: Utilities.formatDate(now, 'Asia/Seoul', 'HH:mm'),
  };
}

/** Label id for `name` (created if missing); labelling is per message through the Gmail service, not per thread. */
function paperLabelId_(name) {
  if (!GmailApp.getUserLabelByName(name)) GmailApp.createLabel(name);
  var labels = Gmail.Users.Labels.list('me').labels || [];
  for (var i = 0; i < labels.length; i++) {
    if (labels[i].name === name) return labels[i].id;
  }
  throw new Error('label not found');
}

function paperPost_(props, payload) {
  var response = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/paper-digest', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props.ccToken },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  return response.getResponseCode();
}

/** Paper digest relay: self-sent '[Paper Digest] YYYY-MM-DD' mails (message-level SENT, owner From, to-self only) ->
 * POST /api/google/paper-digest, oldest first; on 200 the message gets the done label and is moved to trash (Gmail
 * purges it after 30 days; failed mails stay untouched, nothing is deleted permanently). Trashed mails that carry the
 * done label still count as seen for the missing check. Missing digest -> one {missing} post per day after AT + grace. Never throws; logs counts and
 * HTTP status only. `force` ignores the time gate and the retry/done markers. */
function paperDigest_(props, force) {
  try {
    if (typeof Gmail === 'undefined') { Logger.log('paper: Gmail advanced service not enabled'); return; }
    var started = Date.now();
    var nowSec = Math.floor(started / 1000);
    var k = kstNow_();
    var at = paperAt_();
    var store = PropertiesService.getScriptProperties();
    if (!force) {
      if (k.hm < at) return;
      if (getProp_('PAPER_DONE_DATE', '') === k.date) return;
      if ((Number(getProp_('PAPER_RETRY_AT', '')) || 0) > nowSec) return;
    }

    var days = Number(getProp_('PAPER_DIGEST_DAYS', '7')) || 7;
    var owners = memoOwners_();
    var labelName = getProp_('PAPER_DIGEST_LABEL', 'paper-digest/sent');
    var labelId = paperLabelId_(labelName);
    var list = Gmail.Users.Messages.list('me', { q: 'in:sent subject:"Paper Digest" newer_than:' + days + 'd', maxResults: 50, includeSpamTrash: true });
    var ids = list.messages || [];

    var pending = [];
    var seenDates = {};
    var rejected = 0;
    for (var i = 0; i < ids.length; i++) {
      var msg = Gmail.Users.Messages.get('me', ids[i].id, {
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Cc', 'Bcc', 'Subject'],
      });
      var labels = msg.labelIds || [];
      if (labels.indexOf('SENT') === -1 || labels.indexOf('SPAM') !== -1) { rejected++; continue; }
      if (labels.indexOf('TRASH') !== -1 && labels.indexOf(labelId) === -1) { rejected++; continue; } // trashed by hand, not by this relay
      var subject = headerValue_(msg, 'Subject');
      var m = /^\s*\[Paper Digest\]\s+(\d{4}-\d{2}-\d{2})\s*$/i.exec(subject);
      if (!m || m[1] > k.date) { rejected++; continue; }
      var from = headerAddresses_(headerValue_(msg, 'From'))[0];
      if (!from || owners.indexOf(from) === -1) { rejected++; continue; }
      var to = headerAddresses_(headerValue_(msg, 'To'));
      var everyone = to.concat(headerAddresses_(headerValue_(msg, 'Cc')), headerAddresses_(headerValue_(msg, 'Bcc')));
      if (to.length === 0 || !allIn_(everyone, owners)) { rejected++; continue; }
      seenDates[m[1]] = true;
      if (labels.indexOf(labelId) !== -1) continue; // already relayed
      pending.push({ id: ids[i].id, threadId: ids[i].threadId, date: m[1], sec: Math.floor(Number(msg.internalDate) / 1000), from: from, subject: subject });
    }

    pending.sort(function (a, b) { return a.sec - b.sec; });
    var sent = 0;
    var code = 0;
    var housekeepFailed = 0;
    var failed = false;
    var timedOut = false;
    for (var n = 0; n < pending.length; n++) {
      if (Date.now() - started > 210000) { timedOut = true; break; }
      var p = pending[n];
      var body = GmailApp.getMessageById(p.id).getPlainBody() || '';
      var payload = {
        account: props.account,
        messageId: p.id,
        threadId: p.threadId,
        from: p.from,
        subject: p.subject.slice(0, 300),
        date: p.date,
        body: body.slice(0, 60000),
        truncated: body.length > 60000,
      };
      code = paperPost_(props, payload);
      for (var tries = 0; code === 202 && tries < 4 && Date.now() - started <= 300000; tries++) code = paperPost_(props, payload);
      if (code !== 200) { failed = true; break; }
      sent++;
      try {
        Gmail.Users.Messages.modify({ addLabelIds: [labelId] }, 'me', p.id);
        Gmail.Users.Messages.trash('me', p.id);
      } catch (e2) {
        housekeepFailed++; // the server's paper:sent makes a replay a no-op
      }
    }

    var missing = false;
    if (failed) {
      store.setProperty('PAPER_RETRY_AT', String(nowSec + 600));
    } else if (!timedOut) {
      if (seenDates[k.date]) {
        store.setProperty('PAPER_DONE_DATE', k.date);
        store.deleteProperty('PAPER_RETRY_AT');
      } else if (hmToMin_(k.hm) >= hmToMin_(at) + (Number(getProp_('PAPER_DIGEST_GRACE_MIN', '30')) || 0) &&
                 getProp_('PAPER_MISSING_DATE', '') !== k.date) {
        var mc = paperPost_(props, { account: props.account, missing: k.date });
        if (mc === 200) { store.setProperty('PAPER_MISSING_DATE', k.date); missing = true; }
        code = mc;
      }
    }
    Logger.log('paper -> sent=' + sent + ', pending=' + (pending.length - sent) + ', rejected=' + rejected + ', last HTTP ' + code + (housekeepFailed ? ', trash failed=' + housekeepFailed : '') + (missing ? ', missing' : ''));
  } catch (e) {
    Logger.log('paper: error ' + e.name);
  }
}

var WORK_TAB_RE = /^(\d{2})\.(\d{1,2})$/;
var WORK_DATE_RE = /^\d{1,2}\/\d{1,2}$/;

function pad2_(n) {
  return (n < 10 ? '0' : '') + n;
}

/** Reads only the owner's row (name cell === WORK_NAME) from the shared shift sheet's
 * `YY.MM` tabs. Returns {from, to, shifts:[{date, code}]} or null (unset / error /
 * no tab in range). Never logs names or cell values. */
function collectWorkShifts_() {
  var sheetId = getProp_('WORK_SHEET_ID', null);
  var name = getProp_('WORK_NAME', null);
  if (!sheetId || !name) return null;
  try {
    var back = parseInt(getProp_('WORK_MONTHS_BACK', '1'), 10);
    if (isNaN(back) || back < 0) back = 1;
    var nowKey = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM').split('-');
    var minKey = Number(nowKey[0]) * 12 + Number(nowKey[1]) - 1 - back;
    var tabs = [];
    var sheets = SpreadsheetApp.openById(sheetId).getSheets();
    for (var i = 0; i < sheets.length; i++) {
      var m = WORK_TAB_RE.exec(sheets[i].getName());
      if (!m) continue;
      var year = 2000 + Number(m[1]);
      var month = Number(m[2]);
      if (year * 12 + month - 1 < minKey) continue;
      tabs.push({ sheet: sheets[i], year: year, month: month });
    }
    if (tabs.length === 0) return null;
    tabs.sort(function (a, b) { return (a.year * 12 + a.month) - (b.year * 12 + b.month); });

    var byDate = {};
    for (var t = 0; t < tabs.length; t++) {
      var rows = tabs[t].sheet.getDataRange().getDisplayValues();
      var dateRow = null;
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        var hits = 0;
        for (var c = 0; c < row.length; c++) if (WORK_DATE_RE.test(String(row[c]).trim())) hits++;
        if (hits >= 5) { dateRow = row; continue; }
        if (!dateRow || String(row[0]).trim() !== name) continue;
        for (var col = 0; col < dateRow.length && col < row.length; col++) {
          var cell = String(dateRow[col]).trim();
          var code = String(row[col]).trim().slice(0, 30);
          if (!WORK_DATE_RE.test(cell) || !code) continue;
          var parts = cell.split('/');
          var dMonth = Number(parts[0]);
          var y = tabs[t].year;
          if (tabs[t].month === 12 && dMonth === 1) y++;
          else if (tabs[t].month === 1 && dMonth === 12) y--;
          byDate[y + '-' + pad2_(dMonth) + '-' + pad2_(Number(parts[1]))] = code; // later tab wins
        }
      }
    }
    var shifts = [];
    for (var d in byDate) shifts.push({ date: d, code: byDate[d] });
    shifts.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var first = tabs[0];
    var last = tabs[tabs.length - 1];
    var lastDay = new Date(Date.UTC(last.year, last.month, 0)).getUTCDate();
    return {
      from: first.year + '-' + pad2_(first.month) + '-01',
      to: last.year + '-' + pad2_(last.month) + '-' + pad2_(lastDay),
      shifts: shifts,
    };
  } catch (e) {
    Logger.log('work: error ' + e.name);
    return null;
  }
}

/** Main account only: writes the dashboard summary once and installs the 06:30 / 18:30 KST triggers (idempotent). */
function setupSummary() {
  requireProps_();
  if (getProp_('WRITE_SUMMARY', '') !== 'true') throw new Error('Set WRITE_SUMMARY=true (on ONE account) first.');
  var wrote = exportSummary();
  installSummaryTriggers_();
  Logger.log(wrote
    ? 'Summary setup complete: wrote once and installed 2 daily triggers.'
    : 'Summary setup: first write FAILED (see the log above); the 2 daily triggers are installed and will retry.');
}

function installSummaryTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'exportSummary') ScriptApp.deleteTrigger(triggers[i]);
  }
  [6, 18].forEach(function (h) {
    ScriptApp.newTrigger('exportSummary').timeBased().atHour(h).nearMinute(30).everyDays(1).inTimezone('Asia/Seoul').create();
  });
}

/** Fetches the rendered summary and overwrites the Doc. Leaves the last good Doc untouched on any failure.
 * Returns true only when the Doc was written. */
function exportSummary() {
  var props = requireProps_();
  if (getProp_('WRITE_SUMMARY', '') !== 'true') { Logger.log('exportSummary: WRITE_SUMMARY is not true, skipped'); return false; }
  var res = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/summary', {
    method: 'get',
    headers: { Authorization: 'Bearer ' + props.ccToken },
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code !== 200) { Logger.log('exportSummary -> HTTP ' + code); return false; }
  var body;
  try { body = JSON.parse(res.getContentText()); } catch (e) { Logger.log('exportSummary: bad JSON'); return false; }
  if (!body || body.ok !== true || typeof body.text !== 'string' || body.text.length === 0) { Logger.log('exportSummary: empty body'); return false; }
  var doc = openSummaryDoc_();
  if (!doc) return false;
  doc.getBody().setText(body.text);
  doc.saveAndClose();
  Logger.log('exportSummary -> HTTP 200, chars=' + body.text.length);
  return true;
}

/** Opens the stored Doc; creates one (in Drive root) only when no id is stored. A failed open never creates a duplicate. */
function openSummaryDoc_() {
  var id = getProp_('SUMMARY_DOC_ID', null);
  if (id) {
    try { return DocumentApp.openById(id); }
    catch (e) { Logger.log('exportSummary: cannot open SUMMARY_DOC_ID (' + e.name + '); clear the property to recreate'); return null; }
  }
  var doc = DocumentApp.create(getProp_('SUMMARY_TITLE', 'Command Center 요약 (자동)'));
  PropertiesService.getScriptProperties().setProperty('SUMMARY_DOC_ID', doc.getId());
  return doc;
}

var CC_MARKER_RE = /\[CC:([^\]]+)\]/;
var DELETE_CAP = 200;
var DELETE_BUDGET_MS = 240000;

/** Groups [CC:key] marker events by key. Events without a marker are never included. */
function groupMarkerEvents_(events) {
  var byKey = {};
  for (var i = 0; i < events.length; i++) {
    var m = CC_MARKER_RE.exec(events[i].getDescription() || '');
    if (m) (byKey[m[1]] = byKey[m[1]] || []).push(events[i]);
  }
  return byKey;
}

/** Picks the one event to keep for a key: prefers one already on the wanted date and title
 * (when d is given), else the first. */
function chooseKeep_(list, d) {
  if (d) {
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (ev.getTitle() === d.title && ev.isAllDayEvent() && formatLocal_(ev.getAllDayStartDate()) === d.date) return ev;
    }
  }
  return list[0];
}

/** Capped deletion state: at most DELETE_CAP deletes and DELETE_BUDGET_MS of wall time. */
function newDeleteBudget_() {
  return { start: new Date().getTime(), deleted: 0, left: 0 };
}

/** Deletes a marker event if the budget allows; otherwise counts it as left. */
function deleteMarkerEvent_(budget, ev) {
  if (budget.deleted >= DELETE_CAP || new Date().getTime() - budget.start > DELETE_BUDGET_MS) {
    budget.left++;
    return false;
  }
  ev.deleteEvent();
  budget.deleted++;
  return true;
}

/** Upserts one all-day event per dashboard deadline (matched by the [CC:key] marker in
 * the description) and deletes marker events whose deadline is gone or done, plus extra
 * copies of the same key. Only touches events carrying a marker — never the user's own. */
function writeDeadlines_(deadlines) {
  var budget = newDeleteBudget_();
  var cal = CalendarApp.getDefaultCalendar();
  var now = new Date();
  var end = now.getTime() + 400 * 864e5;
  for (var k = 0; k < deadlines.length; k++) {
    var p = deadlines[k].date.split('-');
    var t = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getTime() + 2 * 864e5;
    if (t > end) end = t;
  }
  var byKey = groupMarkerEvents_(cal.getEvents(new Date(now.getTime() - 30 * 864e5), new Date(end)));
  var wanted = {};
  var created = 0, updated = 0, removed = 0, dupes = 0;
  for (var j = 0; j < deadlines.length; j++) {
    var d = deadlines[j];
    wanted[d.key] = true;
    var parts = d.date.split('-');
    var day = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var list = byKey[d.key];
    if (!list || !list.length) {
      cal.createAllDayEvent(d.title, day, { description: 'Command Center 마감 [CC:' + d.key + ']' });
      created++;
      continue;
    }
    var ev = chooseKeep_(list, d);
    var changed = false;
    if (ev.getTitle() !== d.title) { ev.setTitle(d.title); changed = true; }
    if (!ev.isAllDayEvent() || formatLocal_(ev.getAllDayStartDate()) !== d.date) { ev.setAllDayDate(day); changed = true; }
    if (changed) updated++;
    for (var x = 0; x < list.length; x++) {
      if (list[x] !== ev && deleteMarkerEvent_(budget, list[x])) dupes++;
    }
  }
  for (var key in byKey) {
    if (wanted[key]) continue;
    for (var y = 0; y < byKey[key].length; y++) {
      if (deleteMarkerEvent_(budget, byKey[key][y])) removed++;
    }
  }
  return '+' + created + '/~' + updated + '/-' + removed + '/dup ' + dupes +
    (budget.left ? ' left ' + budget.left : '');
}

/** Manual cleanup: deletes duplicate [CC:key] events (keeps one per key) in
 * now-30d .. now+3y. Never creates, never touches non-duplicates or unmarked events.
 * Capped per run — run it again until "left 0". */
function dedupeDeadlineEvents() {
  var budget = newDeleteBudget_();
  var now = new Date();
  var events = CalendarApp.getDefaultCalendar().getEvents(
    new Date(now.getTime() - 30 * 864e5), new Date(now.getTime() + 1096 * 864e5));
  var byKey = groupMarkerEvents_(events);
  var keys = 0;
  for (var key in byKey) {
    var list = byKey[key];
    if (list.length < 2) continue;
    keys++;
    var keep = chooseKeep_(list, null);
    for (var i = 0; i < list.length; i++) {
      if (list[i] !== keep) deleteMarkerEvent_(budget, list[i]);
    }
  }
  Logger.log('dedupeDeadlineEvents: keys=' + keys + ', deleted=' + budget.deleted + ', left=' + budget.left);
}

function formatLocal_(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function formatDate_(d) {
  return Utilities.formatDate(d, 'Etc/UTC', 'yyyy-MM-dd');
}

/** Gathers events from every configured calendar, skipping declined events where detectable. */
function collectEvents_(calendarIds, from, to) {
  var out = [];
  for (var i = 0; i < calendarIds.length; i++) {
    var calId = calendarIds[i];
    var cal = CalendarApp.getCalendarById(calId === 'primary' ? CalendarApp.getDefaultCalendar().getId() : calId);
    if (!cal) continue;
    var calName = cal.getName();
    var events = cal.getEvents(from, to);
    for (var j = 0; j < events.length; j++) {
      var ev = events[j];
      if (isDeclined_(ev)) continue;
      if (CC_MARKER_RE.test(ev.getDescription() || '')) continue; // our own mirrored deadlines
      out.push({
        calendarId: calId,
        calendarName: calName,
        eventId: ev.getId(),
        title: ev.getTitle(),
        start: ev.isAllDayEvent() ? ev.getAllDayStartDate().toISOString() : ev.getStartTime().toISOString(),
        end: ev.isAllDayEvent() ? ev.getAllDayEndDate().toISOString() : ev.getEndTime().toISOString(),
        allDay: ev.isAllDayEvent(),
        location: ev.getLocation() || null,
      });
    }
  }
  return out;
}

function isDeclined_(ev) {
  try {
    var me = Session.getActiveUser().getEmail();
    if (!me) return false;
    var status = ev.getMyStatus ? ev.getMyStatus() : null;
    return status === CalendarApp.GuestStatus.NO;
  } catch (e) {
    return false; // Not detectable on this event type — include it rather than silently drop it.
  }
}

/** Latest message per thread matching GMAIL_QUERY, plain body capped at 4000 chars. */
function collectMails_() {
  var query = getProp_('GMAIL_QUERY', DEFAULT_GMAIL_QUERY);
  var threads = GmailApp.search(query, 0, 50);
  var out = [];
  for (var i = 0; i < threads.length; i++) {
    var messages = threads[i].getMessages();
    var msg = messages[messages.length - 1]; // latest in thread
    out.push({
      messageId: msg.getId(),
      threadId: threads[i].getId(),
      receivedAt: msg.getDate().toISOString(),
      from: msg.getFrom(),
      subject: msg.getSubject(),
      body: trimBody_(msg.getPlainBody() || ''),
    });
  }
  return out;
}

var DUE_HINT_RE = /\b(due|deadline|within \d+ days?|by [A-Z0-9])|까지|기한/i;

/** First 3000 chars plus, from the rest, lines that look like a due date (a forwarded
 * decision letter's deadline often sits below long reviewer comments). Max 4000. */
function trimBody_(body) {
  if (body.length <= 4000) return body;
  var head = body.slice(0, 3000);
  var hints = body.slice(3000).split(/\r?\n/).filter(function (line) {
    return DUE_HINT_RE.test(line);
  }).join('\n');
  return (head + '\n…\n' + hints).slice(0, 4000);
}

/** Message ids (ids only, no content) of matching mail now in trash. The owner
 * deletes review invitations after declining them, so the server dismisses any
 * still-pending candidate for these. GmailApp.search skips trash by default. */
function collectTrashedIds_() {
  var query = 'in:trash ' + getProp_('GMAIL_QUERY', DEFAULT_GMAIL_QUERY);
  var threads = GmailApp.search(query, 0, 100);
  var out = [];
  for (var i = 0; i < threads.length; i++) {
    var messages = threads[i].getMessages();
    for (var j = 0; j < messages.length; j++) out.push(messages[j].getId());
  }
  return out;
}

/**
 * Diagnostic: shows where the due-date line sits in the latest matching mail and
 * whether the text sent to the app still contains it. Logs lengths, positions and
 * the due-date line only — never the rest of the body.
 * Edit DEBUG_QUERY below, pick debugDueDate in the editor, press Run.
 */
var DEBUG_QUERY = 'subject:(npj Digital Medicine) newer_than:30d';

function debugDueDate() {
  var threads = GmailApp.search(DEBUG_QUERY, 0, 1);
  if (threads.length === 0) { Logger.log('no mail matches: ' + DEBUG_QUERY); return; }
  var messages = threads[0].getMessages();
  var msg = messages[messages.length - 1];
  var body = msg.getPlainBody() || '';
  var sent = trimBody_(body);
  var re = /deadline|due|within \d+ days?|까지|기한/i;
  var at = body.search(re);
  var line = at >= 0 ? body.slice(body.lastIndexOf('\n', at) + 1, body.indexOf('\n', at) === -1 ? undefined : body.indexOf('\n', at)) : '';
  Logger.log('subject=' + msg.getSubject());
  Logger.log('bodyLength=' + body.length + ', dueLineAt=' + at + ', sentLength=' + sent.length +
    ', sentHasDue=' + (sent.search(re) >= 0));
  Logger.log('dueLine=' + line.slice(0, 200));
}
