/**
 * Darwin Film Club — cinema trip signup backend.
 *
 * Lives in a Google Sheet (Extensions → Apps Script) and is deployed as a
 * web app. The Sheet is both the settings page and the database:
 *   "Event"   — one row per setting (film, time, capacity, ...)
 *   "Signups" — one row per person; status is going / waitlist / cancelled
 *
 * See signup/README.md for setup.
 */

var TZ = 'Europe/London';
var SIGNUP_HEADERS = ['timestamp', 'event_id', 'name', 'email', 'phone', 'status', 'token', 'changed_at'];
var COL = { ts: 0, event: 1, name: 2, email: 3, phone: 4, status: 5, token: 6, changed: 7 };

// ---------- web endpoints ----------

// Page loads only read, so they skip the lock unless someone needs moving off
// the waitlist. Emails are queued while the lock is held and sent after it is
// released, so a rush of signups doesn't wait on the mail server.

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    var ev = event_();
    var values = signupValues_();
    var c = counts_(values, ev.event_id);
    if (c.going < ev.capacity && c.waitlist > 0) {
      withLock_(promote_);
      values = signupValues_();
    }
    var out = publicEvent_(ev, values);
    if (p.action === 'status') Object.assign(out, statusOf_(values, ev, p.token));
    return json_(out);
  } catch (err) {
    return json_(errorOut_(err));
  } finally {
    sendQueuedEmails_();
  }
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var result = withLock_(function () {
      if (body.action === 'signup') return signup_(body);
      if (body.action === 'cancel') return cancel_(body.token);
      throw new Error('Unknown action');
    });
    return json_(result);
  } catch (err) {
    return json_(errorOut_(err));
  } finally {
    sendQueuedEmails_();
  }
}

// ---------- actions (called inside the lock) ----------

function signup_(body) {
  var ev = event_();
  if (notYetOpen_(ev)) throw new Error('Signups aren\'t open yet.');
  if (!ev.open) throw new Error('Signups are closed for this trip.');
  var name = clean_(body.name, 80), email = clean_(body.email, 120).toLowerCase(), phone = clean_(body.phone, 30);
  if (!name) throw new Error('Please add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address doesn\'t look right.');

  var sh = signupsSheet_();
  var values = sh.getDataRange().getValues();
  var rows = rowsForEvent_(values, ev.event_id);
  var existing = rows.filter(function (r) { return r.data[COL.email] === email && r.data[COL.status] !== 'cancelled'; })[0];
  if (existing) {
    // No token or status here: anyone can type someone else's email.
    return Object.assign(publicEvent_(ev, values), { ok: true, already: true });
  }

  var going = rows.filter(function (r) { return r.data[COL.status] === 'going'; }).length;
  var status = going < ev.capacity ? 'going' : 'waitlist';
  var token = Utilities.getUuid();
  var row = [new Date(), ev.event_id, name, email, phone ? "'" + phone.replace(/^'/, '') : '', status, token, ''];
  sh.appendRow(row);
  SpreadsheetApp.flush();
  values.push(row);

  queueEmail_(ev, { name: name, email: email, token: token }, status === 'going' ? 'going' : 'waitlist');
  return Object.assign(publicEvent_(ev, values), { ok: true, status: status, token: token });
}

function cancel_(token) {
  var ev = event_();
  var sh = signupsSheet_();
  var row = findByToken_(sh.getDataRange().getValues(), token);
  if (!row) throw new Error('We couldn\'t find that signup.');
  if (String(row.data[COL.event]) !== ev.event_id) throw new Error('That signup was for an earlier trip.');
  var wasGoing = row.data[COL.status] === 'going';
  if (row.data[COL.status] !== 'cancelled') {
    sh.getRange(row.index, COL.status + 1, 1, 3).setValues([['cancelled', row.data[COL.token], new Date()]]);
    SpreadsheetApp.flush();
  }
  if (wasGoing) promote_();
  return Object.assign(publicEvent_(ev, sh.getDataRange().getValues()), { ok: true, status: 'cancelled' });
}

/** Moves people off the waitlist (oldest first) while there is space. */
function promote_() {
  var ev = event_();
  var sh = signupsSheet_();
  var rows = rowsForEvent_(sh.getDataRange().getValues(), ev.event_id);
  var going = rows.filter(function (r) { return r.data[COL.status] === 'going'; }).length;
  var waiting = rows.filter(function (r) { return r.data[COL.status] === 'waitlist'; });
  while (going < ev.capacity && waiting.length) {
    var r = waiting.shift();
    sh.getRange(r.index, COL.status + 1, 1, 3).setValues([['going', r.data[COL.token], new Date()]]);
    going++;
    queueEmail_(ev, { name: r.data[COL.name], email: r.data[COL.email], token: r.data[COL.token] }, 'promoted');
  }
  SpreadsheetApp.flush();
}

function statusOf_(values, ev, token) {
  var row = findByToken_(values, token);
  if (!row || row.data[COL.event] !== ev.event_id) return { status: 'none' };
  return { status: row.data[COL.status], name: row.data[COL.name] };
}

// ---------- data ----------

function event_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Event');
  if (!sh) throw new Error('Run "Film Club → Set up sheets" first.');
  var ev = {};
  sh.getDataRange().getValues().forEach(function (r) {
    var k = String(r[0]).trim();
    if (!k || k === 'setting') return;
    var v = r[1];
    if (v instanceof Date && k === 'event_id') v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    else if (v instanceof Date && k !== 'showtime' && k !== 'opens_at') v = Utilities.formatDate(v, TZ, 'HH:mm');
    ev[k] = v;
  });
  ev.capacity = Number(ev.capacity) || 0;
  ev.open = !(ev.open === false || String(ev.open).toUpperCase() === 'FALSE');
  ev.event_id = String(ev.event_id || '');
  ev.opens_at = ev.opens_at instanceof Date ? ev.opens_at : null;
  return ev;
}

/** True until the opens_at time. Before then the page gets no trip details. */
function notYetOpen_(ev) {
  return !!(ev.opens_at && new Date() < ev.opens_at);
}

function counts_(values, eventId) {
  var rows = rowsForEvent_(values, eventId);
  var n = function (status) { return rows.filter(function (r) { return r.data[COL.status] === status; }).length; };
  return { going: n('going'), waitlist: n('waitlist') };
}

function publicEvent_(ev, values) {
  if (notYetOpen_(ev)) {
    return { ok: true, upcoming: true, opens_at: ev.opens_at.toISOString(), now: new Date().toISOString(), event_id: ev.event_id };
  }
  var c = counts_(values, ev.event_id);
  var film = film_(ev);
  return {
    ok: true,
    event_id: ev.event_id,
    film_title: ev.film_title,
    film_url: ev.film_url || film.url,
    image_url: ev.image_url || film.image,
    runtime: film.runtime || null,
    certificate: ev.certificate || '',
    showtime: ev.showtime instanceof Date ? ev.showtime.toISOString() : String(ev.showtime || ''),
    screen: ev.screen || '',
    cinema: ev.cinema || '',
    cinema_url: ev.cinema_url || '',
    meet_time: ev.meet_time || '',
    meet_place: ev.meet_place || '',
    capacity: ev.capacity,
    going: c.going,
    waitlist: c.waitlist,
    left: Math.max(0, ev.capacity - c.going),
    open: ev.open,
    whatsapp_link: ev.whatsapp_link || ''
  };
}

/** Film still, runtime and link. Uses TMDB if a TMDB_KEY script property is set. */
function film_(ev) {
  var title = String(ev.film_title || '');
  var fallback = { url: 'https://letterboxd.com/search/films/' + encodeURIComponent(title) + '/', image: '', runtime: null };
  var key = PropertiesService.getScriptProperties().getProperty('TMDB_KEY');
  if (!key || !title) return fallback;
  var cache = CacheService.getScriptCache();
  var ck = 'film:' + title + ':' + (ev.film_year || '');
  var hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  try {
    var q = 'https://api.themoviedb.org/3/search/movie?api_key=' + key + '&query=' + encodeURIComponent(title) +
      (ev.film_year ? '&year=' + ev.film_year : '');
    var res = JSON.parse(UrlFetchApp.fetch(q, { muteHttpExceptions: true }).getContentText()).results || [];
    if (!res.length) return fallback;
    var m = res[0];
    var detail = JSON.parse(UrlFetchApp.fetch('https://api.themoviedb.org/3/movie/' + m.id + '?api_key=' + key,
      { muteHttpExceptions: true }).getContentText());
    var path = m.backdrop_path || m.poster_path;
    var out = {
      url: 'https://letterboxd.com/tmdb/' + m.id + '/',
      image: path ? 'https://image.tmdb.org/t/p/w1280' + path : '',
      runtime: detail.runtime || null
    };
    cache.put(ck, JSON.stringify(out), 21600);
    return out;
  } catch (err) {
    return fallback;
  }
}

function signupsSheet_() {
  var sh = SpreadsheetApp.getActive().getSheetByName('Signups');
  if (!sh) throw new Error('Run "Film Club → Set up sheets" first.');
  return sh;
}

function signupValues_() {
  return signupsSheet_().getDataRange().getValues();
}

function rowsForEvent_(values, eventId) {
  var out = [];
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][COL.event]) === eventId) out.push({ index: i + 1, data: values[i] });
  }
  return out;
}

function findByToken_(values, token) {
  if (!token) return null;
  for (var i = 1; i < values.length; i++) {
    if (values[i][COL.token] === token) return { index: i + 1, data: values[i] };
  }
  return null;
}

// ---------- email ----------

var emailQueue_ = [];

function queueEmail_(ev, person, kind) {
  emailQueue_.push([ev, person, kind]);
}

function sendQueuedEmails_() {
  while (emailQueue_.length) sendEmail_.apply(null, emailQueue_.shift());
}

function sendEmail_(ev, person, kind) {
  try {
    var when = ev.showtime instanceof Date ? Utilities.formatDate(ev.showtime, TZ, "EEE d MMM 'at' HH:mm") : String(ev.showtime);
    var page = String(ev.signup_page_url || '');
    var cancelUrl = page + (page.indexOf('?') >= 0 ? '&' : '?') + 'cancel=' + person.token;
    var meet = [ev.meet_time, ev.meet_place].filter(String).join(', ');
    var lines = [];
    var subject;
    if (kind === 'waitlist') {
      subject = 'Waitlist: ' + ev.film_title;
      lines.push('Hi ' + esc_(person.name) + ',', '',
        'The trip to see <b>' + esc_(ev.film_title) + '</b> is full right now, so you\'re on the waitlist. ' +
        'If a space opens up you\'ll get an email straight away.');
    } else {
      subject = (kind === 'promoted' ? 'A space opened up: ' : 'You\'re in: ') + ev.film_title;
      lines.push('Hi ' + esc_(person.name) + ',', '',
        (kind === 'promoted' ? 'Good news, a space opened up and it\'s yours. ' : '') +
        'You\'re going to see <b>' + esc_(ev.film_title) + '</b>.', '',
        '<b>When:</b> ' + esc_(when) + (ev.screen ? ', ' + esc_(ev.screen) : ''),
        '<b>Where:</b> ' + esc_(ev.cinema || ''));
      if (meet) lines.push('<b>Meet:</b> ' + esc_(meet));
      if (ev.whatsapp_link) lines.push('', '<a href="' + ev.whatsapp_link + '">Join the WhatsApp group</a>');
    }
    lines.push('', 'Can\'t make it? <a href="' + cancelUrl + '">Cancel your spot</a> so someone else can have it.');
    MailApp.sendEmail({ to: person.email, subject: subject, htmlBody: lines.join('<br>'), name: 'Darwin Film Club' });
  } catch (err) {
    console.warn('Email failed for ' + person.email + ': ' + err);
  }
}

// ---------- sheet menu ----------

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Film Club')
    .addItem('Show contact list', 'showContacts')
    .addItem('Move people off the waitlist', 'promoteNow')
    .addItem('Delete signups from past trips', 'deletePastSignups')
    .addSeparator()
    .addItem('Set up sheets', 'setup')
    .addToUi();
}

function promoteNow() {
  try { withLock_(promote_); } finally { sendQueuedEmails_(); }
}

/** Removes every signup whose event_id isn't the current trip's (the privacy page promises this). */
function deletePastSignups() {
  var ui = SpreadsheetApp.getUi();
  var current = event_().event_id;
  withLock_(function () {
    var sh = signupsSheet_();
    var values = sh.getDataRange().getValues();
    var old = 0;
    for (var i = 1; i < values.length; i++) if (String(values[i][COL.event]) !== current) old++;
    if (!old) { ui.alert('There are no signups from past trips.'); return; }
    var ok = ui.alert('Delete ' + old + ' signup' + (old === 1 ? '' : 's') + ' from past trips?',
      'Signups for the current trip (' + current + ') are kept.', ui.ButtonSet.OK_CANCEL);
    if (ok !== ui.Button.OK) return;
    for (var j = values.length - 1; j >= 1; j--) {
      if (String(values[j][COL.event]) !== current) sh.deleteRow(j + 1);
    }
  });
}

function showContacts() {
  var ev = event_();
  var rows = rowsForEvent_(signupValues_(), ev.event_id);
  var pick = function (status) { return rows.filter(function (r) { return r.data[COL.status] === status; }); };
  var block = function (title, list) {
    var emails = list.map(function (r) { return r.data[COL.email]; }).join(', ');
    var phones = list.map(function (r) { return r.data[COL.name] + ': ' + String(r.data[COL.phone]); }).join('\n');
    return '<h3>' + title + ' (' + list.length + ')</h3>' +
      '<p>Emails (paste into BCC)</p><textarea style="width:100%;height:70px">' + esc_(emails) + '</textarea>' +
      '<p>Phone numbers</p><textarea style="width:100%;height:110px">' + esc_(phones) + '</textarea>';
  };
  var html = '<div style="font-family:sans-serif">' + block('Going', pick('going')) + block('Waitlist', pick('waitlist')) + '</div>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(520).setHeight(560), ev.film_title || 'Contacts');
}

/** Creates the Event and Signups sheets with example values. Safe to re-run. */
function setup() {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  var ev = ss.getSheetByName('Event');
  if (!ev) {
    ev = ss.insertSheet('Event');
    var rows = [
      ['setting', 'value', 'notes'],
      ['event_id', 'ycse-dec-2026', 'Any new name for each trip. Signups are grouped by it.'],
      ['film_title', 'You Can See Everything', ''],
      ['film_year', '', 'Optional: helps find the right film image'],
      ['certificate', '15', ''],
      ['showtime', new Date(2026, 11, 6, 19, 0), 'Date and time of the film'],
      ['screen', 'Screen 1', ''],
      ['cinema', 'Arts Picturehouse Cambridge', ''],
      ['cinema_url', 'https://www.picturehouses.com/cinema/arts-picturehouse-cambridge', ''],
      ['meet_time', '18:50', ''],
      ['meet_place', "Porters' Lodge", ''],
      ['capacity', 10, 'Raise this any time; the waitlist moves up automatically'],
      ['open', true, 'Set to FALSE to close signups'],
      ['opens_at', '', 'Optional date and time. Before it, the page shows only a countdown'],
      ['whatsapp_link', '', 'Group invite link, shown to people who are going'],
      ['signup_page_url', 'https://mbeavitt.github.io/film_club/signup/', 'Used for cancel links in emails'],
      ['film_url', '', 'Optional override for where the title links'],
      ['image_url', '', 'Optional override for the film image']
    ];
    ev.getRange(1, 1, rows.length, 3).setValues(rows);
    ev.getRange('B10').setNumberFormat('@').setValue('18:50');
    ev.getRange('B6').setNumberFormat('ddd d mmm yyyy, HH:mm');
    ev.getRange('B14').setNumberFormat('ddd d mmm yyyy, HH:mm');
    ev.getRange('A1:C1').setFontWeight('bold');
    ev.setColumnWidth(1, 150); ev.setColumnWidth(2, 320); ev.setColumnWidth(3, 380);
    ev.setFrozenRows(1);
  }
  var su = ss.getSheetByName('Signups');
  if (!su) {
    su = ss.insertSheet('Signups');
    su.getRange(1, 1, 1, SIGNUP_HEADERS.length).setValues([SIGNUP_HEADERS]).setFontWeight('bold');
    su.setFrozenRows(1);
  }
}

// ---------- helpers ----------

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw busyError_();
  try { return fn(); } finally { lock.releaseLock(); }
}

function busyError_() {
  var err = new Error('Lots of people are signing up right now. Please try again in a moment.');
  err.busy = true;
  return err;
}

function errorOut_(err) {
  return { ok: false, busy: !!err.busy, error: String(err.message || err) };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(s, max) {
  var out = String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  return /^[=+\-@]/.test(out) ? "'" + out : out; // keep the Sheet from treating input as a formula
}

function esc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
