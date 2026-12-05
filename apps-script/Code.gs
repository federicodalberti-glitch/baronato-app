/**
 * Backend dell'app Baronato (chiusure serali + fatture).
 * Si installa una volta: Estensioni > Apps Script dal Foglio Google, incolla questo file,
 * poi Esegui > setup, poi Implementa come App web
 * (Esegui come: me; Chi ha accesso: chiunque).
 *
 * Fogli creati da setup():
 *  - Utenti:     nome | pin | ruolo (staff/admin) | attivo (SI/NO)
 *  - Chiusure:   una riga per serata (ultima versione), colonne leggibili + JSON completo
 *  - Log:        ogni invio, anche le correzioni (non si cancella)
 *  - Movimenti:  fatture e pagamenti (solo admin)
 *  - Sessioni:   token di accesso (si rinnovano a ogni login)
 */

var VERSION = '1.4.1';
var TOKEN_DAYS = 120;
var STAFF_ARCHIVE_DAYS = 45;   // lo staff vede solo le ultime serate; gli admin vedono tutto

var CH_COLS = ['data','giorno','fonte','pos','cash','incasso','tessere_n','tessere_euro','libri_pos','staff',
  'costo_personale','pagati_cassa','da_pagare','spese','spese_anticipate','fondo_trovato','contato','fondo_lasciato',
  'busta','differenza_cassa','avvisi','note','inviata_da','inviata_il','versione','foto','json'];
var INI_COLS = ['id','situazione_al','nome','importo','causale','creato_da','creato_il'];
var PAG_COLS = ['id','data','nome','importo','modo','nota','creato_da','creato_il']; // debiti verso lo staff pagati fuori dalle chiusure (bonifico ecc.)
var MOV_COLS = ['id','data','tipo','controparte','categoria','competenza','descrizione','importo','iva','numero',
  'stato','scadenza','metodo','data_pagamento','socio','restituito','note','allegato','creato_da','aggiornato_il','json'];

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, 'Utenti', ['nome','pin','ruolo','attivo']);
  ensureSheet_(ss, 'Chiusure', CH_COLS);
  ensureSheet_(ss, 'Log', ['quando','chi','azione','data','json']);
  ensureSheet_(ss, 'Movimenti', MOV_COLS);
  ensureSheet_(ss, 'Sessioni', ['token','nome','ruolo','scade']);
  ensureSheet_(ss, 'DebitiIniziali', INI_COLS);
  ensureSheet_(ss, 'PagamentiStaff', PAG_COLS);
  var u = ss.getSheetByName('Utenti');
  if (u.getLastRow() < 2) {
    u.appendRow(['Federico', String(randomPin_()), 'admin', 'SI']);
    u.appendRow(['Giacomo', String(randomPin_()), 'admin', 'SI']);
    u.appendRow(['Staff1', String(randomPin_()), 'staff', 'NO']);
    u.appendRow(['Staff2', String(randomPin_()), 'staff', 'NO']);
  }
  u.getRange('B:B').setNumberFormat('@');
  folder_('Baronato app - foto scontrini');
  folder_('Baronato app - fatture');
  DocumentApp.getActiveDocument; UrlFetchApp.getRequest; // fa chiedere subito tutte le autorizzazioni
  return 'Setup completato. Controlla i PIN nel foglio Utenti.';
}

function doGet() {
  return json_({ ok: true, app: 'baronato', version: VERSION });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'richiesta_non_valida' }); }
  var lock = LockService.getScriptLock();
  try {
    if (req.action === 'login') return json_(login_(req.nome, req.pin));
    var s = session_(req.token);
    if (!s) return json_({ ok: false, error: 'sessione_scaduta' });
    switch (req.action) {
      case 'ping': return json_({ ok: true, nome: s.nome, ruolo: s.ruolo, version: VERSION });
      case 'ocr': return json_(ocr_(req.image));
      case 'saveChiusura': lock.waitLock(20000); return json_(saveChiusura_(s, req.doc, req.foto || []));
      case 'listChiusure': return json_(listChiusure_(s));
      case 'debiti': return json_(debiti_());
      case 'saveDebitoIniziale': requireAdmin_(s); lock.waitLock(20000); return json_(saveDebitoIniziale_(s, req.doc));
      case 'savePagamentoStaff': requireAdmin_(s); lock.waitLock(20000); return json_(savePagamentoStaff_(s, req.doc));
      case 'deletePagamentoStaff': requireAdmin_(s); lock.waitLock(20000); return json_(deletePagamentoStaff_(s, req.id));
      case 'deleteDebitoIniziale': requireAdmin_(s); lock.waitLock(20000); return json_(deleteDebitoIniziale_(s, req.id));
      case 'getFoto': return json_(getFoto_(req.id));
      case 'saveMovimento': requireAdmin_(s); lock.waitLock(20000); return json_(saveMovimento_(s, req.doc, req.allegato));
      case 'deleteMovimento': requireAdmin_(s); lock.waitLock(20000); return json_(deleteMovimento_(s, req.id));
      case 'listMovimenti': requireAdmin_(s); return json_(listMovimenti_());
      default: return json_({ ok: false, error: 'azione_sconosciuta' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ---------- accesso ---------- */
function login_(nome, pin) {
  nome = String(nome || '').trim().toLowerCase(); pin = String(pin || '').trim();
  if (!nome || !pin) return { ok: false, error: 'credenziali_mancanti' };
  var cache = CacheService.getScriptCache(), k = 'fail_' + nome, fails = Number(cache.get(k) || 0);
  if (fails >= 5) return { ok: false, error: 'troppi_tentativi' };
  var rows = sheet_('Utenti').getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toLowerCase() === nome && String(rows[i][1]).trim() === pin && String(rows[i][3]).toUpperCase() !== 'NO') {
      var token = Utilities.getUuid(), ruolo = String(rows[i][2]).trim() === 'admin' ? 'admin' : 'staff';
      var scade = new Date(Date.now() + TOKEN_DAYS * 864e5);
      sheet_('Sessioni').appendRow([token, String(rows[i][0]).trim(), ruolo, scade]);
      cache.remove(k);
      return { ok: true, token: token, nome: String(rows[i][0]).trim(), ruolo: ruolo };
    }
  }
  cache.put(k, String(fails + 1), 900);
  return { ok: false, error: 'pin_errato' };
}
function session_(token) {
  if (!token) return null;
  var cache = CacheService.getScriptCache(), c = cache.get('s_' + token);
  if (c) return JSON.parse(c);
  var rows = sheet_('Sessioni').getDataRange().getValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (rows[i][0] === token) {
      if (new Date(rows[i][3]) < new Date()) return null;
      var s = { nome: rows[i][1], ruolo: rows[i][2] };
      // l'utente disattivato perde l'accesso
      var us = sheet_('Utenti').getDataRange().getValues();
      for (var j = 1; j < us.length; j++) if (String(us[j][0]).trim() === s.nome && String(us[j][3]).toUpperCase() === 'NO') return null;
      cache.put('s_' + token, JSON.stringify(s), 600);
      return s;
    }
  }
  return null;
}
function requireAdmin_(s) { if (s.ruolo !== 'admin') throw new Error('solo_amministratori'); }

/* ---------- chiusure ---------- */
function saveChiusura_(s, doc, foto) {
  if (!doc || !/^\d{4}-\d{2}-\d{2}$/.test(doc.data)) return { ok: false, error: 'data_non_valida' };
  var dir = folder_('Baronato app - foto scontrini'), ids = [];
  foto.forEach(function (f, i) {
    if (!f || !f.dataUrl) return;
    var b64 = String(f.dataUrl).split(',')[1];
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg', doc.data + '_pos' + (i + 1) + '_' + Date.now() + '.jpg');
    ids.push(dir.createFile(blob).getId());
  });
  if (ids.length) doc.fotoIds = ids;
  doc.inviataDa = s.nome; doc.inviataIl = new Date().toISOString();
  var sh = sheet_('Chiusure'), rows = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  var rowIdx = -1;
  for (var i = 1; i < rows.length; i++) if (fmtDate_(rows[i][0]) === doc.data) { rowIdx = i + 1; break; }
  if (rowIdx > 0) {
    var prev = parse_(sh.getRange(rowIdx, CH_COLS.length).getValue());
    doc.versione = (prev && prev.versione || 1) + 1;
    if (!ids.length && prev && prev.fotoIds) doc.fotoIds = prev.fotoIds;
  } else doc.versione = 1;
  var row = chRow_(doc);
  if (rowIdx > 0) sh.getRange(rowIdx, 1, 1, row.length).setValues([row]); else sh.appendRow(row);
  sheet_('Log').appendRow([new Date(), s.nome, 'chiusura', doc.data, JSON.stringify(doc)]);
  return { ok: true, versione: doc.versione, fotoIds: doc.fotoIds || [] };
}
function chRow_(d) {
  var k = d.calcoli || {};
  var staff = (d.persone || []).map(function (p) { return p.nome + ' ' + p.importo + (p.ruolo !== 'staff' ? ' (' + p.ruolo + ')' : '') + (p.pagato === 'da_pagare' ? ' da pagare' : p.pagato === 'parte' ? ' (pagati ' + p.pagatoEuro + ')' : ''); }).join(', ');
  return [d.data, d.giorno, d.fonte || 'app', k.pos, d.cash, k.incasso, d.tessereN, d.tessereEuro, d.libriPos, staff,
    k.costoPersonale, k.pagatiCassa, k.daPagare, k.speseTot, k.speseAnticipate, d.fondoTrovato, d.contato, d.fondoLasciato,
    d.busta, k.differenzaCassa, (d.avvisi || []).map(function (a) { return a.testo; }).join(' | '), d.note || '',
    d.inviataDa, d.inviataIl, d.versione, (d.fotoIds || []).join(','), JSON.stringify(d)].map(function (v) { return v == null ? '' : v; });
}
function listChiusure_(s) {
  var sh = sheet_('Chiusure'); if (sh.getLastRow() < 2) return { ok: true, chiusure: [] };
  var vals = sh.getRange(2, CH_COLS.length, sh.getLastRow() - 1, 1).getValues();
  var lim = new Date(Date.now() - STAFF_ARCHIVE_DAYS * 864e5).toISOString().slice(0, 10);
  var out = [];
  vals.forEach(function (r) { var d = parse_(r[0]); if (d && (s.ruolo === 'admin' || d.data >= lim)) out.push(d); });
  return { ok: true, chiusure: out, limitato: s.ruolo !== 'admin' };
}
/* Debiti verso lo staff: servono tutte le chiusure fatte con l'app, anche oltre i 45 giorni dell'archivio staff.
   Si mandano solo i campi che servono al calcolo. */
function debiti_() {
  var sh = sheet_('Chiusure'); if (sh.getLastRow() < 2) return { ok: true, chiusure: [], iniziali: listIniziali_(), pagamenti: listPagStaff_(), staff: staffList_([]), cash: [] };
  var vals = sh.getRange(2, CH_COLS.length, sh.getLastRow() - 1, 1).getValues(), out = [], docs = [], cash = [];
  var lim = new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
  vals.forEach(function (r) {
    var d = parse_(r[0]); if (!d) return;
    // storico dei contanti incassati (anche serate da foto): serve al controllo "contanti fuori dal solito"
    if (d.data >= lim && d.cash != null && d.cash !== '') { cash.push({ data: d.data, cash: Number(d.cash) }); docs.push(d); }
    if (d.fonte === 'storico') return;
    out.push({ data: d.data, fonte: d.fonte,
      persone: (d.persone || []).filter(function (p) { return p.pagato === 'da_pagare' || p.pagato === 'parte'; }).map(function (p) { return { nome: p.nome, pagato: p.pagato, importo: p.importo, pagatoEuro: p.pagatoEuro }; }),
      spese: (d.spese || []).filter(function (x) { return x.pagatoDa === 'anticipo'; }).map(function (x) { return { chi: x.chi, pagatoDa: x.pagatoDa, importo: x.importo }; }),
      prestiti: d.prestiti || [], pagamentiDebiti: d.pagamentiDebiti || [] });
  });
  return { ok: true, chiusure: out, iniziali: listIniziali_(), pagamenti: listPagStaff_(), staff: staffList_(docs), cash: cash };
}
/* Staff abituale: chi è attivo nel foglio Utenti più chi ha lavorato negli ultimi 90 giorni, con l'ultimo compenso.
   Dal foglio Utenti si leggono solo nome e attivo, mai il PIN. */
function staffList_(docs) {
  var m = {}, lim = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
  docs.slice().sort(function (a, b) { return a.data < b.data ? 1 : -1; }).forEach(function (d) {
    (d.persone || []).forEach(function (p) {
      if (p.ruolo !== 'staff' || !p.nome) return; var k = String(p.nome).trim().toLowerCase();
      if (!m[k]) m[k] = { nome: String(p.nome).trim(), n: 0, compenso: null, imp: [], turno: p.turno || 'intero' };
      if (d.data >= lim) m[k].n++;
      if (Number(p.importo) > 0) m[k].imp.push(Number(p.importo));
    });
  });
  // compenso proposto: il più frequente nelle ultime 6 serate (a parità, il più recente)
  Object.keys(m).forEach(function (k) { var v = m[k].imp.slice(0, 6), c = {}, best = v.length ? v[0] : null;
    v.forEach(function (x) { c[x] = (c[x] || 0) + 1; }); v.forEach(function (x) { if (c[x] > c[best]) best = x; }); m[k].compenso = best; delete m[k].imp; });
  var u = sheet_('Utenti'); if (u && u.getLastRow() > 1) {
    var nomi = u.getRange(2, 1, u.getLastRow() - 1, 1).getValues(), att = u.getRange(2, 4, u.getLastRow() - 1, 1).getValues();
    nomi.forEach(function (r, i) { var n = String(r[0]).trim(); if (!n || String(att[i][0]).trim().toUpperCase() === 'NO') return;
      var k = n.toLowerCase(); if (!m[k]) m[k] = { nome: n, n: 0, compenso: null, turno: 'intero' }; });
  }
  return Object.keys(m).map(function (k) { return m[k]; }).filter(function (x) { return x.n > 0 || x.compenso == null; });
}
/* Pagamenti di debiti verso lo staff fatti fuori da una chiusura (bonifico, contanti di un socio...). */
function pagSheet_() { return ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), 'PagamentiStaff', PAG_COLS); }
function listPagStaff_() {
  var sh = pagSheet_(); if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, PAG_COLS.length).getValues().map(function (r) {
    return { id: String(r[0]), data: fmtDate_(r[1]), nome: String(r[2]), importo: Number(r[3]) || 0, modo: String(r[4] || ''), nota: String(r[5] || ''), creatoDa: String(r[6] || '') };
  }).filter(function (x) { return x.id && x.nome; });
}
function savePagamentoStaff_(s, d) {
  if (!d || !String(d.nome || '').trim() || !(Number(d.importo) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(d.data || '')) return { ok: false, error: 'dati_non_validi' };
  var id = 'pag_' + Date.now().toString(36);
  pagSheet_().appendRow([id, d.data, String(d.nome).trim(), Number(d.importo), String(d.modo || 'bonifico'), String(d.nota || '').trim(), s.nome, new Date()]);
  sheet_('Log').appendRow([new Date(), s.nome, 'pagamento debito staff', d.data, JSON.stringify(d)]);
  return { ok: true, pagamenti: listPagStaff_() };
}
function deletePagamentoStaff_(s, id) {
  var sh = pagSheet_(), ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = 1; i < ids.length; i++) if (String(ids[i][0]) === id) {
    sheet_('Log').appendRow([new Date(), s.nome, 'elimina pagamento debito staff', '', JSON.stringify(sh.getRange(i + 1, 1, 1, PAG_COLS.length).getValues()[0])]);
    sh.deleteRow(i + 1); return { ok: true, pagamenti: listPagStaff_() };
  }
  return { ok: false, error: 'non_trovato' };
}
/* Saldi di partenza dei debiti verso lo staff, inseriti a mano da un amministratore. */
function iniSheet_() { return ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), 'DebitiIniziali', INI_COLS); }
function listIniziali_() {
  var sh = iniSheet_(); if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, INI_COLS.length).getValues().map(function (r) {
    return { id: String(r[0]), situazioneAl: fmtDate_(r[1]), nome: String(r[2]), importo: Number(r[3]) || 0, causale: String(r[4] || '') };
  }).filter(function (x) { return x.id && x.nome; });
}
function saveDebitoIniziale_(s, d) {
  if (!d || !String(d.nome || '').trim() || !(Number(d.importo) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(d.situazioneAl || '')) return { ok: false, error: 'dati_non_validi' };
  var sh = iniSheet_(), id = 'ini_' + Date.now().toString(36);
  sh.appendRow([id, d.situazioneAl, String(d.nome).trim(), Number(d.importo), String(d.causale || '').trim(), s.nome, new Date()]);
  sheet_('Log').appendRow([new Date(), s.nome, 'debito iniziale', d.situazioneAl, JSON.stringify(d)]);
  return { ok: true, iniziali: listIniziali_() };
}
function deleteDebitoIniziale_(s, id) {
  var sh = iniSheet_(), ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = 1; i < ids.length; i++) if (String(ids[i][0]) === id) {
    sheet_('Log').appendRow([new Date(), s.nome, 'elimina debito iniziale', '', JSON.stringify(sh.getRange(i + 1, 1, 1, INI_COLS.length).getValues()[0])]);
    sh.deleteRow(i + 1); return { ok: true, iniziali: listIniziali_() };
  }
  return { ok: false, error: 'non_trovato' };
}
function getFoto_(id) {
  var f = DriveApp.getFileById(id);
  if (!isInFolder_(f, 'Baronato app - foto scontrini')) return { ok: false, error: 'non_trovata' };
  return { ok: true, dataUrl: 'data:image/jpeg;base64,' + Utilities.base64Encode(f.getBlob().getBytes()) };
}

/* ---------- lettura scontrino (OCR di Google Drive) ----------
   Usa l'API REST di Drive v3 con il token dello script: non serve aggiungere il servizio avanzato "Drive API".
   Il file immagine viene convertito in Documento Google (che fa l'OCR), letto e poi cestinato. */
function ocr_(dataUrl) {
  if (!dataUrl) return { ok: false, error: 'immagine_mancante' };
  var parts = String(dataUrl).split(','), mime = (parts[0].match(/data:(.*?);/) || [])[1] || 'image/jpeg';
  var bytes = Utilities.base64Decode(parts[1]);
  var boundary = 'baronato' + Date.now();
  var meta = JSON.stringify({ name: 'ocr_tmp_' + Date.now(), mimeType: 'application/vnd.google-apps.document' });
  var head = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta +
    '\r\n--' + boundary + '\r\nContent-Type: ' + mime + '\r\n\r\n').getBytes();
  var tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=it&fields=id', {
    method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: head.concat(bytes, tail),
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) return { ok: false, error: 'ocr_drive_' + res.getResponseCode() };
  var id = JSON.parse(res.getContentText()).id;
  var text = DocumentApp.openById(id).getBody().getText();
  try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {}
  return { ok: true, text: text };
}

/* ---------- fatture e pagamenti ---------- */
function saveMovimento_(s, doc, allegato) {
  if (!doc || !doc.id) return { ok: false, error: 'dati_mancanti' };
  if (allegato && allegato.dataUrl) {
    var parts = String(allegato.dataUrl).split(','), mime = (parts[0].match(/data:(.*?);/) || [])[1] || 'application/octet-stream';
    var f = folder_('Baronato app - fatture').createFile(Utilities.newBlob(Utilities.base64Decode(parts[1]), mime, (doc.data || '') + ' ' + (doc.controparte || '') + ' ' + (allegato.nome || 'documento')));
    doc.allegato = { id: f.getId(), nome: allegato.nome || f.getName(), url: f.getUrl() };
  }
  doc.aggiornatoDa = s.nome; doc.aggiornatoIl = new Date().toISOString(); if (!doc.creatoDa) doc.creatoDa = s.nome;
  var sh = sheet_('Movimenti'), ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues(), rowIdx = -1;
  for (var i = 1; i < ids.length; i++) if (ids[i][0] === doc.id) { rowIdx = i + 1; break; }
  var row = [doc.id, doc.data, doc.tipo, doc.controparte, doc.categoria, doc.competenza, doc.descrizione, doc.importo, doc.iva, doc.numero,
    doc.stato, doc.scadenza, doc.metodo, doc.dataPagamento, doc.socio, doc.restituito == null ? '' : (doc.restituito ? 'SI' : 'NO'), doc.note,
    doc.allegato ? doc.allegato.url : '', doc.creatoDa, doc.aggiornatoIl, JSON.stringify(doc)].map(function (v) { return v == null ? '' : v; });
  if (rowIdx > 0) sh.getRange(rowIdx, 1, 1, row.length).setValues([row]); else sh.appendRow(row);
  sheet_('Log').appendRow([new Date(), s.nome, 'movimento', doc.data, JSON.stringify(doc)]);
  return { ok: true, doc: doc };
}
function deleteMovimento_(s, id) {
  var sh = sheet_('Movimenti'), ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (var i = 1; i < ids.length; i++) if (ids[i][0] === id) {
    sheet_('Log').appendRow([new Date(), s.nome, 'elimina movimento', '', sh.getRange(i + 1, MOV_COLS.length).getValue()]);
    sh.deleteRow(i + 1); return { ok: true };
  }
  return { ok: false, error: 'non_trovato' };
}
function listMovimenti_() {
  var sh = sheet_('Movimenti'); if (sh.getLastRow() < 2) return { ok: true, movimenti: [] };
  var vals = sh.getRange(2, MOV_COLS.length, sh.getLastRow() - 1, 1).getValues();
  return { ok: true, movimenti: vals.map(function (r) { return parse_(r[0]); }).filter(Boolean) };
}

/* ---------- utilità ---------- */
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function sheet_(n) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(n); }
function ensureSheet_(ss, n, cols) { var s = ss.getSheetByName(n) || ss.insertSheet(n); if (s.getLastRow() === 0) { s.appendRow(cols); s.setFrozenRows(1); } return s; }
function parse_(v) { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function fmtDate_(v) { if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd'); return String(v); }
/* Da eseguire a mano dall'editor se qualcuno resta bloccato dopo 5 PIN sbagliati (altrimenti il blocco scade da solo in 15 minuti). */
function sbloccaAccessi() {
  var nomi = sheet_('Utenti').getDataRange().getValues().slice(1).map(function (r) { return 'fail_' + String(r[0]).trim().toLowerCase(); });
  CacheService.getScriptCache().removeAll(nomi);
  return 'Sbloccati: ' + nomi.length + ' utenti.';
}
function randomPin_() { return Math.floor(1000 + Math.random() * 9000); }
function folder_(name) {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('folder_' + name);
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var f = DriveApp.createFolder(name); props.setProperty('folder_' + name, f.getId()); return f;
}
function isInFolder_(file, name) {
  var id = PropertiesService.getScriptProperties().getProperty('folder_' + name), it = file.getParents();
  while (it.hasNext()) if (it.next().getId() === id) return true;
  return false;
}
