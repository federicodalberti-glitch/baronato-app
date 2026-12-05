/* Funzioni comuni dell'app Baronato: accesso, chiamate al backend, coda offline, lettura scontrino. */
(function () {
  "use strict";
  const CFG = window.BARONATO_CONFIG || {};
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  const VERSION = "15";
  const AUTH_KEY = "baronato-auth", QUEUE_KEY = "baronato-coda";

  async function call(action, payload, opts) {
    if (!CFG.backendUrl) throw { code: "config", message: "Indirizzo del backend non configurato (config.js)." };
    const auth = LS.get(AUTH_KEY, null);
    const body = Object.assign({ action }, payload || {}, action === "login" ? {} : { token: auth && auth.token });
    let res;
    try {
      // text/plain evita la richiesta preliminare CORS, che Apps Script non gestisce
      // tempo massimo: così un server che non risponde non lascia l'app bloccata
      const ctl = new AbortController(), ms = (opts && opts.timeout) || (action === "login" ? 30000 : 90000);
      const timer = setTimeout(() => ctl.abort(), ms);
      try { res = await fetch(CFG.backendUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow", signal: ctl.signal }); }
      finally { clearTimeout(timer); }
    } catch (e) {
      if (e && e.name === "AbortError") throw { code: "timeout", message: "Il server non risponde." };
      throw { code: "offline", message: "Nessuna connessione." };
    }
    let data;
    try { data = await res.json(); } catch (e) { throw { code: "server", message: "Risposta non valida dal server." }; }
    if (!data.ok) {
      if (data.error === "sessione_scaduta" && !(opts && opts.keepAuth)) { LS.del(AUTH_KEY); window.dispatchEvent(new Event("baronato-logout")); }
      throw { code: data.error || "errore", message: data.error || "Errore" };
    }
    return data;
  }

  const auth = {
    get() { return LS.get(AUTH_KEY, null); },
    async login(nome, pin) { const r = await call("login", { nome, pin }); LS.set(AUTH_KEY, { token: r.token, nome: r.nome, ruolo: r.ruolo }); return r; },
    logout() { LS.del(AUTH_KEY); }
  };

  /* Coda: se manca la rete la chiusura resta sul telefono e parte appena torna la connessione. */
  const queue = {
    list() { return LS.get(QUEUE_KEY, []); },
    add(item) { const q = queue.list().filter(x => !(x.action === item.action && x.key === item.key)); q.push(Object.assign({ at: Date.now() }, item)); LS.set(QUEUE_KEY, q); },
    async flush() {
      const q = queue.list(); if (!q.length) return { sent: 0, left: 0 };
      const left = []; let sent = 0;
      for (const it of q) {
        try { await call(it.action, it.payload); sent++; }
        catch (e) { if (e.code === "offline" || e.code === "server") left.push(it); else left.push(Object.assign({}, it, { error: e.message })); }
      }
      LS.set(QUEUE_KEY, left); return { sent, left: left.length };
    }
  };
  window.addEventListener("online", () => queue.flush().then(r => { if (r.sent) window.dispatchEvent(new CustomEvent("baronato-sent", { detail: r })); }));

  /* Lettura del testo OCR dello scontrino di chiusura (Nexi / PostePay).
     Righe tipiche: "PostePay S.p.A." / "Pagamenti EUR 965,00" / "Totale EUR 965,00" / "BANCOMAT" ... / "TOTALE POS EUR 1.029,00" / "DATA 28/11/26 ORA 03:34" / "TML 13621265" */
  function euro(s) {
    if (!s) return null;
    let t = String(s).replace(/[^\d.,]/g, "");
    const m = t.match(/(\d{1,3}(?:[.\s]\d{3})*|\d+)[,.](\d{2})$/);
    if (!m) return null;
    return Number(m[1].replace(/[.\s]/g, "") + "." + m[2]);
  }
  function parseReceipt(text) {
    const lines = String(text || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const out = { circuiti: [], totale_pos: null, data: null, ora: null, tml: null, testo: text };
    let current = null;
    const amountIn = l => { const m = l.match(/(\d{1,3}(?:[.\s]\d{3})*[,.]\d{2})\s*$/); return m ? euro(m[1]) : null; };
    // importo sulla stessa riga o nelle due successive, purché siano solo "EUR" e cifre
    const amountNear = i => { for (let k = i; k <= i + 2 && k < lines.length; k++) { if (k > i && !/^(EUR|€)?\s*[\d.,\s]*$/i.test(lines[k])) break; const v = amountIn(lines[k]); if (v != null) return v; } return null; };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i], u = l.toUpperCase().replace(/0/g, "O");
      if (/TML/.test(u) && !out.tml) { const m = (l + " " + (lines[i + 1] || "")).match(/(\d{6,})/); if (m) out.tml = m[1]; }
      if (/DATA/.test(u) && !out.data) {
        const m = l.match(/(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{2,4})/);
        if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; out.data = y + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0"); }
        const o = l.match(/(\d{1,2})[:.](\d{2})\s*$/); if (o) out.ora = o[1].padStart(2, "0") + ":" + o[2];
      }
      if (/ORA/.test(u) && !out.ora) { const o = l.match(/ORA\s*(\d{1,2})[:.](\d{2})/i); if (o) out.ora = o[1].padStart(2, "0") + ":" + o[2]; }
      if (/POSTE\s*PA/.test(u)) { current = { nome: "PostePay", importo: null }; out.circuiti.push(current); continue; }
      if (/BANCOMAT|PAGOBANCOMAT/.test(u) && !/TOTALE\s*POS/.test(u)) { current = { nome: "Bancomat", importo: null }; out.circuiti.push(current); continue; }
      if (/^(VISA|MASTERCARD|MAESTRO|AMEX|AMERICAN EXPRESS|DINERS|JCB|UNIONPAY)/.test(u)) { current = { nome: l.split(/\s/)[0], importo: null }; out.circuiti.push(current); continue; }
      if (/TOTALE\s*P[O0]S/.test(u)) { const v = amountNear(i); if (v != null) out.totale_pos = v; current = null; continue; }
      if (/TOTALE\s*H[O0]ST/.test(u)) { const v = amountNear(i); if (v != null && out.totale_pos == null) out.totale_pos = v; continue; }
      if (current && /^.?T?[O0]TALE/.test(u)) { const v = amountNear(i); if (v != null) current.importo = v; continue; }
      if (current && current.importo == null && /PAGAMENTI/.test(u)) { const v = amountNear(i); if (v != null) current.importo = v; }
    }
    out.circuiti = out.circuiti.filter(c => c.importo != null || out.circuiti.length <= 2);
    const somma = Math.round(out.circuiti.reduce((a, c) => a + (c.importo || 0), 0) * 100) / 100;
    out.coerente = out.totale_pos != null && out.circuiti.length > 0 && Math.abs(somma - out.totale_pos) < 0.01;
    return out;
  }

  window.Baronato = { VERSION, CFG, call, auth, queue, parseReceipt, LS };
})();
