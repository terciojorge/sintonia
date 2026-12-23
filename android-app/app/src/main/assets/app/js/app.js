/* Atl Player — generic IPTV player for LG webOS
 * Sources: Xtream Codes login or any M3U URL. Everything runs on the TV; no server needed.
 */
(function () {
'use strict';

/* ================= storage ================= */
/* PERFIS (até 4). Cada perfil tem os seus próprios Favoritos, Assistir Depois, histórico (com o progresso), times,
 * lembretes, idioma do áudio e preferências de categorias (ordem e filtro). O resto é global: listas cadastradas,
 * legenda, versões do canal, abertura marcada, senha do conteúdo adulto e as chaves de API.
 *
 * O perfil Principal (p1) continua usando os nomes de chave que já existiam ('atl.favs', 'atl.hist'...): quem já
 * tinha dados não perde nada e não precisa de migração. Os outros perfis gravam em 'atl.p.<id>.<chave>'. */
var PROFILE_MAIN = 'p1', PROFILE_MAX = 4;
var PROFILE_KEYS = ['favs', 'later', 'pos', 'hist', 'teams', 'rem', 'sort', 'hideBr', 'listId', 'pcfg', 'ver'];
/* nome real da chave no armazenamento: só as chaves do perfil (e as cópias 'data.<lista>') recebem o prefixo */
function scoped(k, pid) {
  pid = pid || PROFILE;
  if (pid === PROFILE_MAIN) return k;
  return PROFILE_KEYS.indexOf(k) >= 0 || k.indexOf('data.') === 0 ? 'p.' + pid + '.' + k : k;
}
function rawGet(k) { try { var v = localStorage.getItem('atl.' + k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function rawSet(k, v) { try { localStorage.setItem('atl.' + k, JSON.stringify(v)); } catch (e) {} }
var PROFILE = (function () { var v = rawGet('profileOn'); return typeof v === 'string' && /^p\d+$/.test(v) ? v : PROFILE_MAIN; })();
function load(k, d) { var v = rawGet(scoped(k)); return v == null ? d : v; }
/* Na TV as chaves de API ficam guardadas pelo Android (SintoniaBridge), fora do armazenamento da página.
 * O que é gravado em 'cfg' vai sem elas; na memória (S.cfg) elas continuam, para o app usar. */
var CHAVES_API = ['tmdbKey', 'omdbKey', 'wyzieKey', 'osKey'];
function ponteChaves() { var b = window.SintoniaBridge; return b && b.obterChavesApi && b.salvarChavesApi ? b : null; }
function save(k, v) {
  if (k === 'cfg' && ponteChaves()) { v = Object.assign({}, v); CHAVES_API.forEach(function (n) { delete v[n]; }); }
  rawSet(scoped(k), v);
}
/* a lista de perfis nunca fica vazia, e o perfil em uso sempre existe nela */
var PROFILES = rawGet('profiles');
if (!Array.isArray(PROFILES) || !PROFILES.length || !PROFILES.some(function (p) { return p.id === PROFILE_MAIN; })) {
  PROFILES = [{ id: PROFILE_MAIN, name: 'Principal', avatar: 0, listId: null }]; rawSet('profiles', PROFILES);
}
if (!PROFILES.some(function (p) { return p.id === PROFILE; })) { PROFILE = PROFILE_MAIN; rawSet('profileOn', PROFILE); }
var saveT = {};
function saveSoon(k) { clearTimeout(saveT[k]); saveT[k] = setTimeout(function () { save(k, S[k]); }, 2000); }

var DEFAULT_CFG = { type: 'xtream', server: '', user: '', pass: '', m3u: '', liveFormat: 'm3u8', quality: 'best',
  tmdbKey: '', omdbKey: '', osKey: '', prefAudio: 'en', prefSub: 'pt-br', subSize: 48, subColor: 'white', adultLock: true, pin: '0000', remMin: 10, rateSrc: 'auto', wyzieKey: '', nextMode: '30', groupVod: 'on' };
var S = {
  cfg: Object.assign({}, DEFAULT_CFG, load('cfg', {})),
  live: [], liveCats: [], movies: [], movieCats: [], series: [], seriesCats: [],
  byKey: {}, favs: load('favs', []), later: load('later', []), pos: load('pos', {}), hist: load('hist', []), intro: load('intro', {}),
  ratings: load('ratings', {}), subs: load('subs', { files: {}, last: {} }), stills: {}, sort: load('sort', 'year'), exp: '', fresh: false,
  brs: load('brs', {}), trk: load('trk', {}), hideBr: load('hideBr', false), rem: load('rem', []), teams: load('teams', []),
  ver: load('ver', {}), genre: '', epAlias: {},
  view: null, cat: {}, spot: {}, loaded: false
};
// agrupamento de versões de filmes e séries: 'on' (padrão) ou 'off'
if (S.cfg.groupVod !== 'off') S.cfg.groupVod = 'on';
// modos de versões do canal: 'best' (Melhor), 'h265' (Só H.265) e 'all' (Mostrar todas). O antigo 'fhd265' é o Melhor.
if (S.cfg.quality !== 'h265' && S.cfg.quality !== 'all') S.cfg.quality = 'best';
// notes saved before the vote rule carry the unreliable scores: they are fetched again as titles appear
if (load('ratingsV', 0) < 2) { S.ratings = {}; save('ratings', {}); save('ratingsV', 2); }
// notes saved while the OMDb daily limit was hit came back without IMDb and were never asked again
if (load('ratingsV', 0) < 3) { Object.keys(S.ratings).forEach(function (k) { var r = S.ratings[k]; if (r && r.om && !r.imdb) delete r.om; }); save('ratings', S.ratings); save('ratingsV', 3); }
/* the notes live in IndexedDB: localStorage holds ~5 MB shared with everything else, and a full one
 * silently stopped saving them, so every visit looked them all up again */
var notesDb = null, notesWait = [], notesLoaded = false, notesDone, notesReady = new Promise(function (r) { notesDone = r; });
function notesIn() {
  if (notesLoaded) return; notesLoaded = true; notesDone();
  // posters drawn before the notes arrived get theirs now; "Mais Bem Avaliados" is put in order again
  $$('.poster').forEach(function (card) { var it = S.byKey[card.getAttribute('data-key')], c = it && cachedRating(it); if (c) showRate(card, it, c); });
  fillHero();
  var v = S.view, f = document.activeElement;
  if ((v === 'movies' || v === 'series') && S.sort === 'stars' && !S.q && $('#gridWrap') && !(f && f.closest && f.closest('#gridWrap') && +f.getAttribute('data-idx') > 5)) {
    var inGrid = f && f.closest && f.closest('#gridWrap'); showCat(v, S.cat[v] || '__all');
    if (inGrid) { var first = $('#gridWrap .poster'); if (first) focusEl(first); }
  }
}
function withNotesDb(fn) {
  if (notesDb) { fn(notesDb); return; }
  notesWait.push(fn); if (notesWait.length > 1) return;
  var req; try { req = indexedDB.open('atl-notas', 1); } catch (e) { notesWait = []; setTimeout(notesIn, 0); return; }
  req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
  req.onsuccess = function () { notesDb = req.result; var w = notesWait; notesWait = []; w.forEach(function (f) { f(notesDb); }); };
  req.onerror = function () { notesWait = []; notesIn(); };
}
function saveNotes() {
  withNotesDb(function (db) {
    try { db.transaction('kv', 'readwrite').objectStore('kv').put(S.ratings, 'ratings'); } catch (e) {}
  });
}
withNotesDb(function (db) {
  var r; try { r = db.transaction('kv', 'readonly').objectStore('kv').get('ratings'); } catch (e) { notesIn(); return; }
  r.onerror = notesIn;
  r.onsuccess = function () {
    var kept = r.result || {}, moved = Object.keys(S.ratings).length;
    Object.keys(kept).forEach(function (k) { if (!S.ratings[k]) S.ratings[k] = kept[k]; });
    if (moved) saveNotes(); // the copy that was in localStorage now lives here
    try { localStorage.removeItem('atl.ratings'); } catch (e) {}
    notesIn();
  };
});
// English became the preferred audio after this setting was already saved on the TVs
if (load('audioV', 0) < 1) { S.cfg.prefAudio = 'en'; save('cfg', S.cfg); save('audioV', 1); }
/* o idioma do áudio é do perfil; o perfil Principal que ainda não tem 'pcfg' segue usando o valor que já estava em cfg */
function applyProfileCfg() { var p = load('pcfg', null); if (p && p.prefAudio != null) S.cfg.prefAudio = p.prefAudio; }
applyProfileCfg();
// js/local-config.js é opcional e nunca vai para o repositório nem para o GitHub Pages (a workflow o remove): se existir
// no aparelho, preenche as chaves que ainda faltam; daí em diante cada TV mantém as suas nos Ajustes
var seeded = false;
['tmdbKey', 'osKey', 'omdbKey', 'wyzieKey'].forEach(function (k) { if (window.ATL_LOCAL && window.ATL_LOCAL[k] && !S.cfg[k]) { S.cfg[k] = window.ATL_LOCAL[k]; seeded = true; } });
if (seeded) save('cfg', S.cfg);
/* Chaves na TV: o Android é quem guarda. Na primeira vez, as que já estavam na página (Ajustes ou
 * js/local-config.js) passam para ele. Depois disso vale o que está no Android, e a página não guarda mais cópia. */
(function () {
  var ponte = ponteChaves(); if (!ponte) return;
  var salvas = {}, antes = load('cfg', {}), migrar = {};
  try { salvas = JSON.parse(ponte.obterChavesApi() || '{}'); } catch (e) {}
  CHAVES_API.forEach(function (k) {
    if (salvas[k]) S.cfg[k] = salvas[k];
    else if (S.cfg[k]) migrar[k] = S.cfg[k];
    else S.cfg[k] = '';
  });
  if (Object.keys(migrar).length) ponte.salvarChavesApi(JSON.stringify(migrar));
  if (CHAVES_API.some(function (k) { return antes[k]; })) save('cfg', S.cfg);
})();
// a copy of the last list that loaded, so a list that worked can't be lost
var LIST_KEYS = ['type', 'server', 'user', 'pass', 'm3u', 'alt', 'liveFormat'];
if (!S.cfg.server && !S.cfg.m3u) Object.assign(S.cfg, load('list', {}));
function keepList() { var o = {}; LIST_KEYS.forEach(function (k) { o[k] = S.cfg[k]; }); save('list', o); }
/* the saved lists, each with the name the user gave it; S.cfg always holds a copy of the active one */
var ENTRY_KEYS = ['type', 'server', 'user', 'pass', 'm3u', 'alt']; // 'alt' = endereços de servidor secundários (fallback)
S.lists = load('lists', null); S.listOn = load('listOn', null); S.draft = null; S.setSec = 'lists';
if (!S.lists) {
  S.lists = [];
  if (S.cfg.server || S.cfg.m3u) { var first = { id: 'l1', name: 'Minha Lista' }; ENTRY_KEYS.forEach(function (k) { first[k] = S.cfg[k]; }); S.lists.push(first); S.listOn = first.id; save('lists', S.lists); save('listOn', S.listOn); }
}

/* ================= helpers ================= */
var $ = function (s, r) { return (r || document).querySelector(s); };
var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); }
function fmtTime(t) { if (!isFinite(t) || t < 0) return ''; t = Math.floor(t); var h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s; }
function fmtLeft(s) { var m = Math.max(1, Math.round(s / 60)); return 'Faltam ' + (m < 60 ? m + ' min' : Math.floor(m / 60) + 'h ' + ('0' + m % 60).slice(-2) + 'min'); }
var toastT;
function toast(msg, ms) { var t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(function () { t.classList.add('hidden'); }, ms || 2600); }
function status(msg) { $('#status').textContent = msg || ''; if (msg) $('#busyMsg').textContent = msg; }
function busyOn() { return !$('#busy').classList.contains('hidden'); }
function setBusy(msg) { $('#busy').classList.toggle('hidden', !msg); if (msg) $('#busyMsg').textContent = msg; }
function setText(sel, txt) { var e = $(sel); if (e) e.textContent = txt; }
function b64(s) { try { return decodeURIComponent(escape(atob(s))); } catch (e) { return s || ''; } }
function timeoutFetch(url, opts, ms) {
  return new Promise(function (res, rej) {
    var done = false, t = setTimeout(function () { if (!done) { done = true; rej(new Error('Tempo esgotado')); } }, ms || 30000);
    fetch(url, opts).then(function (r) { if (!done) { done = true; clearTimeout(t); res(r); } }, function (e) { if (!done) { done = true; clearTimeout(t); rej(e); } });
  });
}
// providers answer 5xx now and then, mostly at startup: the list API gets a few more tries before showing an error
// `ms` troca o tempo limite padrão (usado para não esperar 2 min por um servidor principal fora do ar quando há reserva)
function getJSON(url, opts, tries, ms) {
  var api = /player_api\.php/.test(url), left = tries == null ? (api ? 3 : 0) : tries;
  return timeoutFetch(url, opts || (S.fresh ? { cache: 'reload' } : undefined), ms || (api ? 120000 : 40000)).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).catch(function (e) {
    if (!left || /HTTP 4|esgotado/.test(e.message)) throw e;
    if (!S.loaded) status('Servidor Ocupado, Tentando de Novo');
    return new Promise(function (res) { setTimeout(res, 2000 * (4 - left)); }).then(function () { return getJSON(url, opts, left - 1, ms); });
  });
}
function yearOf(name) { return (String(name).match(/[\(\[\s-]((?:19|20)\d{2})[\)\]]?/) || [])[1] || ''; }
function playerShown() { return !$('#player').classList.contains('hidden'); }
function miniOn() { return $('#player').classList.contains('mini'); }
// the preview pane plays inside the channel screen; only full screen counts as the player being open
function playerOpen() { return playerShown() && !miniOn(); }

/* images: only load what is on screen, in a reduced size */
function thumb(url, w) { return String(url || '').replace(/(image\.tmdb\.org\/t\/p\/)[^\/]+/, '$1w' + w); }
function imgTag(url, key, w) { return '<img class="lz" alt="" decoding="async"' + (url ? ' data-src="' + esc(thumb(url, w)) + '"' : '') + (key ? ' data-fill="' + esc(key) + '"' : '') + '>'; }
var lazyIO = window.IntersectionObserver ? new IntersectionObserver(function (es) {
  es.forEach(function (e) { if (e.isIntersecting) { lazyIO.unobserve(e.target); reveal(e.target); } });
}, { rootMargin: '300px' }) : null;
function reveal(el) {
  var src = el.getAttribute('data-src');
  if (src) el.src = src; else fillArt(el);
  // the note and the country only come with the TMDB lookup: every poster on screen asks once, not only the focused one
  if (src) { var it = S.byKey[el.getAttribute('data-fill')]; if (it && (S.hideBr || !rateDone(it))) fillArt(el); }
}
function observeImgs(root) { $$('img.lz:not([data-seen])', root).forEach(function (el) { el.setAttribute('data-seen', '1'); if (lazyIO) lazyIO.observe(el); else reveal(el); }); }
function paint(el, html) { el.innerHTML = html; observeImgs(el); }
// TMDB covers what the list lacks; two at a time so scrolling stays smooth
var artQueue = [], artBusy = 0;
function fillArt(el) { if (el.getAttribute('data-fill') && S.cfg.tmdbKey) { artQueue.push(el); if (artQueue.length > 60) artQueue.shift(); pumpArt(); } }
function pumpArt() {
  while (artBusy < 2 && artQueue.length && !playerOpen()) {
    (function (el) {
      var it = S.byKey[el.getAttribute('data-fill')];
      if (!it || !document.body.contains(el)) return;
      artBusy++;
      getRatings(it).then(function (r) {
        artBusy--;
        if (r && r.poster && !el.getAttribute('data-src')) el.src = thumb(r.poster, 185);
        var card = el.closest('.poster');
        if (card && r) { showRate(card, it, r); if (S.hideBr && isBr(it) && card !== document.activeElement) card.style.display = 'none'; }
        pumpArt();
      }, function () { artBusy--; pumpArt(); });
    })(artQueue.pop());
  }
}
document.addEventListener('error', function (e) {
  var t = e.target, src = t && t.getAttribute && t.getAttribute('data-src'); if (!t || t.tagName !== 'IMG') return;
  if (t.getAttribute('data-fill') && S.cfg.tmdbKey && !t._art) { t._art = 1; t.removeAttribute('data-src'); fillArt(t); return; }
  var alts = (t.getAttribute('data-alts') || '').split('|').filter(Boolean);
  if (alts.length) { t.setAttribute('data-alts', alts.slice(1).join('|')); t.setAttribute('data-src', alts[0]); reveal(t); return; }
  // nothing left to try: drop the image so the browser's broken-picture box never shows
  t.style.display = 'none'; if (t.parentNode) t.parentNode.classList.add('noimg');
}, true);

/* title cleanup for rating / subtitle lookup */
function cleanTitle(name) {
  var year = (String(name).match(/[\(\[\s-](19\d{2}|20\d{2})[\)\]]?/) || [])[1] || '';
  var t = String(name)
    .replace(/^\s*(\[[^\]]*\]|\|[^|]*\||[A-Z]{2,3}\s*[:|-])\s*/g, '')
    .replace(/\((19|20)\d{2}\)|\[(19|20)\d{2}\]/g, '')
    .replace(/\b(4k|uhd|fhd|hd|sd|h265|hevc|1080p|720p|dublado|legendado|dub|leg|nacional|\[l\]|\(l\))\b/ig, '')
    .replace(/[\[\(][^\]\)]*[\]\)]/g, '').replace(/\s*[-|:]\s*$/, '').replace(/\s+/g, ' ').trim();
  var bare = t.replace(/^[^A-Za-z0-9\u00C0-\u024F]+/, ''); // lists mark titles with "+ " or "- " in front: the search would not find them
  return { title: bare || t || name, year: year, old: t || name };
}

/* ================= versões do mesmo canal ================= */
/* Uma lista traz o mesmo canal várias vezes (FHD, HD, H.265, 4K...). Aqui elas viram UM canal com uma fila de versões:
 *  - chave do canal: o nome sem qualidade, espaços, traços e enfeites ("Canal 1" = "Canal - 1");
 *  - conteúdo adulto nunca se junta a canal comum, e canais de grupos de países diferentes ficam separados;
 *  - ordem da fila (a primeira abre primeiro): FHD H.265 > FHD > outras H.265 > HD (inclui sem qualidade no nome) > 4K > SD;
 *  - modos (Ajustes > Canais): Melhor (padrão), Só H.265 (mantém as 4K) e Mostrar todas (sem juntar nada). */
function isUhd(name) { return /(^|[^0-9])4k(?![a-z])|uhd|2160p?/i.test(name); }
/* "ᴴᴰ", "ᶠᴴᴰ", "⁴ᴷ" e letras parecidas viram letras comuns; ¹ ² ³ marcam links alternativos e saem antes */
function plain(name) { return String(name).replace(/[¹²³]/g, ' ').normalize('NFKC'); }
var Q_FHD265 = 6, Q_FHD = 5, Q_H265 = 4, Q_HD = 3, Q_UHD = 2, Q_SD = 1;
/* `catName`: sem nenhuma resolução no nome, vale o que o grupo diz (ex.: "CANAIS 4K").
 * 4K é uma faixa própria (depois do HD), mesmo quando também é H.265; "outras H.265" são as que não são FHD nem 4K. */
function quality(name, catName) {
  var n = plain(name).toLowerCase(), h265 = /h\.?\s?265|hevc|x265/.test(n), uhd = isUhd(n),
    fhd = !uhd && /\b(fhd|full ?hd|1080p?)\b/.test(n), hd = /\b(hd|720p?)\b/.test(n), sd = /\b(sd|480p?|576p?)\b/.test(n);
  if (!uhd && !fhd && !hd && !sd && catName && isUhd(norm(catName))) uhd = true;
  var tier = uhd ? Q_UHD : fhd ? (h265 ? Q_FHD265 : Q_FHD) : h265 ? Q_H265 : sd && !hd ? Q_SD : Q_HD;
  var res = uhd ? '4K' : fhd ? 'FHD' : hd ? 'HD' : sd ? 'SD' : '';
  return { tier: tier, score: tier, h265: h265, uhd: uhd, label: (res + (h265 ? ' H.265' : '')).trim() };
}
function qLabel(v) { return v && v.q && v.q.label ? v.q.label : 'HD'; } // sem qualidade no nome conta como HD
var QUAL_RE = /\b(4k|uhd|2160p?|fhd|full ?hd|hd|sd|1080p?|720p?|576p?|480p?|h\.?\s?26[45]|x26[45]|hevc)\b/ig;
/* marcas de servidor do mesmo canal, como "(BR2)", "[PT1]" ou "(Backup)": não fazem parte do nome */
var SRV_RE = /[\[\(]\s*(?:[a-z]{2,3}\s?\d{1,2}|backup|alt\d?|reserva)\s*[\]\)]/ig;
function channelBase(name) {
  var s = plain(name).replace(SRV_RE, ' ').replace(QUAL_RE, ' ').replace(/[\[\(\{][^A-Za-z0-9\u00C0-\u024F\]\)\}]*[\]\)\}]/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s|:\-–—•·┃]+|[\s|:\-–—•·┃]+$/g, '').trim();
  return s || String(name);
}

/* país do grupo ("BRASIL | ABERTOS", "[PT] Esportes", "Canais - USA"): palavras do país em qualquer lugar; siglas só no começo,
 * no fim ou entre separadores. Se aparecer mais de um país, ou nenhum, devolve '' (desconhecido). */
var COUNTRIES = [
  ['br', 'brasil|brazil|brasileiros|brasileiras|pt br|ptbr'], ['pt', 'portugal'], ['us', 'estados unidos|united states|eua|usa'],
  ['uk', 'reino unido|united kingdom|inglaterra|england|britain'], ['es', 'espanha|espana|spain'], ['ar', 'argentina'], ['mx', 'mexico'],
  ['fr', 'franca|france'], ['it', 'italia|italy'], ['de', 'alemanha|germany|deutschland'], ['ca', 'canada'], ['cl', 'chile'], ['co', 'colombia'],
  ['uy', 'uruguai|uruguay'], ['pe', 'peru'], ['py', 'paraguai|paraguay'], ['ve', 'venezuela'], ['ec', 'equador|ecuador'], ['bo', 'bolivia'],
  ['jp', 'japao|japan'], ['tr', 'turquia|turkey'], ['ru', 'russia'], ['nl', 'holanda|netherlands'], ['ao', 'angola'], ['mz', 'mocambique'],
  ['cn', 'china'], ['pl', 'polonia|poland'], ['gr', 'grecia|greece'], ['au', 'australia'], ['za', 'africa do sul|south africa'], ['ma', 'marrocos|morocco'],
  ['ae', 'emirados arabes'], ['kr', 'coreia|korea'], ['il', 'israel'], ['eg', 'egito|egypt']
];
var COUNTRY_CODES = { br: 'br', pt: 'pt', us: 'us', usa: 'us', uk: 'uk', gb: 'uk', es: 'es', ar: 'ar', mx: 'mx', fr: 'fr', it: 'it', de: 'de', ca: 'ca', cl: 'cl', uy: 'uy', pe: 'pe', py: 'py', ve: 've', ec: 'ec',
  jp: 'jp', tr: 'tr', ru: 'ru', nl: 'nl', ao: 'ao', mz: 'mz', cn: 'cn', pl: 'pl', gr: 'gr', au: 'au', za: 'za', kr: 'kr', il: 'il' };
function countryOf(text) {
  var raw = norm(text), found = {}, m, t = ' ' + raw.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  COUNTRIES.forEach(function (c) { c[1].split('|').forEach(function (a) { if (t.indexOf(' ' + a + ' ') >= 0) found[c[0]] = 1; }); });
  if ((m = /^[\s\[\(|]*([a-z]{2,3})\s*[\]\)|:\-•·┃]/.exec(raw)) && COUNTRY_CODES[m[1]]) found[COUNTRY_CODES[m[1]]] = 1;
  if ((m = /[\[\(|:\-•·┃]\s*([a-z]{2,3})\s*[\]\)|]*$/.exec(raw)) && COUNTRY_CODES[m[1]]) found[COUNTRY_CODES[m[1]]] = 1;
  var ks = Object.keys(found);
  return ks.length === 1 ? ks[0] : '';
}
/* a sigla no começo do nome do canal ("BR| Globo", "[PT] SIC") diz o país e não faz parte do nome */
function leadCountry(name) {
  var m = /^[\s\[\(|]*([A-Za-z]{2,3})\s*[\]\)|:\-•·┃]+\s*(.*)$/.exec(String(name));
  if (m && COUNTRY_CODES[m[1].toLowerCase()] && m[2]) return { cc: COUNTRY_CODES[m[1].toLowerCase()], rest: m[2] };
  return { cc: '', rest: String(name) };
}
/* chave do canal: sem qualidade, sem enfeites, sem espaços nem traços */
function chanKey(name) {
  var b = leadCountry(channelBase(name)).rest;
  var k = norm(b).replace(/[\u2000-\u2bff\u3000-\u303f\ufe00-\ufe0f\ud800-\udfff\s_.,;:!?'"`´~^*=<>|\\\/&@#%$()\[\]{}\-–—•·┃]+/g, '');
  return k || norm(name).replace(/\s+/g, '');
}
/* mesmo canal em países diferentes continua separado; versões sem país (ex.: um grupo "4K") só entram quando não há dúvida */
function splitByCountry(vs) {
  var known = {}, any = 0;
  vs.forEach(function (v) { v.cc = countryOf(v.catName) || leadCountry(v.name).cc; if (v.cc && !known[v.cc]) { known[v.cc] = 1; any++; } });
  if (any <= 1) return [vs];
  var by = {}, order = [];
  vs.forEach(function (v) { if (!by[v.cc]) { by[v.cc] = []; order.push(v.cc); } by[v.cc].push(v); });
  return order.map(function (c) { return by[c]; });
}
/* um canal por grupo de versões: a melhor primeiro, as outras são a fila de reserva */
function groupChannels() {
  var raw = S.liveRaw || S.live;
  raw.forEach(function (it, i) { it.q = quality(it.name, it.catName); it.ord = i; it.cats = [it.cat]; it.variants = [it]; register(it); });
  var want = S.cfg.quality, anyH265 = raw.some(function (i) { return i.q.h265; });
  // "Só H.265" sem nenhum H.265 na lista não deixaria canal nenhum: cai para Melhor
  S.liveMode = want === 'all' ? 'all' : want === 'h265' && anyH265 ? 'h265' : 'best';
  S.live = raw.slice(); S.liveCats = (S.liveCatsAll || S.liveCats).slice();
  if (S.liveMode !== 'all') {
    var idx = {}, order = [];
    raw.forEach(function (it) {
      var k = (it.adult ? 'a|' : 'n|') + chanKey(it.name);
      if (!idx[k]) { idx[k] = []; order.push(k); }
      idx[k].push(it);
    });
    S.live = [];
    order.forEach(function (k) {
      splitByCountry(idx[k]).forEach(function (vs) {
        vs = vs.slice().sort(function (a, b) { return b.q.tier - a.q.tier || a.ord - b.ord; });
        if (S.liveMode === 'h265') vs = vs.filter(function (v) { return v.q.h265 || v.q.uhd; }); // Só H.265 mantém as 4K
        if (!vs.length) return;
        var cats = []; vs.forEach(function (v) { if (cats.indexOf(v.cat) < 0) cats.push(v.cat); });
        var m = register(Object.assign({}, vs[0], { name: channelBase(vs[0].name), variants: vs, cats: cats }));
        vs.forEach(function (v) { S.byKey['live:' + v.id] = m; });
        S.live.push(m);
      });
    });
  }
  var used = {}; S.live.forEach(function (it) { it.cats.forEach(function (c) { used[c] = 1; }); });
  S.liveCats = S.liveCats.filter(function (c) { return used[String(c.category_id)]; });
}
/* troca o modo sem baixar a lista de novo: parte dos canais originais, na hora */
function regroupLive() {
  if (!S.liveRaw) return;
  stopTv();
  groupChannels(); sortChannels();
  Object.keys(S.spot).forEach(function (k) { if (k.indexOf('live|') === 0) delete S.spot[k]; });
  if (S.cat.live && S.cat.live.indexOf('__') !== 0 && !S.liveCats.some(function (c) { return String(c.category_id) === S.cat.live; })) delete S.cat.live;
  if (S.loaded) status(S.live.length + ' Canais · ' + S.movies.length + ' Filmes · ' + S.series.length + ' Séries');
}
function inCat(it, cat) { return it.cats ? it.cats.indexOf(cat) >= 0 : it.cat === cat; }
function isUhdGroup(cat) {
  var c = (S.liveCatsAll || S.liveCats).filter(function (x) { return String(x.category_id) === String(cat); })[0];
  return !!c && isUhd(norm(c.category_name));
}

/* ---- versões com falha: vão para o fim da fila por 30 minutos (por lista, guardado no aparelho) ---- */
var BAD_MS = 30 * 60 * 1000;
function badKey() { return 'badv.' + listId(); }
function badMap() {
  var m = rawGet(badKey()) || {}, now = Date.now(), ch = false;
  Object.keys(m).forEach(function (k) { if (!(m[k] > now)) { delete m[k]; ch = true; } });
  if (ch) rawSet(badKey(), m);
  return m;
}
function isBad(v) { return !!badMap()[v.id]; }
function markBad(v) { if (!v) return; var m = badMap(); m[v.id] = Date.now() + BAD_MS; rawSet(badKey(), m); }
/* a fila que o player percorre. Ordem: a versão escolhida (se houver) > 4K primeiro (se abriu de um grupo 4K) > as demais na
 * prioridade padrão, com as que falharam há menos de 30 min no fim */
function buildQueue(item, o) {
  o = o || {};
  var vs = (item.variants || [item]).slice(), bad = badMap();
  if (o.prefer4k) vs = vs.filter(function (v) { return v.q && v.q.uhd; }).concat(vs.filter(function (v) { return !(v.q && v.q.uhd); }));
  vs = vs.filter(function (v) { return !bad[v.id]; }).concat(vs.filter(function (v) { return bad[v.id]; }));
  if (o.first != null) {
    var f = vs.filter(function (v) { return String(v.id) === String(o.first); })[0];
    if (f) vs = [f].concat(vs.filter(function (v) { return v !== f; }));
  }
  return vs;
}


/* ================= filmes e séries: um card por título =================
 * A lista traz o mesmo filme ou série várias vezes (dublado, legendado, 4K, HD, gravação de cinema...). Aqui elas viram
 * UM título com as versões dentro:
 *  - chave do título: o `tmdb_id` da lista, quando ela informa; senão o nome limpo (sem dublado, legendado, 4K, HD, [L],
 *    "(2020)" e enfeites) + o ano. Nome igual com anos diferentes (refilmagens) fica separado, e adulto nunca se junta a comum;
 *  - versão principal: a escolhida à mão > a última assistida > a de melhor imagem (4K, FHD, HD, SD). Gravação de cinema
 *    (CAM/TS) fica por último, e uma CAM só é a "última assistida" enquanto não existir outra versão;
 *  - Favoritos, Assistir Depois, ponto de parada e histórico valem para todas as versões do título (ver aliasKeys);
 *  - séries de mesmo nome e ano cujos episódios mostram ser outro programa são separadas (ver sameShow);
 *  - Ajustes > Filmes e Séries > Agrupar Versões desliga tudo isso (cada versão volta a ser um card). */
var CIN_L = 'hd ?cam|hd ?ts|hd ?tc|telesync|telecine|screener', CIN_S = 'cam|ts|tc|scr';
var R_CIN_L = new RegExp('(^|[^a-z0-9])(' + CIN_L + ')(?![a-z0-9])');
var R_CIN_B = new RegExp('[\\[(]\\s*(' + CIN_L + '|' + CIN_S + ')\\s*[\\])]');
var R_CIN_T = new RegExp('[a-z0-9][^a-z0-9]+(' + CIN_S + ')\\s*$'); // "Título - CAM", "Título CAM": só no fim, para não pegar um título que se chama "Cam"
var VOD_SHORT = new RegExp('(^|[^a-z0-9])(' + CIN_S + ')(?![a-z0-9])', 'g');
var VOD_SHORT_END = new RegExp('(^|[^a-z0-9])(?:' + CIN_S + ')\\s*$');
var VOD_TAGS = new RegExp('(^|[^a-z0-9])(dublado|dublagem|dub|dual(?: ?audio)?|legendado|legenda|leg|nacional|4k|uhd|2160p?|fhd|full ?hd|1080p?|hd|720p?|sd|576p?|480p?|' +
  'h ?26[45]|x ?26[45]|hevc|hdr10\\+?|hdr|web ?rip|web ?dl|blu ?ray|bd ?rip|br ?rip|hd ?rip|dvd ?rip|remux|' + CIN_L + ')(?![a-z0-9])', 'g');
var RES_SCORE = { '4K': 50, 'FHD': 40, 'HD': 30, '': 30, 'SD': 10 };
function cinTok(n) { var m = R_CIN_L.exec(n) || R_CIN_B.exec(n) || R_CIN_T.exec(n); return m ? (m[2] || m[1]) : ''; }
function cinLabel(t) { t = t.replace(/ /g, ''); return /cam/.test(t) ? 'CAM' : /ts|telesync/.test(t) ? 'TS' : /tc|telecine/.test(t) ? 'TC' : 'SCR'; }
function langOf(n, catN) {
  var dub = /(^|[^a-z0-9])(dublado|dublagem|dub)(?![a-z0-9])/.test(n), dual = /(^|[^a-z0-9])dual(?![a-z0-9])/.test(n),
    leg = /(^|[^a-z0-9])(legendado|legenda|leg)(?![a-z0-9])/.test(n) || /[\[(]\s*l\s*[\])]/.test(n);
  if (dual || (dub && leg)) return 'dual';
  if (dub) return 'dub'; if (leg) return 'leg';
  if (/dublad/.test(catN)) return 'dub'; if (/legendad/.test(catN)) return 'leg';
  return '';
}
var LANG_LABEL = { dub: 'Dublado', leg: 'Legendado', dual: 'Dual Áudio' };
/* o nome sem nada que seja só da versão; vazio se não sobrar nada (o chamador então usa o nome inteiro) */
function vodBase(name, year, cin) {
  var s = norm(plain(name));
  s = s.replace(/[\[(]([^\])]*)[\])]/g, function (m, inner) {
    var t = inner.replace(VOD_TAGS, ' ').replace(VOD_SHORT, ' ').replace(/(?:19|20)\d{2}/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
    return t.length <= 2 && !/^\d+$/.test(t) ? ' ' : ' ' + t + ' ';
  });
  s = s.replace(/[._-]+/g, ' ');
  if (cin) s = s.replace(VOD_SHORT_END, ' ');
  s = s.replace(VOD_TAGS, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  if (year && s.length > year.length + 3 && s.slice(-year.length - 1) === ' ' + year) s = s.slice(0, -year.length - 1); // "Título 2020 4K"
  return s.replace(/ /g, '');
}
/* o que cada versão tem de próprio: idioma, resolução, gravação de cinema e a nota "melhor imagem". Calculado uma vez por item */
function prepVod(it, i) {
  it.ord = i;
  if (it.vp) return;
  var n = norm(plain(it.name)), cat = norm(it.catName || ''), q = quality(it.name, it.catName), res = q.label.replace(/\s?H\.265$/, ''), tok = cinTok(n);
  it.vp = 1; it.lang = langOf(n, cat); it.cin = tok ? cinLabel(tok) : ''; it.vres = res;
  it.vy = (String(it.year || '').match(/(?:19|20)\d{2}/) || [])[0] || yearOf(it.name) || '';
  it.vb = vodBase(it.name, it.vy, tok) || norm(it.name).replace(/[^a-z0-9]+/g, '') || 'x' + it.id;
  it.vscore = (RES_SCORE[res] || 30) - (it.cin ? 1000 : 0);
  it.vlab0 = [LANG_LABEL[it.lang] || '', it.cin || res].filter(Boolean).join(' · ') || 'Padrão';
}
/* séries: duas listas de episódios são do mesmo programa quando as temporadas e números batem e, onde os dois lados têm título
 * de verdade, eles também batem. Versões dubladas e legendadas de um programa trazem os mesmos "T1E3"; dois programas de mesmo
 * nome quase não têm episódio em comum, ou têm títulos totalmente diferentes e quantidades que não combinam. */
function epReal(t) {
  var s = norm(String(t || '').replace(/^.*?\b[st]?\d+\s*[ex]\s*\d+\s*[-–:.]?\s*/i, ''));
  return s.length < 3 || /^(episodio|episode|ep|capitulo|cap|e)?\s*\d+$/.test(s) ? '' : s;
}
function sameShow(a, b) {
  if (!a || !b || !a.length || !b.length) return true;
  var ma = {}, common = 0, comp = 0, same = 0;
  a.forEach(function (e) { ma[e.season + 'x' + e.num] = e; });
  b.forEach(function (e) {
    var o = ma[e.season + 'x' + e.num]; if (!o) return; common++;
    var x = epReal(o.title), y = epReal(e.title);
    if (x && y) { comp++; if (x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0) same++; }
  });
  var small = Math.min(a.length, b.length), big = Math.max(a.length, b.length);
  if (common < small * 0.5) return false;
  if (comp >= 4 && same === 0 && small / big < 0.8) return false;
  return true;
}
/* M3U: os episódios já estão na memória, então a separação de programas diferentes é feita na hora de agrupar */
function clusterShows(vs) {
  if (!vs.every(function (v) { return v.episodes && v.episodes.length; })) return [vs];
  var out = [];
  vs.forEach(function (v) { var c = out.filter(function (g) { return sameShow(g[0].episodes, v.episodes); })[0]; if (c) c.push(v); else out.push([v]); });
  return out;
}
function vodSplit() { return rawGet('vsplit.' + listId()) || {}; }
/* a versão principal vira os "dados" do título: id, nome, capa, link... Os cards e os botões só enxergam o título */
var MAIN_FIELDS = ['id', 'name', 'logo', 'url', 'ext', 'plot', 'episodes', 'backdrop', 'cat', 'catName', 'cast', 'director'];
function setMain(m, v) {
  MAIN_FIELDS.forEach(function (k) { m[k] = v[k]; });
  m.main = v;
  if (!m.logo) m.variants.forEach(function (x) { if (!m.logo && x.logo) m.logo = x.logo; });
  if (!m.plot) m.variants.forEach(function (x) { if (!m.plot && x.plot) m.plot = x.plot; });
  m.year = v.vy || m.gy || v.year; m.vlab = v.vlab; m.disp = cleanTitle(v.name).title;
  m._rk = null; m._rm = 0; // a nota é procurada pelo nome e ano: a chave é refeita
  S.byKey[m.kind + ':' + m.id] = m;
}
/* escolha: à mão > última assistida > melhor imagem. A ordem de `variants` passa a ser: principal, depois as outras por imagem */
function pickMain(m) {
  var base = m.vsBase || m.variants, kind = m.kind, rec = S.ver[m.nk], main = null;
  function byKey(k) { return base.filter(function (v) { return kind + ':' + v.id === k; })[0]; }
  var best = base.filter(function (v) { return !v.cin; })[0] || base[0];
  if (rec && rec.k) {
    var r = byKey(rec.k);
    if (r && (rec.m || !r.cin || best.cin)) main = r; // gravação de cinema só vale como "última assistida" se não houver coisa melhor
  }
  if (!main) { for (var i = 0; i < S.hist.length && !main; i++) { var h = byKey(S.hist[i].key); if (h && (!h.cin || best.cin)) main = h; } }
  if (!main) main = best;
  m.variants = [main].concat(base.filter(function (v) { return v !== main; }));
  setMain(m, main);
}
function buildTitle(kind, vs, nk) {
  vs = vs.slice().sort(function (a, b) { return b.vscore - a.vscore || a.ord - b.ord; });
  // versões com o mesmo rótulo: distingue pelo grupo da lista quando cada uma vem de um grupo diferente; senão, numera
  var grp = {};
  vs.forEach(function (v) { v.nk = nk; (grp[v.vlab0] = grp[v.vlab0] || []).push(v); });
  Object.keys(grp).forEach(function (b) {
    var l = grp[b], cn = l.map(function (v) { return v.catName || ''; });
    var distinct = l.length > 1 && cn.every(function (c, i) { return c && cn.indexOf(c) === i; });
    l.forEach(function (v, i) { v.vlab = i === 0 && !distinct ? b : distinct ? b + ' · ' + v.catName : b + ' ' + (i + 1); });
  });
  if (vs.length === 1) return vs[0];
  var m = { kind: kind, nk: nk, variants: vs, vsBase: vs.slice(), grouped: true, adult: vs[0].adult, br: false, rating: 0, added: 0, cats: [], genre: '', tmdb: '', gy: '' };
  vs.forEach(function (v) {
    if (m.cats.indexOf(v.cat) < 0) m.cats.push(v.cat);
    if (v.br) m.br = true;
    if ((+v.rating || 0) > m.rating) m.rating = +v.rating;
    if ((v.added || 0) > m.added) m.added = v.added;
    if (!m.genre && v.genre) m.genre = v.genre;
    if (!m.tmdb && v.tmdb) m.tmdb = v.tmdb;
    if (!m.gy && v.vy) m.gy = v.vy;
  });
  m._n = vs.map(function (v) { return v._n || (v._n = norm(v.name)); }).join(' | ');
  pickMain(m);
  vs.forEach(function (v) { S.byKey[kind + ':' + v.id] = m; });
  return m;
}
function groupKind(kind, raw, on) {
  raw.forEach(function (it, i) { prepVod(it, i); it.variants = [it]; it.cats = [it.cat]; it.vlab = it.vlab0; it.nk = null; delete it.main; register(it); });
  if (!on) return raw.slice();
  var split = vodSplit(), groups = [], byT = {}, byN = {}, tN = {};
  function tag(it) { var s = split[kind + ':' + it.id]; return s ? '#' + s : ''; }
  function nkOf(it) { return (it.adult ? 'a|' : 'n|') + it.vb + '|' + it.vy + tag(it); }
  // 1) o que a lista identifica pelo tmdb_id
  raw.forEach(function (it) {
    if (!it.tmdb || tag(it)) return;
    var k = (it.adult ? 'a|' : 'n|') + it.tmdb, g = byT[k];
    if (!g) { g = byT[k] = { vs: [], nk: nkOf(it) }; groups.push(g); (tN[g.nk] = tN[g.nk] || []).push(g); }
    g.vs.push(it);
  });
  // 2) o resto, por nome + ano; entra num grupo de tmdb_id só quando esse nome e ano pertencem a um único deles
  raw.forEach(function (it) {
    if (it.tmdb && !tag(it)) return;
    var k = nkOf(it), c = tN[k], g = c && c.length === 1 ? c[0] : byN[k];
    if (!g) { g = byN[k] = { vs: [], nk: k }; groups.push(g); }
    g.vs.push(it);
  });
  // 3) sem ano no nome nem na lista: entra no único título de mesmo nome que tem ano
  var years = {};
  groups.forEach(function (g) {
    var y = ''; g.vs.forEach(function (v) { if (!y && v.vy) y = v.vy; }); g.y = y;
    if (y && g.nk.indexOf('#') < 0) { var b = (g.vs[0].adult ? 'a|' : 'n|') + g.vs[0].vb; (years[b] = years[b] || []).push(g); }
  });
  groups = groups.filter(function (g) {
    if (g.y || g.nk.indexOf('#') >= 0) return true;
    var c = years[(g.vs[0].adult ? 'a|' : 'n|') + g.vs[0].vb];
    if (c && c.length === 1) { c[0].vs = c[0].vs.concat(g.vs); return false; }
    return true;
  });
  var out = [];
  groups.forEach(function (g) {
    var parts = kind === 'series' && g.vs.length > 1 && S.cfg.type === 'm3u' ? clusterShows(g.vs) : [g.vs];
    parts.forEach(function (vs, i) { out.push(buildTitle(kind, vs, i ? g.nk + '#c' + i : g.nk)); });
  });
  return out;
}
function groupVod() {
  var on = S.cfg.groupVod !== 'off';
  S.epAlias = {};
  S.movies = groupKind('movie', S.moviesRaw || S.movies, on);
  S.series = groupKind('series', S.seriesRaw || S.series, on);
  // quais filmes da lista são quais títulos do TMDB (franquia, universo e parecidos): por tmdb_id ou por nome + ano
  var idx = { t: {}, n: {} };
  S.movies.forEach(function (m) {
    if (m.adult) return;
    m.variants.forEach(function (v) { if (v.tmdb) idx.t[v.tmdb] = m; if (!idx.n[v.vb + '|' + v.vy]) idx.n[v.vb + '|' + v.vy] = m; });
  });
  S.vidx = idx;
}
/* troca o modo sem baixar a lista de novo: parte dos itens originais, na hora */
function regroupVod() {
  if (!S.moviesRaw) return;
  groupVod();
  Object.keys(S.spot).forEach(function (k) { if (k.indexOf('movies|') === 0 || k.indexOf('series|') === 0) delete S.spot[k]; });
  S.q = '';
  if (S.loaded) status(S.live.length + ' Canais · ' + S.movies.length + ' Filmes · ' + S.series.length + ' Séries');
}
/* o perfil mudou (ou o histórico): a escolha e a última assistida de cada título são outras */
function refreshMains() { S.movies.concat(S.series).forEach(function (m) { if (m.grouped) pickMain(m); }); }
/* assistir fixa a versão como "última assistida", a menos que o título tenha uma versão escolhida à mão */
function noteWatched(item, vkey) {
  if (!item.grouped || !vkey) return;
  var rec = S.ver[item.nk];
  if (rec && rec.m) return;
  if (rec && rec.k === vkey) return;
  S.ver[item.nk] = { k: vkey, m: 0 }; save('ver', S.ver);
}
/* a versão `v` do título passa a ser a escolhida à mão (v = null volta ao automático: última assistida / melhor imagem) */
function chooseVersion(m, v) {
  var rec = S.ver[m.nk];
  if (v) S.ver[m.nk] = { k: m.kind + ':' + v.id, m: 1 };
  else if (rec) S.ver[m.nk] = { k: rec.k, m: 0 };
  save('ver', S.ver); pickMain(m);
}
/* ---- o título inteiro: todas as chaves ('movie:ID') das versões ---- */
function aliasKeys(key) {
  var it = S.byKey[key];
  return it && it.variants && it.variants.length > 1 ? it.variants.map(function (v) { return it.kind + ':' + v.id; }) : [key];
}
/* ponto de parada: o mais recente entre as versões do título; episódio: entre as versões do mesmo T·E */
function posAlias(key) {
  if (key.indexOf('ep:') === 0) { var al = S.epAlias[key.slice(3)]; return al ? al.map(function (i) { return 'ep:' + i; }) : [key]; }
  return aliasKeys(key);
}
function posAny(key) {
  var best = null;
  posAlias(key).forEach(function (k) { var p = S.pos[k]; if (p && (!best || (p.at || 0) > (best.at || 0))) best = p; });
  return best;
}
function posDelete(key) { posAlias(key).forEach(function (k) { delete S.pos[k]; }); save('pos', S.pos); }
function posSetAll(key, v) { posAlias(key).forEach(function (k) { S.pos[k] = Object.assign({}, v); }); save('pos', S.pos); }
function shown(it) { return (it.disp || it.name || '').replace(/^[\s+\-–—•·*#>]+(?=\S)/, ''); } // marcas da lista ("+ ", "- ") no começo não fazem parte do título

/* a full M3U link from an Xtream panel already carries server, user and password */
function parseLink(txt) {
  var t = String(txt || '').trim(), m = t.match(/^(https?:\/\/[^\/\s]+)\/(?:get|player_api)\.php\?(.*)$/i);
  if (m) {
    var p = new URLSearchParams(m[2]), u = p.get('username'), w = p.get('password');
    if (u && w != null) return { type: 'xtream', server: m[1], user: u, pass: w };
  }
  return /^https?:\/\//i.test(t) ? { type: 'm3u', m3u: t } : null;
}

/* ================= Endereços de servidor secundários (fallback) =================
 * Cada lista tem um servidor principal e até ALT_MAX reservas ("alt": texto separado por vírgula), tentados NESTA ORDEM
 * quando o anterior falha. O app só fala com esses endereços (os cadastrados e os descobertos, que ficam no mesmo campo).
 *  - Xtream: cada reserva é a base de um servidor (http://host:porta); usuário e senha são os mesmos.
 *  - M3U: uma reserva é só o endereço (http://host:porta), que troca o host do link principal e mantém caminho e senha,
 *    ou um link completo diferente.
 * Favoritos e Histórico não dependem do host: a lista é identificada pelo endereço PRINCIPAL (listId) e, no M3U, os
 * ids dos títulos são calculados como se a lista tivesse vindo do principal (ver idUrl). */
var ALT_MAX = 5;
function originOf(u) { var m = /^(https?:\/\/[^\/?#\s]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; }
/* um endereço digitado -> forma normal, '' se vazio, null se inválido (sem http/https, com usuário@, caracteres estranhos) */
function altOne(t) {
  t = String(t || '').trim(); if (!t) return '';
  if (!/^https?:\/\//i.test(t)) t = 'http://' + t;
  var m = /^(https?:\/\/)([^\/?#\s]+)(\S*)$/i.exec(t);
  if (!m || !/^[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(m[2])) return null; // '@' (usuário:senha na URL) e IPv6 ficam de fora
  var rest = m[3];
  if (rest.indexOf('?') < 0) rest = rest.replace(/\/+$/, '');
  return m[1].toLowerCase() + m[2].toLowerCase() + rest;
}
/* texto do campo -> { list: até ALT_MAX endereços únicos na ordem digitada, bad: os inválidos, cut: passou do limite } */
function parseAlt(txt) {
  var out = [], bad = [];
  String(txt || '').split(/[,;\s]+/).forEach(function (p) {
    if (!p) return;
    var a = altOne(p);
    if (a === null) bad.push(p); else if (a && out.indexOf(a) < 0) out.push(a);
  });
  return { list: out.slice(0, ALT_MAX), bad: bad, cut: out.length > ALT_MAX };
}
function xBaseOf(s) { return String(s || '').trim().replace(/\/(player_api|get)\.php.*$/i, '').replace(/\/+$/, ''); }
/* a ordem de tentativa de uma lista Xtream: principal e depois as reservas (bases de servidor, sem repetir) */
function xtreamHosts(c) {
  var out = [xBaseOf(c.server)], seen = {}; seen[out[0].toLowerCase()] = 1;
  parseAlt(c.alt).list.forEach(function (a) { var b = xBaseOf(a); if (!seen[b.toLowerCase()]) { seen[b.toLowerCase()] = 1; out.push(b); } });
  return out;
}
function swapOrigin(link, origin) { return String(link).replace(/^https?:\/\/[^\/?#]+/i, origin); }
/* a ordem de tentativa de uma lista M3U: o link principal e depois as reservas (host trocado, ou link completo) */
function m3uLinks(c) {
  var out = [c.m3u], seen = {}; seen[String(c.m3u).toLowerCase()] = 1;
  parseAlt(c.alt).list.forEach(function (a) {
    var link = /^https?:\/\/[^\/?#]+\/?$/i.test(a) ? swapOrigin(c.m3u, a.replace(/\/+$/, '')) : a;
    if (!seen[link.toLowerCase()]) { seen[link.toLowerCase()] = 1; out.push(link); }
  });
  return out;
}
/* se todos falharam, mostra o erro do principal e diz quantos servidores foram tentados */
function failoverError(erros, n) { var e = erros[0]; return n > 1 ? new Error(e.message + ' (' + n + ' Servidores Tentados)') : e; }

/* ================= data loading ================= */
/* S.host = base do servidor Xtream que atendeu esta carga (o principal, ou uma reserva se ele falhou) */
function xbase() { return S.host || xBaseOf(S.cfg.server); }
function xurl(action, extra) {
  var c = S.cfg;
  return xbase() + '/player_api.php?username=' + encodeURIComponent(c.user) + '&password=' + encodeURIComponent(c.pass) +
    (action ? '&action=' + action : '') + (extra || '');
}
// the TV's font lacks the math and arrow symbol blocks some lists use as decoration: they would show as crossed boxes
function catMap(list) { var m = {}; (list || []).forEach(function (c) { c.category_name = String(c.category_name).replace(/[\u2900-\u297F\u2A00-\u2AFF]/g, '·'); m[c.category_id] = c.category_name; }); return m; }
function register(item) { S.byKey[item.kind + ':' + item.id] = item; return item; }
// o painel Xtream manda o id do TMDB como número ou texto ("0", vazio ou nulo quando não sabe)
function tmdbOf(v) { var n = parseInt(v, 10); return n > 0 ? String(n) : ''; }

/* Tenta os servidores na ordem. Qualquer falha numa carga (rede, tempo esgotado, login recusado, 403 ao buscar canais,
 * filmes ou séries...) passa para o próximo e recomeça do login nele; os dados da lista (favoritos, histórico) não mudam,
 * porque a lista continua sendo a mesma. */
function loadXtream() {
  var hosts = xtreamHosts(S.cfg), erros = [];
  function tenta(i) {
    S.host = hosts[i]; S.byKey = {};
    return loadXtreamOn(hosts.length > 1 && i < hosts.length - 1).then(function () {
      if (i) toast('Servidor Principal Indisponível. Usando um Reserva.', 5000);
      else setTimeout(function () { discoverXtreamAlt(S.xInfo); sugerirUpstreams(); }, 3000); // login do principal ok: confere o que ele informa e só sugere os IPs do cabeçalho
    }, function (e) {
      erros.push(e);
      if (i + 1 < hosts.length) return tenta(i + 1);
      // mesmo com a carga falha, o cabeçalho do principal ainda pode mostrar um IP para sugerir
      sugerirUpstreams();
      throw failoverError(erros, hosts.length);
    });
  }
  return tenta(0);
}
/* `rapido`: ainda há reserva depois deste servidor, então o login não espera 2 min nem repete: 30 s e segue */
function loadXtreamOn(rapido) {
  status(S.host === xBaseOf(S.cfg.server) ? 'Conectando' : 'Conectando ao Servidor Reserva');
  return getJSON(xurl(''), undefined, rapido ? 0 : undefined, rapido ? 30000 : undefined).then(function (info) {
    if (!info || !info.user_info || String(info.user_info.auth) === '0') throw new Error('Usuário ou Senha Inválidos');
    S.exp = info.user_info.exp_date || ''; S.xInfo = info;
    status('Carregando Categorias');
    return getJSON(xurl('get_live_categories'));
  }).then(function (c) {
    S.liveCats = c || [];
    return getJSON(xurl('get_vod_categories'));
  }).then(function (c) {
    S.movieCats = c || [];
    return getJSON(xurl('get_series_categories'));
  }).then(function (c) {
    S.seriesCats = c || [];
    status('Carregando Canais');
    return getJSON(xurl('get_live_streams'));
  }).then(function (live) {
    var cm = catMap(S.liveCats), fmt = S.cfg.liveFormat;
    S.live = (live || []).map(function (s) { return register({ kind: 'live', id: s.stream_id, name: s.name, logo: s.stream_icon, cat: String(s.category_id), catName: cm[s.category_id] || '',
      epg: s.epg_channel_id, url: xbase() + '/live/' + S.cfg.user + '/' + S.cfg.pass + '/' + s.stream_id + '.' + fmt }); });
    status('Carregando Filmes');
    return getJSON(xurl('get_vod_streams'));
  }).then(function (vod) {
    var cm = catMap(S.movieCats);
    S.movies = (vod || []).map(function (s) { return register({ kind: 'movie', id: s.stream_id, name: s.name, logo: s.stream_icon, cat: String(s.category_id), catName: cm[s.category_id] || '',
      rating: parseFloat(s.rating) || 0, year: s.year || yearOf(s.name), ext: s.container_extension || 'mp4', added: +s.added || 0,
      tmdb: tmdbOf(s.tmdb), genre: s.genre || '', cast: s.cast || '', director: s.director || '', plot: s.plot || '',
      url: xbase() + '/movie/' + S.cfg.user + '/' + S.cfg.pass + '/' + s.stream_id + '.' + (s.container_extension || 'mp4') }); });
    status('Carregando Séries');
    return getJSON(xurl('get_series'));
  }).then(function (ser) {
    var cm = catMap(S.seriesCats);
    S.series = (ser || []).map(function (s) { return register({ kind: 'series', id: s.series_id, name: s.name, logo: s.cover, cat: String(s.category_id), catName: cm[s.category_id] || '',
      rating: parseFloat(s.rating) || 0, year: (s.releaseDate || s.release_date || '').slice(0, 4) || yearOf(s.name), plot: s.plot, added: +s.last_modified || 0,
      tmdb: tmdbOf(s.tmdb), genre: s.genre || '', cast: s.cast || '', director: s.director || '' }); });
  });
}

var ATTR_RE = {}; ['tvg-name', 'tvg-logo', 'group-title', 'tvg-id'].forEach(function (n) { ATTR_RE[n] = new RegExp(n + '="([^"]*)"', 'i'); });
function parseM3U(text) {
  var lines = text.split(/\r?\n/), cur = null, out = [];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (l.indexOf('#EXTINF') === 0) {
      var attr = function (n) { var m = l.match(ATTR_RE[n]); return m ? m[1] : ''; };
      // the name starts at the first comma after the last quoted attribute; it may contain commas itself
      var name = l.substring(l.indexOf(',', l.lastIndexOf('"') + 1) + 1).trim();
      cur = { name: name || attr('tvg-name'), logo: attr('tvg-logo'), group: (attr('group-title') || 'Sem Categoria').replace(/[\u2900-\u297F\u2A00-\u2AFF]/g, '·'), epg: attr('tvg-id') };
    } else if (l && l[0] !== '#' && cur) { cur.url = l; out.push(cur); cur = null; }
  }
  return out;
}
/* Baixa a lista M3U do primeiro link que responder (principal, depois as reservas, na ordem). Resposta recusada (403...),
 * tempo esgotado ou conteúdo que não é M3U passam para o próximo. */
function fetchM3U(links) {
  var erros = [], opts = S.fresh ? { cache: 'reload' } : {};
  function tenta(i) {
    status(i ? 'Tentando o Servidor Reserva ' + i : 'Baixando Lista');
    return timeoutFetch(links[i], opts, i < links.length - 1 ? 45000 : 90000).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text().then(function (txt) {
        if (txt.indexOf('#EXTM3U') < 0 && txt.indexOf('#EXTINF') < 0) throw new Error('O Link Não Parece Ser uma Lista M3U');
        return { txt: txt, link: links[i], resp: r };
      });
    }).catch(function (e) {
      erros.push(e);
      if (i + 1 < links.length) return tenta(i + 1);
      throw failoverError(erros, links.length);
    });
  }
  return tenta(0);
}
function loadM3U() {
  var links = m3uLinks(S.cfg);
  return fetchM3U(links).then(function (got) {
    var txt = got.txt;
    if (got.link !== links[0]) toast('Servidor Principal Indisponível. Usando um Reserva.', 5000);
    // a lista veio de uma reserva: os ids dos títulos são calculados como se viesse do principal (favoritos e histórico não se perdem)
    var from = originOf(got.link), to = originOf(links[0]);
    function idUrl(u) { return from !== to && String(u).slice(0, from.length).toLowerCase() === from ? to + String(u).slice(from.length) : u; }
    status('Organizando');
    var items = parseM3U(txt), cats = { live: {}, movie: {}, series: {} }, n = 0;
    setTimeout(function () { discoverAlt(got, items); }, 3000); // depois que a lista já abriu; nunca atrasa a carga
    S.live = []; S.movies = []; S.series = [];
    var seriesIdx = {};
    items.forEach(function (it) {
      var g = norm(it.group), u = it.url.toLowerCase();
      var kind = /\/movie\//.test(u) || /filme|movie|vod|cinema/.test(g) ? 'movie' : (/\/series\//.test(u) || /serie|temporada|season|novela/.test(g) ? 'series' : 'live');
      if (kind === 'live' && /\.(mp4|mkv|avi)(\?|$)/.test(u)) kind = 'movie';
      var cid = kind + '|' + it.group; cats[kind][cid] = it.group;
      if (kind === 'series') {
        // group episodes "Name S01E02" into one series entry
        var m = it.name.match(/^(.*?)[\s._-]*[ST](\d{1,2})\s*E(\d{1,3})/i), sname = m ? m[1].trim() : it.name;
        var sk = cid + '|' + norm(sname), s = seriesIdx[sk];
        if (!s) { s = seriesIdx[sk] = register({ kind: 'series', id: 'm' + norm(cid + sname), name: sname, logo: it.logo, cat: cid, catName: it.group, year: yearOf(sname), added: n, episodes: [] }); S.series.push(s); }
        s.episodes.push({ id: 'e' + norm(idUrl(it.url)), title: it.name, season: m ? +m[2] : 1, num: m ? +m[3] : s.episodes.length + 1, url: it.url });
      } else {
        var item = register({ kind: kind, id: 'm' + norm(idUrl(it.url)), name: it.name, logo: it.logo, cat: cid, catName: it.group, epg: it.epg, url: it.url, year: yearOf(it.name), added: n });
        (kind === 'live' ? S.live : S.movies).push(item);
      }
      n++;
    });
    function toCats(o) { return Object.keys(o).map(function (k) { return { category_id: k, category_name: o[k] }; }); }
    S.liveCats = toCats(cats.live); S.movieCats = toCats(cats.movie); S.seriesCats = toCats(cats.series);
  });
}

/* ---- descoberta de endereços secundários (M3U) ----
 * Só olha para o que a PRÓPRIA resposta autenticada da lista já entregou, nada é procurado fora dela:
 *   1. o redirecionamento que o servidor fez ao pedir a lista (outro endereço indicado por ele mesmo);
 *   2. os servidores que a lista usa nos seus links de transmissão, desde que apareçam em pelo menos ALT_MIN_USO links
 *      (um endereço solto no meio da lista não vale).
 * Cada candidato (no máximo ALT_CAND_MAX, e só se ainda não for conhecido) é testado pedindo a lista nele com o mesmo
 * link: só entra se responder 200 e começar como uma lista M3U. 403 e qualquer outra recusa descartam o endereço.
 * Os que passam são anexados ao campo "Endereços de servidor secundários" da lista. Roda no máximo a cada 24 h por lista. */
var ALT_DISCOVER_MS = 24 * 3600 * 1000, ALT_CAND_MAX = 3, ALT_MIN_USO = 5;
function withTimeout(p, ms) {
  return new Promise(function (res, rej) { var t = setTimeout(function () { rej(new Error('Tempo esgotado')); }, ms); p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); }); });
}
/* pede só o começo da lista (nunca baixa a lista inteira de um candidato) e confere se é M3U */
function probeM3U(link) {
  var ctl = typeof AbortController === 'function' ? new AbortController() : null;
  function stop() { try { if (ctl) ctl.abort(); } catch (e) {} }
  return withTimeout(fetch(link, ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' }).then(function (r) {
    if (!r.ok || !r.body || !r.body.getReader) { stop(); return false; }
    return r.body.getReader().read().then(function (x) {
      stop();
      var head = x && x.value ? new TextDecoder().decode(x.value.subarray(0, 4096)) : '';
      return head.indexOf('#EXTM3U') >= 0 || head.indexOf('#EXTINF') >= 0;
    });
  }), 12000).catch(function () { stop(); return false; });
}
function discoverAlt(got, items) {
  var l = S.lists.filter(function (x) { return x.id === S.listOn; })[0], primary = S.cfg.m3u;
  if (!l || l.type !== 'm3u' || !primary || l.m3u !== primary) return;
  if (l.altAt && Date.now() - l.altAt < ALT_DISCOVER_MS) return;
  var known = {}, cand = [];
  m3uLinks(S.cfg).forEach(function (k) { known[originOf(k)] = 1; });
  if (got.resp && got.resp.redirected && got.resp.url) {
    var ro = originOf(got.resp.url);
    if (ro && !known[ro] && hostPublico(ro)) { cand.push({ origin: ro, link: got.resp.url }); known[ro] = 1; }
  }
  var cnt = {}; items.forEach(function (it) { var o = originOf(it.url); if (o) cnt[o] = (cnt[o] || 0) + 1; });
  Object.keys(cnt).filter(function (o) { return !known[o] && cnt[o] >= ALT_MIN_USO && hostPublico(o); })
    .sort(function (a, b) { return cnt[b] - cnt[a]; })
    .forEach(function (o) { cand.push({ origin: o, link: swapOrigin(primary, o) }); });
  cand = cand.slice(0, ALT_CAND_MAX);
  l.altAt = Date.now(); save('lists', S.lists);
  if (!cand.length) return;
  testAndAttach(l, cand, function (c) { return probeM3U(c.link); }, function () { return l.m3u === primary; }, function (c) { return c.link === swapOrigin(primary, c.origin) ? c.origin : c.link; /* só o endereço, se o resto do link é igual ao principal */ });
}
/* Testa cada candidato (`probe` devolve true/false), na ordem, e anexa os aprovados ao campo de reservas da lista.
 * `stillSame` confere que a lista não foi editada enquanto os testes rodavam; `asText` dá o texto que entra no campo. */
function testAndAttach(l, cand, probe, stillSame, asText) {
  var ok = [];
  cand.reduce(function (p, c) { return p.then(function () { return probe(c).then(function (v) { if (v) ok.push(c); }); }); }, Promise.resolve()).then(function () {
    if (!ok.length || !stillSame()) return;
    var cur = parseAlt(l.alt).list, added = 0;
    ok.forEach(function (c) { var e = asText(c); if (cur.indexOf(e) < 0 && cur.length < ALT_MAX) { cur.push(e); added++; } });
    if (!added) return;
    l.alt = cur.join(', '); save('lists', S.lists);
    if (S.listOn === l.id) { S.cfg.alt = l.alt; save('cfg', S.cfg); }
    toast(added + (added > 1 ? ' Endereços Secundários Adicionados' : ' Endereço Secundário Adicionado'), 5000);
  });
}
/* Nunca testa endereços da própria TV ou da rede local (localhost, 10.x, 192.168.x, 172.16-31.x, 169.254.x): um servidor
 * não pode usar a descoberta para fazer o app mexer em equipamentos de dentro da casa. */
function hostPublico(origin) {
  var h = String(origin).replace(/^https?:\/\//i, '').replace(/:\d+$/, '').toLowerCase();
  if (!h || h === 'localhost' || /\.(local|lan|internal)$/.test(h)) return false;
  var m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m) { var a = +m[1], b = +m[2]; return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)); }
  return true;
}

/* ---- descoberta de endereços secundários (Xtream) ----
 * A resposta do login do Xtream traz `server_info` (url, port, https_port, server_protocol): os endereços que o próprio
 * servidor, já autenticado, diz que atendem a conta. Cada um que ainda não é conhecido é testado fazendo o login nele
 * com o mesmo usuário e senha: só entra se responder 200 com `user_info` e login aceito (403 e demais recusas descartam).
 * Só roda quando o login do servidor PRINCIPAL deu certo, no máximo a cada 24 h por lista. */
function xtreamCandidates(info, known) {
  var si = info && info.server_info; if (!si || typeof si !== 'object') return [];
  var host = String(si.url || '').trim().replace(/^https?:\/\//i, '').replace(/[\/:].*$/, ''), out = [];
  if (!host) return out;
  var proto = /^https$/i.test(si.server_protocol) ? 'https' : 'http', port = String(si.port || '').trim(), sp = String(si.https_port || '').trim();
  if (/^\d{1,5}$/.test(port)) out.push(proto + '://' + host + ':' + port);
  if (/^\d{1,5}$/.test(sp)) out.push('https://' + host + ':' + sp);
  var seen = {};
  return out.map(altOne).filter(function (a) {
    if (!a || known[xBaseOf(a).toLowerCase()] || seen[a] || !hostPublico(a)) return false;
    seen[a] = 1; return true;
  }).slice(0, ALT_CAND_MAX);
}
/* Só o login não basta: já houve servidor que aceitava o login e recusava (403) todo o resto. O candidato também precisa
 * entregar as categorias de canais, filmes e séries (respostas pequenas, só confere que vieram 200 e em lista). */
function probeXtream(base, user, pass) {
  var ctl = typeof AbortController === 'function' ? new AbortController() : null;
  var url = base + '/player_api.php?username=' + encodeURIComponent(user) + '&password=' + encodeURIComponent(pass);
  function pede(action) {
    return fetch(url + (action ? '&action=' + action : ''), ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  var teste = pede('').then(function (j) {
    if (!(j && j.user_info && String(j.user_info.auth) !== '0')) throw new Error('login recusado');
    return ['get_live_categories', 'get_vod_categories', 'get_series_categories'].reduce(function (p, a) {
      return p.then(function () { return pede(a).then(function (c) { if (!Array.isArray(c)) throw new Error('resposta inesperada'); }); });
    }, Promise.resolve());
  }).then(function () { return true; });
  return withTimeout(teste, 25000).catch(function () { try { if (ctl) ctl.abort(); } catch (e) {} return false; });
}
function discoverXtreamAlt(info) {
  var l = S.lists.filter(function (x) { return x.id === S.listOn; })[0], c = S.cfg;
  if (!l || l.type !== 'xtream' || l.server !== c.server || l.user !== c.user) return;
  if (l.altAt && Date.now() - l.altAt < ALT_DISCOVER_MS) return;
  var known = {}; xtreamHosts(c).forEach(function (h) { known[h.toLowerCase()] = 1; });
  var cand = xtreamCandidates(info, known).map(function (a) { return { addr: a }; });
  l.altAt = Date.now(); save('lists', S.lists);
  if (!cand.length) return;
  testAndAttach(l, cand, function (x) { return probeXtream(xBaseOf(x.addr), c.user, c.pass); },
    function () { return l.server === c.server && l.user === c.user; }, function (x) { return x.addr; });
}

/* ---- sugestão de IPs vistos em X-Upstream-Addr ----
 * Algumas listas passam por uma rede de distribuição, e a resposta traz o IP da máquina que atendeu.
 * Isso não é um endereço que o fornecedor publicou como reserva: o app só mostra o IP para o usuário decidir.
 * A consulta ao principal e ao IP sugerido vai sem usuário e sem senha. O login só é enviado se a pessoa
 * escolher "Usar como Reserva". Os IPs ficam em altSug e nunca entram sozinhos no campo de reservas. */
var UP_SONDAS = 5;
function enderecosDoUpstream(txt) {
  var out = [];
  String(txt || '').split(',').forEach(function (p) {
    var m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\s*$/.exec(p);
    if (!m) return;
    var porta = m[2] || '80', addr = altOne((porta === '443' ? 'https' : 'http') + '://' + m[1] + ':' + porta);
    if (addr && hostPublico(addr) && out.indexOf(addr) < 0) out.push(addr);
  });
  return out;
}
function cabecalhoUpstream(base) {
  return timeoutFetch(xBaseOf(base) + '/player_api.php', { cache: 'no-store' }, 12000).then(function (r) {
    return enderecosDoUpstream(r && r.headers && r.headers.get ? r.headers.get('X-Upstream-Addr') : '');
  }).catch(function () { return []; });
}
function respondeSemLogin(base) {
  return timeoutFetch(xBaseOf(base) + '/player_api.php', { cache: 'no-store' }, 8000).then(function (r) {
    return !!(r && r.status);
  }).catch(function () { return false; });
}
/* sugestões ainda não usadas como principal nem como reserva */
function sugestoesPendentes(l) {
  if (!l || l.type !== 'xtream') return [];
  var known = {};
  xtreamHosts({ server: l.server, alt: l.alt || '' }).forEach(function (h) { known[h.toLowerCase()] = 1; });
  return (l.altSug || []).filter(function (a) { return a && !known[xBaseOf(a).toLowerCase()]; });
}
function sugerirUpstreams() {
  var l = S.lists.filter(function (x) { return x.id === S.listOn; })[0], c = S.cfg;
  if (!l || l.type !== 'xtream' || l.server !== c.server || l.user !== c.user) return Promise.resolve([]);
  var base = xBaseOf(c.server), achados = [], cadeia = Promise.resolve(), n;
  for (n = 0; n < UP_SONDAS; n++) {
    cadeia = cadeia.then(function () {
      return cabecalhoUpstream(base).then(function (lista) {
        lista.forEach(function (a) { if (achados.indexOf(a) < 0) achados.push(a); });
      });
    });
  }
  return cadeia.then(function () {
    var known = {}; xtreamHosts(c).forEach(function (h) { known[h.toLowerCase()] = 1; });
    var cand = achados.filter(function (a) { return !known[xBaseOf(a).toLowerCase()]; }).slice(0, ALT_MAX);
    return cand.reduce(function (p, a) {
      return p.then(function (ok) { return respondeSemLogin(a).then(function (v) { if (v) ok.push(a); return ok; }); });
    }, Promise.resolve([]));
  }).then(function (ok) {
    if (l.server !== c.server || l.user !== c.user) return [];
    var antes = sugestoesPendentes(l).join('|'), juntos = sugestoesPendentes(l);
    ok.forEach(function (a) { if (juntos.indexOf(a) < 0) juntos.push(a); });
    l.altSug = juntos.slice(0, ALT_MAX); l.altSugAt = Date.now(); save('lists', S.lists);
    if (S.draft && S.draft.id === l.id) S.draft.altSug = l.altSug;
    if (S.view === 'settings' && S.setSec === 'lists') {
      if (!S.draft) renderSettings();
      else if (S.draft.id === l.id) {
        var ids = ['l_name', 'l_server', 'l_user', 'l_pass', 'l_m3u', 'l_alt'], vals = {}, foco = document.activeElement && document.activeElement.id;
        ids.forEach(function (id) { var e = $('#' + id); if (e) vals[id] = e.value; });
        renderSettings();
        ids.forEach(function (id) { var e = $('#' + id); if (e && vals[id] != null) e.value = vals[id]; });
        if (foco && $('#' + foco)) focusEl($('#' + foco));
      }
    } else if (S.view === 'home' && S.loadError) { go('home'); focusContent(); }
    if (l.altSug.length && l.altSug.join('|') !== antes) toast('Há Endereços Sugeridos em Ajustes, Listas', 5000);
    return l.altSug;
  });
}
/* a pessoa escolheu um IP sugerido: agora sim testa o login e, se a conta passar, grava como reserva */
function usarSugestao(addr) {
  var d = S.draft, l = d && d.id ? S.lists.filter(function (x) { return x.id === d.id; })[0] : S.lists.filter(function (x) { return x.id === S.listOn; })[0];
  addr = altOne(addr);
  if (!l || !addr) return;
  var atuais = parseAlt(($('#l_alt') && $('#l_alt').value) || l.alt || '').list;
  if (atuais.length >= ALT_MAX) { toast('No Máximo ' + ALT_MAX + ' Endereços Secundários'); return; }
  if (atuais.indexOf(addr) >= 0 || xBaseOf(addr).toLowerCase() === xBaseOf(l.server).toLowerCase()) { toast('Esse Endereço Já Está na Lista'); return; }
  setBusy('Testando o Endereço Escolhido');
  probeXtream(xBaseOf(addr), l.user, l.pass).then(function (ok) {
    setBusy('');
    if (!ok) { toast('Esse Endereço Não Aceitou a Conta', 5000); if (S.loadError) { go('home'); focusContent(); } return; }
    atuais.push(addr);
    l.alt = cleanAlt(atuais, l).join(', ');
    l.altSug = (l.altSug || []).filter(function (a) { return xBaseOf(a).toLowerCase() !== xBaseOf(addr).toLowerCase(); });
    save('lists', S.lists);
    if (S.listOn === l.id) { S.cfg.alt = l.alt; save('cfg', S.cfg); }
    if (d) { d.alt = l.alt; d.altSug = l.altSug; renderSettings(); var b = $('#l_alt'); if (b) focusEl(b); }
    toast('Endereço Adicionado às Reservas');
    if (S.loadError && S.listOn === l.id) reload();
  });
}

/* adult groups are found by their name and never mix with the rest of the app */
var ADULT_RE = /(^|[^a-z])(adult(o|os|a|as)?|xxx|porn\w*|erotic\w*|hentai)([^a-z]|$)|\+18|18\+/;
function catIsAdult(name) { var n = norm(name); return ADULT_RE.test(n) && !/adult swim/.test(n); }
function markAdult() {
  var seen = {};
  function mark(it) { var c = it.catName || ''; if (seen[c] == null) seen[c] = catIsAdult(c); it.adult = seen[c]; }
  S.live.forEach(mark); S.movies.forEach(mark); S.series.forEach(mark);
  var nat = {};
  function markBr(it) { var c = it.catName || ''; if (nat[c] == null) nat[c] = catBr(c); it.br = nat[c] || /\bnacional\b/i.test(it.name); }
  S.movies.forEach(markBr); S.series.forEach(markBr);
  // whatever was watched before the rule existed leaves the history too
  var kept = S.hist.filter(function (h) { var i = S.byKey[h.key]; return !i || !i.adult; });
  if (kept.length !== S.hist.length) { S.hist = kept; save('hist', S.hist); }
  var gone = 0; S.movies.concat(S.series).forEach(function (i) { var k = i.kind + ':' + i.id; if (i.adult && S.pos[k]) { delete S.pos[k]; gone++; } });
  if (gone) save('pos', S.pos);
}
function noAdult(it) { return !it.adult; }
/* Brazilian titles: the group name answers at once; TMDB's origin_country is remembered per title as lookups come in */
function catBr(name) { return /\bnaciona(l|is)\b|brasileir|\bbrasil\b/.test(norm(name)); }
function isBr(it) { return it.br || aliasKeys(it.kind + ':' + it.id).some(function (k) { return S.brs[k]; }); }
function noBr(it) { return !isBr(it); }
function groupAdult(view, cat) {
  var cats = view === 'movies' ? S.movieCats : view === 'series' ? S.seriesCats : S.liveCats;
  return cats.some(function (c) { return String(c.category_id) === cat && catIsAdult(c.category_name); });
}

/* the ids in favorites, history and marks only mean something inside one list:
 * each list keeps its own, so changing provider never opens the wrong title and coming back restores them.
 * Com perfis são dois conjuntos: o do PERFIL (favoritos, assistir depois, histórico e progresso: 'data.<lista>', um por
 * perfil) e o COMPARTILHADO (abertura marcada, versões escolhidas e títulos brasileiros: 'shared.<lista>', de todos). */
var PROFILE_LIST_DATA = ['favs', 'later', 'pos', 'hist', 'ver'], SHARED_LIST_DATA = ['intro', 'brs', 'trk'];
var EMPTY = { favs: [], later: [], pos: {}, hist: [], ver: {}, intro: {}, brs: {}, trk: {} };
function emptyOf(k) { return JSON.parse(JSON.stringify(EMPTY[k])); }
function listId() { var c = S.cfg; return c.type === 'xtream' ? 'x:' + norm(c.server) + ':' + c.user : 'm:' + norm(c.m3u); }
function switchListData() {
  var id = listId(), was = load('listId', null), legado = rawGet('listId'); // 'legado' = lista do Principal antes de qualquer troca
  // ids used to be just the user: the list in use keeps its data under the new id
  if (was && was === 'x:' + S.cfg.user) { was = id; save('listId', id); }
  if (was && was !== id) {
    var old = {}; PROFILE_LIST_DATA.forEach(function (k) { old[k] = S[k]; });
    save('data.' + was, old);
    var next = load('data.' + id, load('data.x:' + S.cfg.user, {}));
    PROFILE_LIST_DATA.forEach(function (k) { S[k] = next[k] || emptyOf(k); save(k, S[k]); });
    S.cat = {}; S.spot = {};
  }
  save('listId', id);
  switchSharedData(id, legado);
}
/* Os dados compartilhados seguem a lista carregada, seja qual for o perfil. Antes dos perfis eles viviam dentro de
 * 'data.<lista>' do perfil Principal: se 'shared.<lista>' ainda não existe, é de lá que saem. */
function switchSharedData(id, legado) {
  var was = rawGet('sharedListId') || legado; // sem 'sharedListId' (versão sem perfis), vale a última lista do Principal
  if (was && was === 'x:' + S.cfg.user) was = id;
  if (was && was !== id) {
    var old = {}; SHARED_LIST_DATA.forEach(function (k) { old[k] = S[k]; });
    rawSet('shared.' + was, old);
    var next = rawGet('shared.' + id) || rawGet('data.' + id) || rawGet('data.x:' + S.cfg.user) || {};
    SHARED_LIST_DATA.forEach(function (k) { S[k] = next[k] || emptyOf(k); rawSet(k, S[k]); });
  }
  rawSet('sharedListId', id);
}

function loadAll() {
  S.byKey = {};
  var c = S.cfg;
  if (c.type === 'xtream' && !(c.server && c.user)) return Promise.reject(new Error('Configure Sua Lista em Ajustes'));
  if (c.type === 'm3u' && !c.m3u) return Promise.reject(new Error('Configure Sua Lista em Ajustes'));
  return (c.type === 'xtream' ? loadXtream() : loadM3U()).then(function () {
    switchListData();
    S.loaded = true; S.loadError = '';
    keepList();
    // o adulto é marcado ANTES de juntar as versões: adulto e canal comum nunca viram o mesmo canal
    S.liveRaw = S.live.slice(); S.liveCatsAll = S.liveCats.slice();
    S.moviesRaw = S.movies.slice(); S.seriesRaw = S.series.slice();
    markAdult();
    groupChannels();
    groupVod();
    sortChannels();
    status(S.live.length + ' Canais · ' + S.movies.length + ' Filmes · ' + S.series.length + ' Séries');
  });
}

/* ================= ratings (TMDB + IMDb via OMDb) ================= */
/* Cache em memória das respostas do TMDB e do OMDb: a mesma URL nunca é pedida duas vezes na sessão, e pedidos
 * ainda em andamento são compartilhados. Falhas não ficam no cache, para poder tentar de novo mais tarde. */
var cacheApi = new Map(), CACHE_API_MAX = 600;
function getJSONCache(url, opts) {
  if (cacheApi.has(url)) return cacheApi.get(url);
  var p = getJSON(url, opts).catch(function (e) { cacheApi.delete(url); throw e; });
  cacheApi.set(url, p);
  if (cacheApi.size > CACHE_API_MAX) cacheApi.delete(cacheApi.keys().next().value); // descarta a mais antiga
  return p;
}
/* Chave recusada pela API (HTTP 401): guarda qual foi, para não repetir centenas de pedidos fadados a falhar.
 * Só volta a tentar quando o usuário salva outra chave nos Ajustes. */
var chaveRecusada = { tmdb: '', omdb: '' };
function notaRecusa(api, chave, e) {
  if (!/HTTP 401/.test(e.message) || chaveRecusada[api] === chave) return;
  chaveRecusada[api] = chave;
  console.warn('Sintonia: a chave do ' + (api === 'tmdb' ? 'TMDB' : 'OMDb') + ' foi recusada (HTTP 401); confira em Ajustes > Chaves de API');
  toast('Chave do ' + (api === 'tmdb' ? 'TMDB' : 'OMDb') + ' Recusada. Confira em Ajustes.', 5000);
}
function tmdbFetch(path, params) {
  var k = S.cfg.tmdbKey.trim(), bearer = k.length > 50;
  if (chaveRecusada.tmdb === k) return Promise.reject(new Error('Chave do TMDB recusada'));
  var url = 'https://api.themoviedb.org/3' + path + '?language=pt-BR' + (bearer ? '' : '&api_key=' + encodeURIComponent(k)) + (params || '');
  return getJSONCache(url, bearer ? { headers: { Authorization: 'Bearer ' + k } } : {}).catch(function (e) { notaRecusa('tmdb', k, e); throw e; });
}
/* Nota do IMDb pelo OMDb. A resposta de "limite do dia" (HTTP 200) não pode ficar no cache. */
function omdbFetch(imdbId) {
  var k = S.cfg.omdbKey.trim(), url = 'https://www.omdbapi.com/?i=' + encodeURIComponent(imdbId) + '&apikey=' + encodeURIComponent(k);
  if (chaveRecusada.omdb === k) return Promise.reject(new Error('Chave do OMDb recusada'));
  return getJSONCache(url).then(function (o) {
    if (o && o.Response === 'False') cacheApi.delete(url);
    return o;
  }, function (e) { notaRecusa('omdb', k, e); throw e; });
}
var ratingPending = {}, MIN_VOTES = 50, omdbOff = 0;
// a saved note that needs no new lookup (same test getRatings makes before asking again)
function rateDone(it) { var had = cachedRating(it); return !!had && (had.om || !S.cfg.omdbKey || !had.tmdbId); }
function noteBr(item, r) { var k = item.kind + ':' + item.id; if (r && r.br && !S.brs[k]) { S.brs[k] = 1; saveSoon('brs'); } return r; }
// force: the viewer asked for something that needs the ids, even with the player open
function getRatings(item, force) {
  if (item.kind === 'live' || item.adult) return Promise.resolve(null);
  // the saved notes come from IndexedDB a moment after the app opens: asking the internet before that would repeat them all
  if (!notesLoaded) return notesReady.then(function () { return getRatings(item, force); });
  var ct = cleanTitle(item.name), year = item.year || ct.year, ck = rateKey(item), had = S.ratings[ck];
  // notes saved before the IMDb key existed get looked up again
  if (had && (had.om || !S.cfg.omdbKey || !had.tmdbId)) return Promise.resolve(noteBr(item, had));
  if (playerOpen() && !force) return Promise.resolve(had || null);
  if (ratingPending[ck]) return ratingPending[ck];
  if (!S.cfg.tmdbKey) return Promise.resolve(item.rating ? { list: item.rating } : null);
  var type = item.kind === 'movie' ? 'movie' : 'tv', out = { list: item.rating || 0, genres: [] };
  // a lista que informa o tmdb_id evita a busca por nome (e o título errado que ela às vezes traz); se o id não existir, busca como sempre
  var byId = item.tmdb ? tmdbFetch('/' + type + '/' + item.tmdb).then(function (x) { x.genre_ids = (x.genres || []).map(function (g) { return g.id; }); return { results: [x] }; }, function () { return null; }) : Promise.resolve(null);
  var p = byId.then(function (direct) { return direct || tmdbFetch('/search/' + type, '&query=' + encodeURIComponent(ct.title) + (year ? (type === 'movie' ? '&year=' : '&first_air_date_year=') + year : '')); })
    .then(function (r) {
      var hit = r.results && r.results[0];
      if (!hit && year) return tmdbFetch('/search/' + type, '&query=' + encodeURIComponent(ct.title)).then(function (r2) { return r2.results && r2.results[0]; });
      return hit;
    }).then(function (hit) {
      if (!hit) return out;
      // a handful of votes easily gives a 10: below that the score says nothing
      if (hit.vote_count >= MIN_VOTES) out.tmdb = Math.round(hit.vote_average * 10) / 10;
      out.overview = hit.overview; out.tmdbId = hit.id; out.genres = hit.genre_ids || [];
      out.backdrop = hit.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + hit.backdrop_path : '';
      out.poster = hit.poster_path ? 'https://image.tmdb.org/t/p/w500' + hit.poster_path : '';
      out.year = (hit.release_date || hit.first_air_date || '').slice(0, 4);
      return tmdbFetch('/' + type + '/' + hit.id, '&append_to_response=external_ids').then(function (x) {
        var ids = x.external_ids || {}, from = x.origin_country || [], made = (x.production_countries || []).map(function (c) { return c.iso_3166_1; });
        out.br = (from.length ? from : made).indexOf('BR') >= 0;
        out.imdbId = ids.imdb_id;
        if (!ids.imdb_id || !S.cfg.omdbKey) return out;
        if (Date.now() < omdbOff) return out;
        return omdbFetch(ids.imdb_id).then(function (o) {
          // the free key answers 1000 a day: over that it says "Request limit reached!" and the title must be asked again later
          if (o && o.Response === 'False' && /limit|key/i.test(o.Error || '')) { omdbOff = Date.now() + 3 * 3600000; return out; }
          out.om = 1;
          if (o && o.imdbRating && o.imdbRating !== 'N/A') out.imdb = parseFloat(o.imdbRating);
          return out;
        }, function () { return out; });
      }, function () { return out; });
    }).then(function (o) {
      delete ratingPending[ck];
      S.ratings[ck] = o; var keys = Object.keys(S.ratings);
      if (keys.length > 20000) keys.slice(0, 2000).forEach(function (k) { delete S.ratings[k]; });
      notesChanged(); return noteBr(item, o);
    }, function () { delete ratingPending[ck]; return out; });
  ratingPending[ck] = p; return p;
}
/* the list's own score usually copies TMDB: it only counts until the lookup answers, and a 10 never does */
function listRate(r, item) { return r && r.tmdbId || +item.rating >= 9.5 ? 0 : +item.rating || 0; }
function rateValue(r, item) {
  var src = S.cfg.omdbKey ? S.cfg.rateSrc : S.cfg.rateSrc === 'imdb' ? 'auto' : S.cfg.rateSrc;
  return (r && (src === 'imdb' ? r.imdb : src === 'tmdb' ? r.tmdb : r.imdb || r.tmdb)) || listRate(r, item);
}
function bestRate(r, item) { var v = rateValue(r, item); return v ? '★ ' + v.toFixed(1) : ''; }
function showRate(card, it, r) { var b = $('.rate', card), t = bestRate(r, it); if (b && t) { b.textContent = t; b.style.display = ''; } else if (b) b.style.display = 'none'; }

/* ================= favorites / watch later ================= */
/* um canal com várias versões é favorito por qualquer uma delas: se a melhor versão mudar (lista nova, outro modo), a estrela fica */
/* o mesmo vale para filme e série com várias versões: Favorito e Assistir Depois são do título (ver aliasKeys) */
function favKeys(key) { return aliasKeys(key); }
function isFav(key) { return favKeys(key).some(function (k) { return S.favs.indexOf(k) >= 0; }); }
function isLater(key) { return favKeys(key).some(function (k) { return S.later.indexOf(k) >= 0; }); }
function refreshMarks(key) { var m = marks(key); favKeys(key).concat([key]).forEach(function (k) { $$('[data-key="' + k + '"] .marks').forEach(function (e) { e.innerHTML = m; }); }); }
function marks(key) { return (isFav(key) ? '<i class="mfav">★</i>' : '') + (isLater(key) ? '<i class="mlater">●</i>' : ''); }
function toggleFav(key) {
  if (!key || !S.byKey[key]) return;
  if (S.byKey[key].adult) { toast('Conteúdo Adulto Não Entra nas Listas'); return; }
  if (isFav(key)) { var ks = favKeys(key); S.favs = S.favs.filter(function (k) { return ks.indexOf(k) < 0; }); toast('Removido dos Favoritos'); } else { S.favs.unshift(key); toast('★ Adicionado aos Favoritos'); }
  save('favs', S.favs); refreshMarks(key);
}
function toggleLater(key) {
  var it = S.byKey[key]; if (!it || it.kind === 'live') return;
  if (it.adult) { toast('Conteúdo Adulto Não Entra nas Listas'); return; }
  if (isLater(key)) { var ks = favKeys(key); S.later = S.later.filter(function (k) { return ks.indexOf(k) < 0; }); toast('Removido de Assistir Depois'); } else { S.later.unshift(key); toast('Adicionado em Assistir Depois'); }
  save('later', S.later); refreshMarks(key);
}

/* ================= history (Início) ================= */
/* o histórico é do título: assistir qualquer versão atualiza a mesma linha (a chave guardada é a da versão que tocou) */
/* o nome do título como os cards o mostram (o do histórico é o nome cru da versão que tocou) */
function histName(h) { var it = S.byKey[h.key]; return it ? shown(it) : h.name; }
function histFor(key) { var ks = aliasKeys(key); for (var i = 0; i < S.hist.length; i++) if (ks.indexOf(S.hist[i].key) >= 0) return S.hist[i]; return null; }
function updateHist(item, ep, t, d) {
  var key = item.kind + ':' + item.id, ks = aliasKeys(key);
  S.hist = S.hist.filter(function (h) { return ks.indexOf(h.key) < 0; });
  S.hist.unshift({ key: key, ep: ep ? { id: ep.id, season: ep.season, num: ep.num, title: ep.title, url: ep.url } : null, t: t, d: d, at: Date.now(), name: shown(item), logo: item.logo });
  S.hist = S.hist.slice(0, 40); save('hist', S.hist);
}
function dropHist(key) { var ks = aliasKeys(key); S.hist = S.hist.filter(function (h) { return ks.indexOf(h.key) < 0; }); save('hist', S.hist); }
/* uma linha por título, mesmo que o histórico antigo tenha guardado duas versões */
function histUniq() { var seen = [], out = []; S.hist.forEach(function (h) { var i = S.byKey[h.key]; if (i && seen.indexOf(i) < 0) { seen.push(i); out.push(h); } }); return out; }
function savePos(key, v) {
  S.pos[key] = v; var keys = Object.keys(S.pos);
  if (keys.length > 2000) keys.sort(function (a, b) { return S.pos[a].at - S.pos[b].at; }).slice(0, 300).forEach(function (k) { delete S.pos[k]; });
  save('pos', S.pos);
}
function histLabel(h) { return h.ep ? 'T' + h.ep.season + ' · E' + h.ep.num : 'Filme'; }
function histLeft(h) { return h.d ? fmtLeft(h.d - h.t) : (h.ep ? 'Próximo Episódio' : ''); }
function histPct(h) { return h.d ? Math.min(100, h.t / h.d * 100) : 0; }
function resume(h) {
  var item = S.byKey[h.key]; if (!item) return;
  if (!h.ep) { play(item); return; }
  setBusy('Abrindo ' + histName(h));
  fetchEps(item).then(function (merged) {
    setBusy('');
    var eps = playList(item), i = -1; merged.forEach(function (e, k) { if (i < 0 && isCurEp(h, e)) i = k; });
    // se o episódio do histórico não está mais na lista, o link guardado pode ser de outro servidor: troca pelo que está em uso
    var old = h.ep, ep = i >= 0 ? eps[i] : (old.url && S.cfg.type !== 'm3u' ? Object.assign({}, old, { url: swapOrigin(old.url, xbase()) }) : old);
    play(item, { ep: ep, list: eps, index: Math.max(0, i) });
  }, function (e) { setBusy(''); toast('Erro: ' + e.message, 4000); });
}

/* ================= rendering ================= */
var TITLES = { home: '', games: 'Jogos do Dia', live: 'Ao Vivo', movies: 'Filmes', series: 'Séries', favorites: 'Favoritos', search: 'Buscar', settings: 'Ajustes' };
var CHUNK = window.ATL_CHUNK || 49;

function chHTML(it, idx) {
  var key = it.kind + ':' + it.id, q = it.variants && it.variants[0].q ? it.variants[0].q.label : '';
  return '<button class="f ch' + (P.tv && P.item === it ? ' playing' : '') + '" data-key="' + key + '" data-idx="' + idx + '">' + logoBox(it) +
    '<div><div class="name">' + esc(it.name) + '<span class="marks">' + marks(key) + '</span></div>' +
    '<div class="sub">' + (q ? '<span class="qual">' + esc(q) + '</span>' : '') + esc(it.catName) + '</div></div></button>';
}
/* each version of a channel brings its own logo: when one link is dead, the next one is tried */
function bankLogo(name) {
  // "Premiere 2" and "Globo SP" have no logo of their own: fall back to "Premiere" and "Globo"
  var words = norm(name).split(/[^a-z0-9]+/).filter(Boolean), bank = window.ATL_LOGOS || {};
  for (var n = words.length; n > 0; n--) { var k = words.slice(0, n).join(''); if (k.length > 2 && bank[k]) return bank[k]; }
  return '';
}
function logoBox(it) {
  var all = [], bank = it.kind === 'live' ? bankLogo(it.name) : ''; (it.variants || [it]).forEach(function (v) { if (v.logo && all.indexOf(v.logo) < 0) all.push(v.logo); });
  all = all.slice(0, 4); if (bank && all.indexOf(bank) < 0) all.push(bank);
  var img = all.length ? imgTag(all[0]).replace('<img ', '<img data-alts="' + esc(all.slice(1).join('|')) + '" ') : '';
  return '<span class="logo' + (all.length ? '' : ' noimg') + '" data-ini="' + esc(String(it.name).replace(/[^A-Za-z0-9À-ɏ]/g, '').slice(0, 2).toUpperCase()) + '">' + img + '</span>';
}
/* how far a title was watched: the movie's own position, or the series' current episode */
function progressBar(key) {
  var p = posAny(key), h = histFor(key), pct = p && p.d ? p.t / p.d * 100 : h && h.d ? h.t / h.d * 100 : 0;
  return pct ? '<span class="epbar"><span style="width:' + pct + '%"></span></span>' : '';
}
/* a cover made here, under the real one: it shows whenever no picture exists or loads */
var GEN_COLORS = ['#26344a', '#3a2a3f', '#233b35', '#40302a', '#2f2f4d', '#3d2a2e'];
function genCover(name) {
  var t = cleanTitle(name).title.replace(/^[\s+\-–•]+/, ''), h = 0;
  for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 997;
  return '<span class="gencover" style="background:' + GEN_COLORS[h % GEN_COLORS.length] + '"><b>' + esc(t) + '</b></span>';
}
function posterHTML(it, idx) {
  var key = it.kind + ':' + it.id, r = cachedRating(it), rate = bestRate(r, it), n = it.variants && it.variants.length > 1 ? it.variants.length : 0;
  return '<button class="f poster" data-key="' + key + '" data-idx="' + idx + '"><span class="cover">' + genCover(shown(it)) + imgTag(it.logo, key, 185) +
    '<span class="rate"' + (rate ? '' : ' style="display:none"') + '>' + rate + '</span><span class="marks">' + marks(key) + '</span>' +
    (n ? '<span class="vcount">' + n + ' Versões</span>' : '') + progressBar(key) + '</span>' +
    '<span class="ptitle">' + esc(shown(it)) + '</span><span class="pyear">' + esc(it.year || '') + '</span></button>';
}
function cachedRating(it) {
  if (!it._rk) it._rk = rateKey(it);
  var r = S.ratings[it._rk];
  if (!r && notesLoaded && !it._rm) { it._rm = 1; rateKey(it); r = S.ratings[it._rk]; } // key worked out before the saved notes came in
  return r;
}
/* the key a title's note is saved under; a note saved before "+ " and "- " were dropped from the name is moved over */
function rateKey(it) {
  var ct = cleanTitle(it.name), y = it.year || ct.year, k = it.kind + '|' + norm(ct.title) + '|' + y, was = it.kind + '|' + norm(ct.old) + '|' + y;
  if (!S.ratings[k] && was !== k && S.ratings[was]) { S.ratings[k] = S.ratings[was]; delete S.ratings[was]; notesChanged(); }
  return k;
}
function notesChanged() { clearTimeout(saveT.ratings); saveT.ratings = setTimeout(saveNotes, 2000); }

/* incremental grid: renders CHUNK items, appends more as focus nears the end */
function mountGrid(container, items, cls, tpl) {
  container.innerHTML = '';
  if (!items.length) { container.innerHTML = '<div class="empty">Nada por Aqui.</div>'; return; }
  var grid = document.createElement('div'); grid.className = cls; container.appendChild(grid);
  grid._items = items; grid._tpl = tpl; grid._shown = 0;
  growGrid(grid);
  container.onscroll = function () { if (container.scrollTop + container.clientHeight > container.scrollHeight - 500 && grid._shown < grid._items.length) growGrid(grid); };
}
function growGrid(grid, upTo) {
  var from = grid._shown, to = Math.min(grid._items.length, Math.max(from + CHUNK, upTo || 0)), html = '';
  for (var i = from; i < to; i++) html += grid._tpl(grid._items[i], i);
  grid.insertAdjacentHTML('beforeend', html); grid._shown = to;
  observeImgs(grid);
}

/* the "Continuar" card shows the title's wide picture: the saved notes may still be loading, or the title was never looked up */
function fillHero() {
  var hero = $('.hero'), btn = hero && $('[data-hist]', hero), it = btn && S.byKey[btn.getAttribute('data-hist')];
  if (!it || $('img', hero) || !notesLoaded) return; // called again once the saved notes are in
  function put(r) {
    var u = (r && r.backdrop) || it.backdrop || (r && r.poster) || it.logo;
    if (!u || !document.body.contains(hero) || $('img', hero)) return;
    hero.insertAdjacentHTML('afterbegin', '<img class="lz" alt="" data-src="' + esc(thumb(u, 1280)) + '">'); observeImgs(hero);
  }
  var c = cachedRating(it);
  if (c && c.backdrop) put(c); else if (S.cfg.tmdbKey) getRatings(it).then(put, function () { put(c); }); else put(c);
}
function renderHome() {
  var list = histUniq(), h = list[0], rest = list.slice(1, 4);
  var r = h && cachedRating(S.byKey[h.key]);
  var html = '<section class="hero-row">';
  if (h) html += '<div class="hero">' + (r && r.backdrop ? '<img class="lz" alt="" data-src="' + esc(thumb(r.backdrop, 1280)) + '">' : '') + '<div class="hero-shade"></div><div class="hero-body">' +
    '<p class="kicker">CONTINUAR</p><h2>' + esc(histName(h)) + '</h2><p class="hero-sub">' + esc([h.ep ? 'Temporada ' + h.ep.season + ' · Episódio ' + h.ep.num : '', histLeft(h)].filter(Boolean).join(' · ')) + '</p>' +
    '<div class="hero-act"><button class="f bigbtn" data-hist="' + esc(h.key) + '">▶ Continuar</button><div class="prog"><div style="width:' + histPct(h) + '%"></div></div></div></div></div>';
  else html += '<div class="hero"><div class="hero-body"><p class="kicker">BEM-VINDO</p><h2>Nada em Andamento</h2><p class="hero-sub">Escolha um Filme ou Série para Começar.</p><div class="hero-act"><button class="f bigbtn" data-go="movies">Ver Filmes</button></div></div></div>';
  html += '<div class="side"><button class="f card ball" data-go="games"><span class="kicker green">JOGOS DO DIA</span><strong>Placares e Canais</strong><span class="muted">Ao Vivo, Próximos e Lembretes</span></button>' +
    '<button class="f card later" data-go="favorites"><strong>Assistir Depois</strong><span class="muted">' + laterCount() + ' Títulos</span></button></div></section>';
  if (rest.length) {
    html += '<h2 class="section-title">Assistido Recentemente</h2><section class="recent">';
    rest.forEach(function (x) {
      html += '<button class="f rcard" data-hist="' + esc(x.key) + '"><span class="rcover">' + genCover(x.name) + imgTag(x.logo, x.key, 185) + '</span><span class="rbody"><span><b class="rtag">' + histLabel(x) + '</b><b class="rname">' + esc(x.name) + '</b></span>' +
        '<span><span class="muted">' + esc(histLeft(x)) + '</span><span class="prog"><span style="width:' + histPct(x) + '%"></span></span></span></span></button>';
    });
    html += '</section>';
  }
  var exp = S.exp ? new Date(+S.exp * 1000) : null;
  html += '<footer class="homefoot">' + (exp ? '<span>Vence em: ' + exp.toLocaleDateString('pt-BR') + '</span>' : '') + '<span>Botão Vermelho: Favoritar · Botão Verde: Assistir Depois</span></footer>';
  paint($('#content'), '<div class="scroll home">' + html + '</div>');
  fillHero();
}

/* channels in A-Z order, sorted once per load so every group, CH+/CH- and the preview keep it;
 * numeric: "ESPN 2" before "ESPN 10" */
function sortChannels() {
  var col = window.Intl && Intl.Collator ? new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }) : null;
  S.live.forEach(function (i) { i._n = i._n || norm(i.name); });
  S.live.sort(function (a, b) { return col ? col.compare(a._n, b._n) : (a._n < b._n ? -1 : a._n > b._n ? 1 : 0); });
}
function liveItems(view, cat) {
  var list = S.live;
  if (cat === '__all') return list.filter(noAdult);
  if (cat === '__fav') return list.filter(function (i) { return !i.adult && isFav(i.kind + ':' + i.id); });
  return list.filter(function (it) { return inCat(it, cat); });
}
/* large lists have many groups: the left column shows groups first, channels only after one is chosen */
function groupRows(view) {
  var n = {}, rows = [{ cat: '__all', name: 'Todos os Canais', n: liveItems(view, '__all').length }, { cat: '__fav', name: 'Favoritos', n: liveItems(view, '__fav').length }];
  S.live.forEach(function (i) { (i.cats || [i.cat]).forEach(function (c) { n[c] = (n[c] || 0) + 1; }); });
  S.liveCats.forEach(function (c) { var id = String(c.category_id); if (n[id]) rows.push({ cat: id, name: c.category_name, n: n[id], adult: catIsAdult(c.category_name) }); });
  return rows;
}
/* what most groups of a list repeat is noise on screen ("Filmes | Terror⚡PLUS" inside Filmes). It is worked out
 * from the list itself, so any provider works, and only the text shown changes: the groups stay as they came. */
var GROUP_SEP = /^(.{1,24}?)\s*[|:•·–-]+\s+/;
function groupNoise(view) {
  var cats = view === 'movies' ? S.movieCats : S.seriesCats, n = cats.length, heads = {}, tails = {}, out = { head: '', tail: '' };
  if (S._noiseOf === cats) return S._noise;
  cats.forEach(function (c) {
    // Latin ranges instead of \p{}: the regex must also parse on 2019 TVs, where \p{} stops the whole app
    var name = String(c.category_name), h = name.match(GROUP_SEP), t = name.match(/([A-Za-z0-9À-ɏ+]+)[^A-Za-z0-9À-ɏ+]*$/);
    if (h) heads[h[1]] = (heads[h[1]] || 0) + 1;
    if (t) tails[t[1]] = (tails[t[1]] || 0) + 1;
  });
  function top(o) { var best = ''; Object.keys(o).forEach(function (k) { if (o[k] >= 3 && o[k] >= n / 2 && (!best || o[k] > o[best])) best = k; }); return best; }
  out.head = top(heads); out.tail = top(tails);
  S._noiseOf = cats; S._noise = out;
  return out;
}
function shortGroup(name) {
  if (S.view !== 'movies' && S.view !== 'series') return name;
  var noise = groupNoise(S.view), s = String(name), h = s.match(GROUP_SEP);
  if (h && h[1] === noise.head) s = s.slice(h[0].length);
  if (noise.tail) { var i = s.toLowerCase().lastIndexOf(noise.tail.toLowerCase()); if (i > 0 && !/[A-Za-z0-9À-ɏ]/.test(s.slice(i + noise.tail.length))) s = s.slice(0, i).replace(/[^A-Za-z0-9À-ɏ)\]]+$/, ''); }
  return s.trim() || name;
}
function grpHTML(g, idx) { return '<button class="f grp' + (S.cat[S.view] === g.cat ? ' active' : '') + '" data-grp="' + esc(g.cat) + '" data-idx="' + idx + '"><span>' + esc(shortGroup(g.name)) + '</span>' + (g.adult && S.cfg.adultLock ? LOCK : '') + '<b>' + g.n + '</b></button>'; }
var LOCK = '<svg class="lock" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-label="Bloqueado"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
/* an adult group asks for the password every time it is opened: nothing stays unlocked */
function openGroup(view, cat, from) {
  if (!groupAdult(view, cat) || !S.cfg.adultLock) { showGroup(view, cat); return; }
  lastFocus = from;
  askPin('Conteúdo Adulto', function () { showGroup(view, cat); });
}
function pathLabel(view, cat, n) {
  if (cat === '__groups') return 'Grupos';
  var c = groupRows(view).filter(function (x) { return x.cat === cat; })[0];
  return (c ? c.name : '') + ' · ' + n + ' Canais · Voltar: Grupos';
}
function showGroup(view, cat) { showCat(view, cat); if (restoreSpot(view, cat)) return; var f = $('#gridWrap .ch, #gridWrap .poster'); if (f) focusEl(f); }
function backToGroups(view) {
  var cat = S.cat[view];
  if (P.item && P.item.adult) { stopTv(); setText('#pvName', 'Escolha um Canal'); epgEmpty(''); }
  showCat(view, '__groups');
  if (restoreSpot(view, '__groups')) return;
  var b = $$('.grp').filter(function (x) { return x.getAttribute('data-grp') === cat; })[0] || $('.grp');
  if (b) focusEl(b); else focusContent();
}
function byHistory(kind) {
  var want = kind === 'movies' ? 'movie' : 'series', out = [];
  histUniq().forEach(function (h) { var i = S.byKey[h.key]; if (i && i.kind === want) out.push(i); });
  return out;
}
// "Assistir Depois" conta títulos, não versões
function laterCount() { var seen = []; S.later.forEach(function (k) { var i = S.byKey[k]; if (i && seen.indexOf(i) < 0) seen.push(i); }); return seen.length; }
function itemsFor(kind, cat) {
  var list = kind === 'movies' ? S.movies : S.series, out;
  if (cat.indexOf('__') === 0) list = list.filter(noAdult);
  if (cat === '__continue') return byHistory(kind);
  // what the viewer saved stays visible: the filter only trims the catalog
  if (S.hideBr && cat !== '__fav' && cat !== '__later') list = list.filter(noBr);
  if (cat === '__recent') return list.slice().sort(function (a, b) { return (b.added || 0) - (a.added || 0); }).slice(0, 300);
  if (cat === '__fav') out = list.filter(function (i) { return isFav(i.kind + ':' + i.id); });
  else if (cat === '__later') out = list.filter(function (i) { return isLater(i.kind + ':' + i.id); });
  else if (cat === '__all') out = list.slice();
  else out = list.filter(function (it) { return inCat(it, cat); });
  if (S.sort === 'stars') {
    var sc = function (i) { return rateValue(cachedRating(i), i); };
    out = out.map(function (i) { return [sc(i), i]; }).sort(function (a, b) { return b[0] - a[0]; }).map(function (p) { return p[1]; });
  } else out.sort(function (a, b) { return (+b.year || 0) - (+a.year || 0) || (b.added || 0) - (a.added || 0); });
  return out;
}

/* channel screen: filters and list on the left; preview and programme guide on the right */
function renderChannels(view) {
  if (groupAdult(view, S.cat[view])) S.cat[view] = '__groups';
  var sel = S.cat[view] || '__groups', html = '<div class="tv"><div class="tvleft"><div class="tvhead"><h1>' + TITLES[view] + '</h1>' + '<button class="f tvrefresh" id="refreshBtn">Recarregar Lista</button></div>';
  html += '<p class="tvpath" id="tvPath"></p><div class="scroll grid-wrap" id="gridWrap"></div></div><div class="tvright"><div class="pvslot"></div><h2 id="pvName">Escolha um Canal</h2><p class="muted" id="pvHint">OK Mostra a Prévia. OK de Novo Abre em Tela Cheia.</p><div id="epgList"></div></div></div>';
  $('#content').innerHTML = html;
  showCat(view, sel);
}
function selectChannel(item, list) {
  lastFocus = document.activeElement;
  $$('.ch.playing').forEach(function (b) { b.classList.remove('playing'); });
  if (lastFocus && lastFocus.classList.contains('ch')) lastFocus.classList.add('playing');
  setText('#pvName', item.name);
  play(item, { list: list, index: Math.max(0, list.indexOf(item)), mini: true });
}
function enterFull() { $('#player').classList.remove('mini'); document.activeElement.blur(); showOSD(); }
function leaveFull() {
  clearTimeout(osdT); $('#player').classList.remove('osd-on'); $('#player').classList.add('mini'); $('#menu').classList.add('hidden');
  setText('#pvName', P.item.name);
  $$('.ch.playing').forEach(function (b) { b.classList.remove('playing'); });
  var b = $('.ch[data-key="' + P.item.kind + ':' + P.item.id + '"]');
  if (b) { b.classList.add('playing'); focusEl(b); } else if (lastFocus && document.body.contains(lastFocus)) lastFocus.focus(); else focusContent();
}
function stopTv() {
  if (!P.tv || !playerShown()) return;
  teardown(); P.tv = false; P.item = null;
  $('#player').classList.add('hidden'); $('#player').classList.remove('mini', 'osd-on');
}
/* movies and series: groups stay on the left, titles on the right */
function renderLibrary(kind) {
  // opening on Continuar instead of Todos: a grid of the whole catalog asks for notes it doesn't need
  var cats = kind === 'movies' ? S.movieCats : S.seriesCats, list = kind === 'movies' ? S.movies : S.series, seen = byHistory(kind), sel = S.cat[kind] || (seen.length ? '__continue' : '__all'), count = {};
  if (sel === '__continue' && !seen.length) sel = '__all';
  if (S.hideBr) { list = list.filter(noBr); cats = cats.filter(function (c) { return !catBr(c.category_name); }); }
  var clean = list.filter(noAdult);
  if (groupAdult(kind, sel) || (S.hideBr && sel.indexOf('__') !== 0 && !cats.some(function (c) { return String(c.category_id) === sel; }))) sel = '__all';
  S.q = ''; S.cat[kind] = sel;
  list.forEach(function (i) { (i.cats || [i.cat]).forEach(function (c) { count[c] = (count[c] || 0) + 1; }); });
  $('#content').innerHTML = '<div class="lib"><div class="libtop"><input id="libQ" class="f inp" readonly type="text" autocomplete="off" placeholder="Pesquisar"><span class="muted" id="libCount"></span><div class="sortbox" role="group" aria-label="Ordenar"><button class="f sort' + (S.sort === 'year' ? ' active' : '') + '" data-sort="year">Mais Novos</button>' +
    '<button class="f sort' + (S.sort === 'stars' ? ' active' : '') + '" data-sort="stars">Mais Bem Avaliados</button><button class="f sort' + (S.genre ? ' active' : '') + '" id="genreBtn">' + esc(S.genre ? 'Gênero: ' + S.genre : 'Gêneros') + '</button>' +
    '<button class="f sort' + (S.hideBr ? ' active' : '') + '" id="hideBr">Ocultar Produções Brasileiras</button></div></div>' +
    '<div class="libbody"><div class="libgroups scroll" id="libGroups"></div><div class="scroll grid-wrap" id="gridWrap"></div></div></div>';
  var rows = seen.length ? [{ cat: '__continue', name: 'Continuar Assistindo', n: seen.length }] : [];
  rows.push({ cat: '__all', name: 'Todos', n: clean.length }, { cat: '__recent', name: 'Adicionados Recentemente', n: Math.min(300, clean.length) });
  rows.push({ cat: '__later', name: 'Assistir Depois', n: itemsFor(kind, '__later').length }, { cat: '__fav', name: 'Favoritos', n: itemsFor(kind, '__fav').length });
  cats.forEach(function (c) { var id = String(c.category_id); if (count[id]) rows.push({ cat: id, name: c.category_name, n: count[id], adult: catIsAdult(c.category_name) }); });
  mountGrid($('#libGroups'), rows, 'chlist', grpHTML);
  var at = rows.map(rowId).indexOf(sel), col = $('#libGroups .chlist');
  if (col && at >= col._shown) growGrid(col, at + 1);
  showCat(kind, sel);
  var on = $('.grp.active'); if (on) on.scrollIntoView({ block: 'center' });
}
/* search inside the open group, narrowing at every letter: titles that start with it first, then any word that does */
function searched(kind, cat) {
  var items = itemsFor(kind, cat), q = norm(S.q), out = items;
  if (q) {
    var safe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), first = new RegExp('^[^a-z0-9]*' + safe), word = new RegExp('(^|[^a-z0-9])' + safe), a = [], b = [];
    items.forEach(function (it) { var n = it._n || (it._n = norm(it.name)); if (first.test(n)) a.push(it); else if (word.test(n)) b.push(it); });
    out = a.concat(b);
  }
  // Gêneros: o filtro só deixa o que se sabe ser do gênero; o resto é procurado no TMDB (warmGenres) e a grade se refaz
  S.genreTodo = items;
  if (S.genre) out = out.filter(function (it) { return genresOf(it).indexOf(S.genre) >= 0; });
  setText('#libCount', out.length + (out.length === 1 ? ' Título' : ' Títulos'));
  return out;
}
var qT;
function typedSearch(v) {
  clearTimeout(qT);
  qT = setTimeout(function () { S.q = v; var w = $('#gridWrap'); w.scrollTop = 0; mountGrid(w, searched(S.view, S.cat[S.view]), 'posters', posterHTML); }, 150);
}
function showCat(kind, cat) {
  if (cat !== S.cat[kind]) S.q = '';
  S.cat[kind] = cat; S.spotOff = groupAdult(kind, cat);
  $$('.grp').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-grp') === cat); });
  var wrap = $('#gridWrap'), tv = kind === 'live'; wrap.scrollTop = 0;
  if (cat === '__groups') { var rows = groupRows(kind); mountGrid(wrap, rows, 'chlist', grpHTML); setText('#tvPath', pathLabel(kind, cat, rows.length)); return; }
  var inp = $('#libQ'), active = $('.grp.active span');
  if (inp) { inp.value = S.q || ''; inp.placeholder = 'Pesquisar em ' + (active ? active.textContent : 'Todos'); }
  var items = tv ? liveItems(kind, cat) : searched(kind, cat);
  mountGrid(wrap, items, tv ? 'chlist' : 'posters', tv ? chHTML : posterHTML);
  if (tv) setText('#tvPath', pathLabel(kind, cat, items.length));
  else {
    if (S.genre) warmGenres(kind, cat, S.genreTodo || items);
    if (S.sort === 'stars') warmStars(kind, cat, items);
  }
}
/* ---- Gêneros ----
 * Cada título tem os gêneros que a lista informa (campo `genre` e o nome do grupo, como "Filmes | Terror") e os do TMDB, que
 * chegam junto da nota. O filtro usa os dois; o que ainda não tem nada é procurado no TMDB, os primeiros 150 do grupo. */
var GENRES = ['Ação', 'Animação', 'Aventura', 'Comédia', 'Crime', 'Documentário', 'Drama', 'Faroeste', 'Família', 'Fantasia', 'Ficção Científica', 'Guerra', 'História', 'Infantil', 'Mistério', 'Música', 'Reality', 'Romance', 'Suspense', 'Terror'];
var GENRE_WORDS = [['acao|action', 'Ação'], ['animacao|animation|anime', 'Animação'], ['aventura|adventure', 'Aventura'], ['comedia|comedy', 'Comédia'], ['crime', 'Crime'],
  ['documentario|documentary', 'Documentário'], ['drama', 'Drama'], ['faroeste|western', 'Faroeste'], ['familia|family', 'Família'], ['fantasia|fantasy', 'Fantasia'],
  ['ficcao cientifica|sci fi|scifi|science fiction', 'Ficção Científica'], ['guerra|war', 'Guerra'], ['historia|history', 'História'], ['infantil|kids|crianca', 'Infantil'],
  ['misterio|mystery', 'Mistério'], ['musica|musical|music', 'Música'], ['reality', 'Reality'], ['romance', 'Romance'], ['suspense|thriller', 'Suspense'], ['terror|horror', 'Terror']
].map(function (g) { return [new RegExp('(^|[^a-z])(' + g[0] + ')([^a-z]|$)'), g[1]]; });
var TMDB_GENRES = { 28: ['Ação'], 12: ['Aventura'], 16: ['Animação'], 35: ['Comédia'], 80: ['Crime'], 99: ['Documentário'], 18: ['Drama'], 10751: ['Família'], 14: ['Fantasia'], 36: ['História'],
  27: ['Terror'], 10402: ['Música'], 9648: ['Mistério'], 10749: ['Romance'], 878: ['Ficção Científica'], 53: ['Suspense'], 10752: ['Guerra'], 37: ['Faroeste'],
  10759: ['Ação', 'Aventura'], 10762: ['Infantil'], 10764: ['Reality'], 10765: ['Ficção Científica', 'Fantasia'], 10768: ['Guerra'] };
function genreWords(text) {
  var n = norm(text).replace(/[-_.]+/g, ' '), out = [];
  GENRE_WORDS.forEach(function (g) { if (g[0].test(n)) out.push(g[1]); });
  return out;
}
function genresOf(it) {
  if (!it._g) it._g = genreWords((it.genre || '') + ' | ' + (it.variants && it.variants.length > 1 ? it.variants.map(function (v) { return v.catName; }).join(' | ') : (it.catName || '')));
  var r = cachedRating(it), out = it._g;
  if (r && r.genres && r.genres.length) { out = out.slice(); r.genres.forEach(function (id) { (TMDB_GENRES[id] || []).forEach(function (g) { if (out.indexOf(g) < 0) out.push(g); }); }); }
  return out;
}
function genreDone(it) { var r = cachedRating(it); return !!(it.gchk || genresOf(it).length > 0 || (r && (r.genres || !r.tmdbId))); }
function fillGenres(it) {
  var r = cachedRating(it);
  if (r && r.tmdbId && !r.genres) {
    return tmdbFetch('/' + (it.kind === 'movie' ? 'movie' : 'tv') + '/' + r.tmdbId).then(function (x) { r.genres = (x.genres || []).map(function (g) { return g.id; }); notesChanged(); });
  }
  return getRatings(it, true);
}
var genreWarm = {};
function warmGenres(kind, cat, items) {
  var k = kind + '|' + cat + '|' + S.genre; if (genreWarm[k] || S.q || !S.cfg.tmdbKey) return; genreWarm[k] = 1;
  var todo = items.filter(function (it) { return !genreDone(it); }).slice(0, 150);
  if (!todo.length) return;
  function next() {
    if (!todo.length) return Promise.resolve();
    var it = todo.shift();
    return (playerOpen() ? new Promise(function (r) { setTimeout(r, 5000); }) : Promise.resolve()).then(function () { return fillGenres(it); }).then(function () { it.gchk = 1; }, function () { it.gchk = 1; }).then(next);
  }
  Promise.all([next(), next(), next()]).then(function () {
    if (S.view !== kind || S.cat[kind] !== cat || !S.genre || S.q) return;
    var f = document.activeElement, inGrid = f && f.closest && f.closest('#gridWrap');
    if (inGrid && +f.getAttribute('data-idx') > 5) return; // já está olhando mais para baixo: a nova lista espera a próxima visita
    showCat(kind, cat);
    if (inGrid) { var first = $('#gridWrap .poster'); if (first) focusEl(first); }
  });
}
function pickGenre() {
  var opts = [['', 'Todos os Gêneros']].concat(GENRES.map(function (g) { return [g, g]; }));
  chooser('Gêneros', opts, S.genre, function (v) {
    S.genre = v; genreWarm = {};
    Object.keys(S.spot).forEach(function (k) { if (k.indexOf('movies|') === 0 || k.indexOf('series|') === 0) delete S.spot[k]; });
    renderLibrary(S.view); var b = $('#genreBtn'); if (b) b.focus();
    if (v && !S.cfg.tmdbKey) toast('Sem a Chave do TMDB, o Filtro Usa Só os Gêneros que a Lista Informa', 4500);
  });
}
/* "Mais Bem Avaliados" can only order titles whose note is known: look up the first ones of the group
 * and put the grid back in order once, while the viewer is still at its top */
var starsWarm = {};
function warmStars(kind, cat, items) {
  var k = kind + '|' + cat; if (starsWarm[k] || S.q || !S.cfg.tmdbKey) return; starsWarm[k] = 1;
  var todo = items.filter(function (it) { return !rateDone(it); }).slice(0, 150);
  if (!todo.length) return;
  function next() {
    if (!todo.length) return Promise.resolve();
    var it = todo.shift();
    return (playerOpen() ? new Promise(function (r) { setTimeout(r, 5000); }) : Promise.resolve()).then(function () { return getRatings(it); }).then(next, next);
  }
  Promise.all([next(), next()]).then(function () {
    if (S.view !== kind || S.cat[kind] !== cat || S.sort !== 'stars' || S.q) return;
    var f = document.activeElement, inGrid = f && f.closest && f.closest('#gridWrap');
    if (inGrid && +f.getAttribute('data-idx') > 5) return; // already browsing further down: the new order waits for the next visit
    showCat(kind, cat);
    if (inGrid) { var first = $('#gridWrap .poster'); if (first) focusEl(first); }
  });
}

/* ================= today's matches =================
 * Futebol na TV (read by the service) has score, status and the channels of each match.
 * ESPN's public scoreboard is the fallback when that site is down; it has no Brazilian channels. */
var LEAGUES = [['bra.1', 'Brasileirão Série A'], ['bra.2', 'Brasileirão Série B'], ['bra.copa_do_brazil', 'Copa do Brasil'], ['conmebol.libertadores', 'Libertadores'], ['conmebol.sudamericana', 'Sul-Americana'],
  ['uefa.champions', 'Champions League'], ['uefa.europa', 'Europa League'], ['eng.1', 'Premier League'], ['esp.1', 'La Liga'], ['ita.1', 'Serie A da Itália'], ['ger.1', 'Bundesliga'], ['fra.1', 'Ligue 1'], ['por.1', 'Liga de Portugal'], ['arg.1', 'Liga Argentina']];
var G = { list: null, filter: 'all', failed: false, timer: null, noChannels: false, chMap: {} };
function hhmm(d) { return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
function gameStatus(e) {
  var st = e.status || {}, t = st.type || {};
  if (t.state === 'post') return /POSTPONED/.test(t.name) ? 'Adiado' : /CANCELED/.test(t.name) ? 'Cancelado' : 'Encerrado';
  if (t.state === 'in') return /HALFTIME/.test(t.name) ? 'Intervalo' : (st.displayClock || 'Ao Vivo');
  return /POSTPONED/.test(t.name) ? 'Adiado' : hhmm(new Date(e.date));
}
function toGame(e, league) {
  var c = (e.competitions || [{}])[0], ts = c.competitors || [];
  var home = ts.filter(function (x) { return x.homeAway === 'home'; })[0] || ts[0] || {}, away = ts.filter(function (x) { return x.homeAway === 'away'; })[0] || ts[1] || {};
  var state = (e.status && e.status.type && e.status.type.state) || 'pre';
  return { id: e.id, league: league, state: state, status: gameStatus(e), at: Date.parse(e.date) || 0,
    home: (home.team || {}).shortDisplayName || (home.team || {}).displayName || '', away: (away.team || {}).shortDisplayName || (away.team || {}).displayName || '',
    hs: state === 'pre' ? '' : home.score, as: state === 'pre' ? '' : away.score, hl: (home.team || {}).logo, al: (away.team || {}).logo, channels: [] };
}
function fromTvSite(j) {
  var state = j.situacao === 'live' ? 'in' : j.situacao === 'final' ? 'post' : 'pre', at = j.inicio * 1000;
  return { id: j.id, league: j.liga, state: state, at: at, status: state === 'post' ? 'Encerrado' : state === 'in' ? (j.tempo || 'Ao Vivo') : at ? hhmm(new Date(at)) : j.tempo,
    home: j.casa, away: j.fora, hs: state === 'pre' ? '' : j.pc, as: state === 'pre' ? '' : j.pf, hl: j.ec || '', al: j.ef || '', channels: j.canais || [] };
}
/* Lê a lista de jogos do Futebol na TV com DOMParser e devolve os jogos (placar, situação, horário, escudos e canais).
 * O DOMParser só monta a árvore: scripts e imagens da página não são executados nem carregados.
 * Devolve null quando o texto não é a lista do site (página de erro, bloqueio...), para diferenciar de "dia sem jogos". */
function lerJogosDoSite(html) {
  var doc = new DOMParser().parseFromString(html, 'text/html'), jogos = [];
  if (!doc.getElementById('fntv-match-list') && !doc.getElementById('fntv-empty-list')) return null;
  function txt(el) { return el ? el.textContent.replace(/\s+/g, ' ').trim() : ''; }
  Array.prototype.forEach.call(doc.querySelectorAll('article.match'), function (a) {
    var nomes = Array.prototype.map.call(a.querySelectorAll('.m-name'), txt);
    if (nomes.length !== 2) return;
    var placar = Array.prototype.map.call(a.querySelectorAll('.m-score'), txt), canais = [],
      escudos = Array.prototype.map.call(a.querySelectorAll('.m-crest'), function (i) { return i.getAttribute('src') || ''; });
    // "YOUTUBE (CAZÉ TV)": o nome entre parênteses diz quem transmite e também serve para achar o canal na lista
    Array.prototype.forEach.call(a.querySelectorAll('.m-channels span'), function (s) {
      var b = txt(s.querySelector('b')), dentro = txt(s.querySelector('small')).replace(/^\(|\)$/g, '').trim();
      [b, dentro].forEach(function (c) { if (c && canais.indexOf(c) < 0) canais.push(c); });
    });
    jogos.push({
      id: a.getAttribute('data-slot') || nomes.join('-'),
      liga: txt(a.querySelector('.m-head b')) || 'Outros jogos',
      situacao: a.getAttribute('data-status') || '',
      inicio: +a.getAttribute('data-ts') || 0,
      tempo: txt(a.querySelector('.m-time small')) || txt(a.querySelector('.m-time strong')),
      casa: nomes[0], fora: nomes[1], pc: placar[0] || '', pf: placar[1] || '',
      ec: escudos[0] || '', ef: escudos[1] || '',
      canais: canais
    });
  });
  return jogos;
}
/* Jogos de hoje direto do site. Desde dez/2026 a página inicial não traz mais os jogos: a lista vem de /partials/hoje
 * (o endereço sem www redireciona para www). O WebView do Android não aplica CORS a páginas locais. */
function tvSiteGames() {
  return timeoutFetch('https://futebolnatv.com.br/partials/hoje', { cache: 'no-store' }, 20000)
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
    .then(function (html) {
      var lista = lerJogosDoSite(html);
      if (!lista) throw new Error('resposta inesperada');
      return lista.map(fromTvSite);
    });
}
function espnGames() {
  var d = new Date(), day = '' + d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2), ok = 0;
  return Promise.all(LEAGUES.map(function (l) {
    return getJSON('https://site.api.espn.com/apis/site/v2/sports/soccer/' + l[0] + '/scoreboard?dates=' + day, {}).then(function (r) {
      ok++; return (r.events || []).map(function (e) { return toGame(e, l[1]); });
    }, function () { return []; });
  })).then(function (all) { if (!ok) throw new Error('sem resposta'); return [].concat.apply([], all); });
}
function fetchGames() {
  return tvSiteGames().then(function (l) { G.noChannels = false; return l; }, function () { G.noChannels = true; return espnGames(); })
    .then(function (l) { G.list = l; G.failed = false; G.at = Date.now(); }, function () { G.failed = true; if (!G.list) G.list = []; });
}
/* Escudos: o TheSportsDB é consultado um nome por vez; quando ele não acha (ou falha), entra a lista de times
 * da ESPN (baixada no máximo uma vez por semana). Os dois resultados ficam no cache do app (LocalStorage). */
var CREST_LEAGUES = ['bra.1', 'bra.2', 'bra.3', 'bra.copa_do_brazil', 'conmebol.libertadores', 'conmebol.sudamericana', 'uefa.champions', 'uefa.europa', 'uefa.europa.conf', 'eng.1', 'eng.2', 'esp.1', 'esp.2', 'ita.1', 'ita.2', 'ger.1', 'ger.2', 'fra.1', 'fra.2', 'por.1', 'arg.1', 'ned.1', 'sco.1', 'usa.1', 'mex.1', 'tur.1', 'bel.1'];
var WEEK = 7 * 864e5, C = Object.assign({ map: {}, miss: {}, at: 0 }, load('crests2', {})), crestBusy = false, crestPause = 0;
function teamKey(s) { return norm(s).replace(/\b(fc|sc|ec|ac|cf|afc|cd|ca|se|fk|sv|club|clube|futebol|de|do|da)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim(); }
function smallLogo(u) { var m = String(u).match(/a\.espncdn\.com(\/i\/teamlogos\/[^?]+)/); return m ? 'https://a.espncdn.com/combiner/i?img=' + m[1] + '&h=80&w=80' : u; }
function crestFor(name) {
  var k = teamKey(name); if (C.map[k]) return C.map[k];
  if (k.length < 6 || k.indexOf(' ') >= 0) return '';
  // "Tottenham" inside "Tottenham Hotspur": only when one team fits, a wrong crest is worse than none
  var re = new RegExp('(^| )' + k + '( |$)'), hits = Object.keys(C.map).filter(function (n) { return re.test(n); }), urls = {};
  hits.forEach(function (n) { urls[C.map[n]] = 1; });
  return Object.keys(urls).length === 1 ? Object.keys(urls)[0] : '';
}
function loadEspnCrests() {
  if (Date.now() - C.at < WEEK || crestBusy) return Promise.resolve();
  crestBusy = true;
  var loaded = 0;
  return CREST_LEAGUES.reduce(function (p, l) {
    return p.then(function () {
      if (S.view !== 'games' || playerShown()) throw new Error('later');
      return timesDaLigaEspn(l).then(function (times) {
        loaded++;
        times.forEach(function (t) { t.nomes.forEach(function (n) { C.map[teamKey(n)] = smallLogo(t.logo); }); });
      }, function () {});
    });
  }, Promise.resolve()).then(function () { if (loaded) { C.at = Date.now(); save('crests2', C); } crestBusy = false; }, function () { crestBusy = false; });
}
/* Chave pública de teste do TheSportsDB (limite de buscas por minuto). A chave "3" passou a responder 403. */
var CHAVE_TSDB = '123';
/* Escudo de um time pelo nome no TheSportsDB; devolve '' se não achar. */
function askCrest(name) {
  return timeoutFetch('https://www.thesportsdb.com/api/v1/json/' + CHAVE_TSDB + '/searchteams.php?t=' + encodeURIComponent(name), {}, 15000)
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var t = ((d && d.teams) || []).filter(function (x) { return x.strSport === 'Soccer' && x.strBadge; })[0];
      return t ? t.strBadge + '/tiny' : '';
    });
}
/* Times de uma liga na ESPN (nomes e escudo), usados como reserva quando o TheSportsDB não acha o time. */
function timesDaLigaEspn(liga) {
  return timeoutFetch('https://site.api.espn.com/apis/site/v2/sports/soccer/' + encodeURIComponent(liga) + '/teams?limit=200', {}, 15000)
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      var times = (((((d.sports || [])[0] || {}).leagues || [])[0] || {}).teams) || [];
      return times.map(function (x) {
        var t = x.team || {};
        return { nomes: [t.displayName, t.shortDisplayName, t.name, t.location, t.nickname].filter(Boolean), logo: t.logos && t.logos[0] && t.logos[0].href };
      }).filter(function (t) { return t.logo; });
    });
}
function nextCrest() {
  if (S.view !== 'games' || playerShown() || !G.list || crestBusy || Date.now() < crestPause) return;
  var now = Date.now(), name = null;
  G.list.some(function (g) { return [g.home, g.away].some(function (n) { var k = teamKey(n); if (crestFor(n) || (C.miss[k] && now - C.miss[k] < WEEK)) return false; name = n; return true; }); });
  if (!name) return;
  crestBusy = true;
  askCrest(name).then(function (url) {
    crestBusy = false; var k = teamKey(name);
    if (url) { C.map[k] = url; $$('.glogo[data-team="' + k + '"]').forEach(function (e) { e.innerHTML = '<img alt="" decoding="async" src="' + esc(url) + '">'; }); }
    else { C.miss[k] = now; loadEspnCrests().then(repaintGames); } // o TheSportsDB não conhece o time: tenta a ESPN
    save('crests2', C);
  }, function () { crestBusy = false; crestPause = Date.now() + 60000; loadEspnCrests().then(repaintGames); }); // sem resposta (ou limite): usa a ESPN
}
function startCrests() {
  clearInterval(G.crestT); G.crestT = setInterval(function () { if (S.view !== 'games') clearInterval(G.crestT); else nextCrest(); }, 4000);
}
function logoHTML(name, url) { var u = crestFor(name) || url; return '<span class="glogo" data-team="' + esc(teamKey(name)) + '">' + (u ? imgTag(u) : '') + '</span>'; }

/* the site says "SPORTV 2"; the list may say "SporTV 2 FHD": compare without spaces, from the start of the name */
function compact(s) { return norm(s).replace(/[^a-z0-9]/g, ''); }
var CH_ALIAS = { premierefc: 'premiereclubes' };
function channelsNamed(name) {
  var c = compact(name), exact = [], partial = [];
  c = CH_ALIAS[c] || c;
  if (G.chMap[c]) return G.chMap[c];
  // Globo is open TV and a list has one per city (Globo SP, Globo Ceará...): only the 4K one is offered
  if (c === 'globo' || c === 'tvglobo') {
    G.want4k = G.want4k || {};
    return (G.chMap[c] = S.live.filter(function (it) {
      var b = compact(channelBase(it.name));
      // a 4K é uma das versões do canal: o canal entra se tiver uma, e abre por ela
      var ok = !it.adult && (it.variants || [it]).some(function (v) { return v.q && v.q.uhd; }) && (b.indexOf('globo') === 0 || b.indexOf('tvglobo') === 0) && !/^(tv)?globo(news|play)/.test(b);
      if (ok) G.want4k[it.kind + ':' + it.id] = 1;
      return ok;
    }));
  }
  S.live.forEach(function (it) { if (it.adult) return; var n = it._c || (it._c = compact(it.name)); if (n === c) exact.push(it); else if (n.indexOf(c) === 0) partial.push(it); });
  return (G.chMap[c] = exact.concat(partial));
}
function gameChannels(g) {
  var out = [];
  g.channels.forEach(function (n) { channelsNamed(n).forEach(function (it) { if (out.indexOf(it) < 0) out.push(it); }); });
  return out;
}
function gameHTML(g) {
  var chs = g.channels.map(function (n) { return '<i class="' + (channelsNamed(n).length ? 'have' : '') + '">' + esc(n) + '</i>'; }).join('');
  var rm = remFor(g.id);
  return '<button class="f game ' + g.state + '" data-game="' + esc(g.id) + '"><span class="gstatus">' + esc(g.status) + (rm && !rm.off ? '<span class="gbell">' + BELL + '</span>' : '') + '</span>' +
    '<span class="gteam">' + logoHTML(g.home, g.hl) + '<span class="gname">' + esc(g.home) + '</span><b>' + esc(g.hs) + '</b></span>' +
    '<span class="gteam">' + logoHTML(g.away, g.al) + '<span class="gname">' + esc(g.away) + '</span><b>' + esc(g.as) + '</b></span>' +
    '<span class="gchannels">' + (chs || (g.state === 'post' ? '' : '<i>Canal Não Informado</i>')) + '</span></button>';
}
/* the site only says "PREMIERE" and a list may have eight: the guide tells which one really shows the match */
function checkChannels(g, items) {
  var at = g.state === 'in' ? Date.now() / 1000 : g.at / 1000, keys = [teamKey(g.home), teamKey(g.away)];
  return Promise.all(items.slice(0, 16).map(function (it) {
    return epgFor(it, 8).then(function (l) {
      var p = l.filter(function (x) { return +x.start_timestamp <= at + 600 && +x.stop_timestamp > at; })[0], title = p ? b64(p.title) : '';
      var txt = p ? norm(title + ' ' + b64(p.description || '')) : '';
      return { it: it, title: title, hit: !!p && keys.some(function (k) { return k.length > 2 && txt.indexOf(k) >= 0; }) };
    });
  }));
}
function findGame(id) {
  var g = (G.list || []).filter(function (x) { return String(x.id) === String(id); })[0];
  if (g) return g;
  var r = remFor(id);
  return r ? Object.assign({ state: 'pre', status: hhmm(new Date(r.at)), hs: '', as: '', hl: '', al: '' }, r) : null;
}
function openGame(t) {
  var g = findGame(t.getAttribute('data-game')); if (!g) return;
  if (g.state === 'post') { toast('Este Jogo Já Terminou'); return; }
  if (g.state === 'pre' && g.at > Date.now()) { gameSheet(g, t); return; }
  watchGame(g, t);
}
function watchGame(g, t) {
  var m = gameChannels(g);
  if (!m.length) { toast(g.channels.length ? 'Nenhum Canal Deste Jogo Está na Sua Lista' : 'Canal Não Informado para Este Jogo', 3500); return; }
  lastFocus = t;
  setBusy('Procurando o Canal do Jogo');
  checkChannels(g, m).then(function (rows) {
    setBusy('');
    var hits = rows.filter(function (r) { return r.hit; });
    if (hits.length === 1) { play(hits[0].it, { list: [hits[0].it], index: 0 }); return; }
    if (rows.length === 1 && !rows[0].title) { play(rows[0].it, { list: m, index: 0 }); return; }
    // no guide first: those may have the match; a channel showing something else goes last
    pickChannel(g, hits.length ? hits : rows.filter(function (r) { return !r.title; }).concat(rows.filter(function (r) { return r.title; })), !!hits.length);
  }, function () { setBusy(''); pickChannel(g, m.map(function (it) { return { it: it, title: '' }; }), false); });
}
/* a match on several channels: the viewer chooses; in the player CH+/CH- walk through the others */
function pickChannel(g, rows, sure) {
  var p = $('#pick'), label = g.state === 'in' ? 'Agora: ' : 'No Horário: '; p._items = rows.map(function (r) { return r.it; }); p._game = g.id; p._ask = null;
  paint(p, '<div class="pickbox"><h2>' + esc(g.home + ' x ' + g.away) + '</h2><p class="muted">' + (sure ? 'A Programação Confirma Estes Canais' : 'A Programação Não Confirma o Canal. Veja o que Passa em Cada um.') + ' · Voltar: Cancelar</p><div class="picklist scroll">' + rows.map(function (r, i) {
    var it = r.it, q = it.variants && it.variants[0].q ? it.variants[0].q.label : '';
    return '<button class="f pick" data-i="' + i + '">' + logoBox(it) + '<span class="pickname">' + esc(it.name) + '<small>' + esc(r.title ? label + r.title : 'Sem Programação') + '</small></span>' + (q ? '<span class="qual">' + esc(q) + '</span>' : '') + '</button>';
  }).join('') + '</div></div>');
  p.classList.remove('hidden');
  $('.pick', p).focus();
}
function resumeChoice(r) {
  var a = $('#pick')._ask; closePick();
  a.opts.fromStart = r === '0'; play(a.item, a.opts);
}
function pickOpen() { return !$('#pick').classList.contains('hidden'); }
/* ---- subtitles already downloaded: they cost none of the daily quota again, and keep their sync per title ---- */
function saveSubs() {
  var f = S.subs.files, ids = Object.keys(f).sort(function (a, b) { return f[b].at - f[a].at; });
  ids.slice(15).forEach(function (id) { delete f[id]; });
  save('subs', S.subs);
}
function restoreSub() {
  var l = P.posKey && S.subs.last[P.posKey], f = l && S.subs.files[l.id];
  if (f) useExtSubs(f.text, f.label, l.id);
}
function keepSync() {
  if (!P.posKey || !P.subId) return;
  S.subs.last[P.posKey] = { id: P.subId, off: P.subOffset, rate: P.subRate }; saveSubs();
}
var RATE_SLOW = 23.976 / 25, RATE_FAST = 25 / 23.976;
function virgula(n, casas) { return (n > 0 ? '+' : '') + n.toFixed(casas).replace('.', ','); }
function syncLabel() { return virgula(P.subOffset, 1) + ' s · Ritmo ' + (Math.abs(P.subRate - 1) < 0.00005 ? 'Normal' : virgula((P.subRate - 1) * 100, 2) + '%'); }
/* aplica o acerto, lembra dele para este título e redesenha a fala na hora (mesmo com o vídeo pausado) */
function acertar(off, rate) {
  P.subOffset = Math.round(off * 10) / 10; P.subRate = rate;
  keepSync(); renderExtSub(video.currentTime);
}
/* Drift progressivo com dois pontos: em dois momentos distantes o usuário deixa a legenda certa. Cada momento diz que o
 * instante `t` do vídeo corresponde ao instante `s` do arquivo; a reta que passa pelos dois dá o ritmo e o atraso. */
var DRIFT_MIN = 120;
function marcarPonto() { P.ancora = { t: video.currentTime, s: (video.currentTime - P.subOffset) * P.subRate }; }
function corrigirDrift() {
  var a = P.ancora, t = video.currentTime, s = (t - P.subOffset) * P.subRate;
  if (!a) return false;
  if (Math.abs(t - a.t) < DRIFT_MIN) { toast('Avance Pelo Menos 2 Minutos a Partir do Ponto Marcado', 4000); return false; }
  var rate = (s - a.s) / (t - a.t);
  if (!(rate > 0.9 && rate < 1.1)) { toast('Os Dois Pontos Não Combinam: Marque de Novo', 4000); P.ancora = null; return false; }
  acertar(t - s / rate, rate); P.ancora = null;
  toast('Ritmo Corrigido: ' + syncLabel(), 4000);
  return true;
}
function syncMenu(focar) {
  function passo(d, nome, k) { return { name: nome, k: k, fn: function () { acertar(P.subOffset + d, P.subRate); syncMenu(k); } }; }
  function ritmo(r, nome, k, on) { return { name: nome, k: k, on: on, fn: function () { acertar(P.subOffset, r); syncMenu(k); } }; }
  var opts = [
    { label: 'Atraso: − Adianta a Legenda · + Atrasa', row: [passo(-5, '−5 s', 'm5'), passo(-0.5, '−0,5 s', 'm05'), passo(0.5, '+0,5 s', 'p05'), passo(5, '+5 s', 'p5')] },
    { label: 'Drift (o Erro Aumenta com o Tempo): Ajuste Fino', row: [ritmo(P.subRate - 0.001, '−0,1%', 'rm'), ritmo(1, 'Normal', 'r1', P.subRate === 1), ritmo(P.subRate + 0.001, '+0,1%', 'rp')] },
    { name: 'Vai Ficando Adiantada (25 → 23,976 fps)', k: 'lento', on: P.subRate === RATE_SLOW, fn: function () { acertar(P.subOffset, RATE_SLOW); syncMenu('lento'); } },
    { name: 'Vai Ficando Atrasada (23,976 → 25 fps)', k: 'rapido', on: P.subRate === RATE_FAST, fn: function () { acertar(P.subOffset, RATE_FAST); syncMenu('rapido'); } },
    { note: 'Correção por 2 Pontos: Acerte o Atraso e Marque o Ponto 1. Mais Adiante, Acerte de Novo e Corrija.' },
    { name: P.ancora ? 'Remarcar o Ponto 1 (Marcado em ' + fmtTime(P.ancora.t) + ')' : 'Marcar o Ponto 1 (Está Certa Aqui)', k: 'ponto', fn: function () { marcarPonto(); toast('Ponto 1 Marcado em ' + fmtTime(P.ancora.t)); syncMenu('ponto'); } }
  ];
  if (P.ancora) opts.push({ name: 'Está Certa Aqui Também: Corrigir o Ritmo', k: 'drift', fn: function () { syncMenu(corrigirDrift() ? 'ponto' : 'drift'); } });
  opts.push({ name: 'Zerar Ajustes', k: 'zero', fn: function () { P.ancora = null; acertar(0, 1); syncMenu('zero'); } }, { name: 'Voltar', fn: subsMenu });
  menu('Sincronia: ' + syncLabel(), opts, subsMenu);
  focarOpcao(typeof focar === 'string' ? focar : 'p05');
}
function closePick() {
  var p = $('#pick'), id = String(p._game); p.classList.add('hidden'); p.innerHTML = '';
  p._profiles = false; p._back = null; p._draft = null; // o seletor de perfis não deixa estado para o próximo uso do #pick
  if (p._game == null) { if (lastFocus && document.body.contains(lastFocus)) lastFocus.focus(); return; }
  var b = $$('.game').filter(function (x) { return x.getAttribute('data-game') === id; })[0];
  if (b) { lastFocus = b; b.focus({ preventScroll: true }); } else focusContent();
}
function paintGames() {
  var w = $('#gamesWrap'); if (!w) return;
  if (G.list === null) { w.innerHTML = '<div class="empty">Buscando os Jogos</div>'; return; }
  if (G.filter === 'rem') { paintReminders(w); return; }
  if (G.failed) { w.innerHTML = '<div class="empty">Não Consegui Buscar os Jogos Agora.<br>Confira a Internet da TV; Vou Tentar de Novo Sozinho.</div>'; return; }
  var active = document.activeElement && document.activeElement.getAttribute('data-game'), order = { 'in': 0, pre: 1, post: 2 }, html = '', leagues = [];
  G.chMap = {};
  G.list.forEach(function (g) { if (leagues.indexOf(g.league) < 0) leagues.push(g.league); });
  leagues.forEach(function (l) {
    var set = G.list.filter(function (g) { return g.league === l && (G.filter === 'all' || g.state === G.filter); })
      .sort(function (a, b) { return order[a.state] - order[b.state] || a.at - b.at; });
    if (set.length) html += '<div class="section-title">' + esc(l) + '</div><div class="games">' + set.map(gameHTML).join('') + '</div>';
  });
  paint(w, html || '<div class="empty">Nenhum Jogo Neste Filtro Hoje.</div>');
  setText('#gamesInfo', G.noChannels ? 'Canais Indisponíveis Agora · ' + hhmm(new Date()) : 'OK: Canal ou Lembrete · Atualizado às ' + hhmm(new Date()));
  var again = active && $$('.game').filter(function (b) { return b.getAttribute('data-game') === active; })[0];
  if (again) again.focus({ preventScroll: true });
}
function renderGames() {
  var opts = [['all', 'Todos'], ['in', 'Ao Vivo'], ['pre', 'Próximos'], ['post', 'Encerrados'], ['rem', 'Meus Lembretes']];
  $('#content').innerHTML = '<div class="lib"><div class="libtop"><div class="chips">' + opts.map(function (o) { return '<button class="f chip gfilter' + (G.filter === o[0] ? ' active' : '') + '" data-gf="' + o[0] + '">' + o[1] + '</button>'; }).join('') +
    '</div><span class="muted" id="gamesInfo"></span></div><div class="scroll grid-wrap" id="gamesWrap"></div></div>';
  paintGames();
  refreshGames();
  startCrests();
  // scores only refresh while this screen is on: nothing runs in the background during playback
  clearInterval(G.timer); G.timer = setInterval(function () { if (S.view !== 'games') clearInterval(G.timer); else if (!playerShown()) refreshGames(); }, 60000);
}
function repaintGames() { if (G.filter !== 'rem') paintGames(); } // the reminders page has no scores to refresh
function refreshGames() { fetchGames().then(repaintGames); }

/* ================= Lembretes de jogos =================
 * Ficam salvos na TV. Com o app aberto, uma checagem a cada 20 s mostra o aviso na tela; com o app fechado,
 * o Android dispara uma notificação nativa (AlarmManager + LembreteReceiver) no horário agendado pela ponte,
 * e o que passou despercebido aparece quando o app abre. */
var BELL = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-label="Lembrete"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>';
var REM_KEEP = 2.5 * 36e5, REM_MINS = [5, 10, 15, 30], remShownAt = 0, remCloseT;
function remFor(id) { return S.rem.filter(function (r) { return String(r.id) === String(id); })[0] || null; }
function remOn(id) { var r = remFor(id); return !!r && !r.off; }
/* O Android perde a agenda se o app fechar, então o alarme fica com o AlarmManager (via SintoniaBridge) e a notificação
 * é disparada pelo LembreteReceiver. O alarme toca 30 s depois da checagem do app: com o app aberto o aviso na tela vem
 * primeiro, marca o lembrete como feito e cancela o alarme. */
function scheduleRem(r) {
  var quando = r.at - S.cfg.remMin * 6e4 + 30000, quer = !r.off && !r.done && quando > Date.now();
  if (!NATIVO) return;
  var id = remNativeId(r); // único entre perfis; o do Principal segue igual ao que sempre foi
  if (!quer) { if (r.sched) { window.SintoniaBridge.cancelarLembrete(id); r.sched = 0; } return; }
  if (r.sched === quando) return; // já agendado para este horário
  r.sched = quando;
  // com mais de um perfil, a notificação diz de quem é o lembrete
  var dono = PROFILES.length > 1 && curProfile() ? curProfile().name + ': ' : '';
  window.SintoniaBridge.agendarLembrete(id, dono + r.home + ' x ' + r.away + ' às ' + hhmm(new Date(r.at)), quando);
}
function saveRem() { S.rem.forEach(scheduleRem); save('rem', S.rem); }
function addRem(g, auto) {
  var old = remFor(g.id); if (old) S.rem.splice(S.rem.indexOf(old), 1);
  S.rem.push({ id: g.id, league: g.league, home: g.home, away: g.away, at: g.at, channels: g.channels, auto: !!auto });
  saveRem();
}
// a team's automatic reminder stays marked as cancelled, or the next check would bring it back
function cancelRem(id) {
  var r = remFor(id); if (!r) return;
  r.off = 1; scheduleRem(r);
  if (!r.auto) S.rem.splice(S.rem.indexOf(r), 1);
  saveRem();
}
function teamOn(name) { var k = teamKey(name); return S.teams.some(function (t) { return t.k === k; }); }
function toggleTeam(name) {
  var k = teamKey(name), on = teamOn(name);
  S.teams = S.teams.filter(function (t) { return t.k !== k; });
  if (!on) S.teams.push({ k: k, name: name });
  save('teams', S.teams); autoRems();
  toast(on ? name + ' Saiu dos Favoritos' : name + ': Lembrete Automático Ligado');
}
function autoRems() {
  var now = Date.now();
  (G.list || []).forEach(function (g) {
    if (g.state === 'pre' && g.at > now && !remFor(g.id) && (teamOn(g.home) || teamOn(g.away))) addRem(g, true);
  });
}
function remTick() {
  var now = Date.now(), lead = S.cfg.remMin * 6e4, kept = S.rem.filter(function (r) { return now < r.at + REM_KEEP; });
  if (kept.length !== S.rem.length) { S.rem = kept; save('rem', kept); }
  if (S.teams.length && now - (G.at || 0) > 36e5 && !playerOpen()) { G.at = now; fetchGames().then(autoRems); }
  if (!S.loaded || remindOpen() || busyOn() || pinOpen()) return;
  var r = S.rem.filter(function (x) { return !x.off && !x.done && now >= x.at - lead; })[0];
  if (r) showRem(r);
}
function showRem(r) {
  var m = Math.round((r.at - Date.now()) / 6e4), box = $('#remind');
  r.done = 1; saveRem();
  box._rem = r;
  box.innerHTML = '<p class="kicker">' + (m > 0 ? 'COMEÇA EM ' + m + ' MIN' : 'JÁ COMEÇOU') + '</p><h3>' + esc(r.home + ' x ' + r.away) + '</h3><p class="muted">' + esc([r.league, hhmm(new Date(r.at))].filter(Boolean).join(' · ')) + '</p>' +
    '<div class="row"><button class="f btn primary" id="remGo">Assistir</button><button class="f btn" id="remNo">Dispensar</button></div><p class="nexthint">OK: Assistir · Voltar: Dispensar</p>';
  box.classList.remove('hidden'); remShownAt = Date.now();
  clearTimeout(remCloseT); remCloseT = setTimeout(closeRem, 3 * 6e4);
}
function remindOpen() { return !$('#remind').classList.contains('hidden'); }
function closeRem() { clearTimeout(remCloseT); $('#remind').classList.add('hidden'); $('#remind').innerHTML = ''; remTick(); }
function watchRem() {
  var r = $('#remind')._rem, g = r && findGame(r.id);
  clearTimeout(remCloseT); $('#remind').classList.add('hidden'); $('#remind').innerHTML = '';
  if (!g) return;
  if (playerOpen()) { if (P.tv) leaveFull(); else closePlayer(); }
  if (!$('#detail').classList.contains('hidden')) closeDetail();
  // the site may only list the channels close to kick-off: ask again before opening
  setBusy('Abrindo o Jogo');
  fetchGames().then(function () { setBusy(''); watchGame(findGame(r.id) || g, document.activeElement); });
}
/* what OK offers on a match that hasn't started */
function gameSheet(g, t) {
  var p = $('#pick'), on = remOn(g.id), opts = [['rem', on ? 'Cancelar Lembrete' : 'Lembrar ' + S.cfg.remMin + ' min Antes'], ['open', 'Abrir Canal Agora']];
  [g.home, g.away].forEach(function (n, i) { opts.push(['t' + i, (teamOn(n) ? 'Tirar ' + n + ' dos Favoritos' : 'Lembrar Sempre de ' + n)]); });
  lastFocus = t; p._game = g.id; p._ask = null; p._sheet = g;
  p.innerHTML = '<div class="pickbox"><h2>' + esc(g.home + ' x ' + g.away) + '</h2><p class="muted">' + esc([g.league, hhmm(new Date(g.at))].filter(Boolean).join(' · ')) + ' · Voltar: Cancelar</p><div class="picklist">' +
    opts.map(function (o) { return '<button class="f pick resume" data-gs="' + o[0] + '"><span class="pickname">' + esc(o[1]) + '</span></button>'; }).join('') + '</div></div>';
  p.classList.remove('hidden'); $('.pick', p).focus();
}
function sheetAction(a) {
  var p = $('#pick'), g = p._sheet, t = lastFocus; closePick();
  if (a === 'rem') {
    if (remOn(g.id)) { cancelRem(g.id); toast('Lembrete Cancelado'); }
    else { addRem(g); toast('Lembrete Salvo: ' + S.cfg.remMin + ' min Antes do Jogo'); }
    paintGames();
  } else if (a === 'open') watchGame(g, t);
  else { toggleTeam(a === 't0' ? g.home : g.away); paintGames(); }
}
function paintReminders(w) {
  var list = S.rem.filter(function (r) { return !r.off; }).sort(function (a, b) { return a.at - b.at; });
  var html = '<div class="section-title">Avisar Antes do Jogo</div><div class="row">' + REM_MINS.map(function (m) { return '<button class="f chip gmin' + (S.cfg.remMin === m ? ' active' : '') + '" data-min="' + m + '">' + m + ' min</button>'; }).join('') + '</div>';
  html += '<div class="section-title">Times Favoritos</div>' + (S.teams.length ? '<div class="row">' + S.teams.map(function (t) { return '<button class="f chip gfav" data-team="' + esc(t.k) + '">' + esc(t.name) + '</button>'; }).join('') + '</div><p class="muted">OK Remove o Time. Jogos Deles Entram Sozinhos nos Lembretes.</p>' : '<p class="muted">Nenhum Ainda. Escolha um Jogo e Toque em "Lembrar Sempre de…".</p>');
  html += '<div class="section-title">Lembretes</div>' + (list.length ? '<div class="games">' + list.map(function (r) { return gameHTML(findGame(r.id)); }).join('') + '</div>' : '<p class="muted">Nenhum. Escolha um Jogo que Ainda Vai Começar e Aperte OK.</p>');
  paint(w, html);
  setText('#gamesInfo', '');
}

function renderFavorites() {
  function uniq(keys) { var seen = [], out = []; keys.forEach(function (k) { var i = S.byKey[k]; if (i && !i.adult && seen.indexOf(i) < 0) { seen.push(i); out.push(i); } }); return out; }
  var favs = uniq(S.favs), later = uniq(S.later);
  var html = '<div class="scroll" id="gridWrap">', idx = 0;
  var live = favs.filter(function (i) { return i.kind === 'live'; }), vod = favs.filter(function (i) { return i.kind !== 'live'; });
  if (later.length) { html += '<div class="section-title">Assistir Depois</div><div class="posters">'; later.forEach(function (i) { html += posterHTML(i, idx++); }); html += '</div>'; }
  if (live.length) { html += '<div class="section-title">Canais Favoritos</div><div class="channels">'; live.forEach(function (i) { html += chHTML(i, idx++); }); html += '</div>'; }
  if (vod.length) { html += '<div class="section-title">Filmes e Séries Favoritos</div><div class="posters">'; vod.forEach(function (i) { html += posterHTML(i, idx++); }); html += '</div>'; }
  if (!idx) html += '<div class="empty">Nada Salvo Ainda.<br>Botão Vermelho do Controle: Favoritar. Botão Verde: Assistir Depois.</div>';
  paint($('#content'), html + '</div>');
}

var searchT;
function renderSearch() {
  $('#content').innerHTML = '<div class="searchbar"><input id="q" class="f inp" readonly type="text" value="' + esc(S.lastSearch || '') + '" placeholder="Digite o Nome do Canal, Filme ou Série…" autocomplete="off"></div>' +
    '<div class="scroll" id="gridWrap" style="height:calc(100% - 110px)"><div class="empty">Busca Sem Acento e Sem Diferenciar Maiúsculas: "sao paulo" Acha "São Paulo".</div></div>';
  var q = $('#q');
  q.addEventListener('input', function () { clearTimeout(searchT); searchT = setTimeout(function () { doSearch(q.value); }, 350); });
  if (S.lastSearch) doSearch(S.lastSearch);
  setTimeout(function () { if (document.activeElement === document.body) q.focus(); }, 50); // readonly: the keyboard only opens on OK
}
function doSearch(text) {
  var wrap = $('#gridWrap'), terms = norm(text).split(' ').filter(Boolean);
  S.lastSearch = text;
  if (!terms.length || norm(text).length < 2) { wrap.innerHTML = ''; return; }
  function match(it) { var n = it._n || (it._n = norm(it.name)); for (var i = 0; i < terms.length; i++) if (n.indexOf(terms[i]) < 0) return false; return true; }
  function score(it) { return it._n.indexOf(terms[0]) === 0 ? 0 : 1; }
  function find(list) { return list.filter(noAdult).filter(match).sort(function (a, b) { return score(a) - score(b) || a.name.length - b.name.length; }).slice(0, 120); }
  var live = find(S.live), mov = find(S.movies), ser = find(S.series), html = '', idx = 0;
  if (live.length) { html += '<div class="section-title">Canais (' + live.length + ')</div><div class="channels">'; live.forEach(function (i) { html += chHTML(i, idx++); }); html += '</div>'; }
  if (mov.length) { html += '<div class="section-title">Filmes (' + mov.length + ')</div><div class="posters">'; mov.forEach(function (i) { html += posterHTML(i, idx++); }); html += '</div>'; }
  if (ser.length) { html += '<div class="section-title">Séries (' + ser.length + ')</div><div class="posters">'; ser.forEach(function (i) { html += posterHTML(i, idx++); }); html += '</div>'; }
  paint(wrap, html || '<div class="empty">Nada Encontrado para "' + esc(text) + '".</div>');
  // marca comum dos resultados (canais, filmes e séries): o D-pad usa para pular de uma categoria para a outra (ver move)
  $$('.ch, .poster', wrap).forEach(function (el) { el.classList.add('search-item'); });
}

/* Ajustes: sections on the left, the chosen one on the right. Moving over a section shows it, OK or right enters it */
var SET_SECS = [['lists', 'Listas'], ['channels', 'Canais'], ['library', 'Filmes e Séries'], ['av', 'Áudio e Legenda'], ['adult', 'Conteúdo Adulto'], ['keys', 'Chaves de API'], ['about', 'Sobre o App']];
function setPanel(sec) {
  var c = S.cfg;
  function seg(name, opts) { return '<div class="row seg">' + opts.map(function (o) { return '<button class="f btn' + (c[name] === o[0] ? ' on' : '') + '" data-seg="' + name + '" data-val="' + o[0] + '">' + o[1] + '</button>'; }).join('') + '</div>'; }
  function row(label, html) { return '<div class="setrow"><span class="setlabel">' + label + '</span>' + html + '</div>'; }
  // Na TV a chave nunca aparece inteira: só o estado e os 4 últimos caracteres.
  function keys(names) {
    var lista = KEY_FIELDS.filter(function (k) { return names.indexOf(k[0]) >= 0; });
    if (NATIVO) return lista.map(function (k) {
      return '<div class="setrow"><span class="setlabel">' + k[1] + '</span><span class="muted">' + esc(mascaraChave(c[k[0]])) + '</span>' +
        (c[k[0]] ? '<button class="f btn" data-apagar="' + k[0] + '">Apagar</button>' : '') + '</div>';
    }).join('') + '<div class="row"><button class="f btn primary" id="openKeysRemote">Cadastrar pelo Celular</button></div>';
    return lista.map(function (k) { return '<label>' + k[1] + (c[k[0]] ? ' · salva ✓' : ' · não informada') + '</label><input class="f inp" readonly id="k_' + k[0] + '" type="password" value="' + esc(c[k[0]]) + '" style="width:100%">'; }).join('') +
      '<div class="row"><button class="f btn" id="saveKeys">Salvar Chaves</button></div>';
  }
  if (sec === 'lists') {
    if (S.draft) return listForm(S.draft);
    var ativa = S.lists.filter(function (x) { return x.id === S.listOn; })[0], pend = sugestoesPendentes(ativa);
    return '<h2 class="settitle">Listas</h2>' + (S.lists.length ? S.lists.map(listRow).join('') : '<p class="note">Nenhuma Lista Adicionada</p>') +
      (pend.length ? '<p class="note">Há ' + pend.length + (pend.length > 1 ? ' endereços sugeridos' : ' endereço sugerido') + ' para a lista em uso. Abra a lista para decidir se usa como reserva.</p>' : '') +
      '<div class="row"><button class="f btn primary" id="openRemote">Adicionar pelo Celular</button><button class="f btn" id="newList">Digitar uma Lista</button>' + (S.lists.length ? '<button class="f btn" id="reload">Recarregar Lista</button>' : '') + '</div>';
  }
  if (sec === 'channels') return '<h2 class="settitle">Canais</h2>' +
    row('Versões do Canal', seg('quality', [['best', 'Melhor'], ['h265', 'Só H.265'], ['all', 'Mostrar Todas']])) +
    '<p class="note">Melhor Junta as Versões do Mesmo Canal e Abre Primeiro a de Melhor Qualidade: FHD H.265, FHD, Outras H.265, HD, 4K e SD. As Outras Ficam de Reserva, e no Player as Setas Escolhem a Versão. Só H.265 Esconde as Que Não São H.265 (4K Fica); sem Nenhum H.265 na Lista, Vale o Melhor. Mostrar Todas Lista Cada Versão Separada.</p>' +
    row('Formato', seg('liveFormat', [['m3u8', 'HLS'], ['ts', 'TS']]));
  if (sec === 'av') return '<h2 class="settitle">Áudio e Legenda</h2>' +
    row('Áudio Preferido', seg('prefAudio', [['pt', 'Português'], ['en', 'Inglês'], ['', 'Padrão do Vídeo']])) +
    row('Legenda Preferida', seg('prefSub', [['pt-br', 'Português'], ['en', 'Inglês']])) +
    row('Tamanho da Legenda', seg('subSize', TAMANHOS_LEGENDA)) +
    row('Cor da Legenda', seg('subColor', CORES_LEGENDA)) +
    '<p class="subprev">Assim Fica a Legenda na Tela</p>' +
    '<p class="note">No Player, Abra a Engrenagem e Escolha Legenda: Embutidas do Vídeo, Automática, Busca em Português ou Inglês, Link e Sincronia. Automática e Busca Precisam de uma Chave do Wyzie ou do OpenSubtitles (Chaves de API).</p>';
  if (sec === 'library') return '<h2 class="settitle">Filmes e Séries</h2>' +
    row('Agrupar Versões', seg('groupVod', [['on', 'Ligado'], ['off', 'Desligado']])) +
    '<p class="note">Ligado Mostra um Card por Título e Junta as Versões (Dublado, Legendado, 4K, HD). Favoritos, Assistir Depois e o Ponto em que Você Parou Valem para Todas. A Versão Principal É a Escolhida por Você, Depois a Última que Assistiu, Depois a de Melhor Imagem; Gravações de Cinema (CAM e TS) Ficam por Último. Desligado Mostra Cada Versão em um Card.</p>' +
    row('Classificação', '<button class="f btn dropbtn" id="rateSrc"><span>' + esc(rateLabel()) + '</span><i></i></button>') +
    row('Próximo Episódio', seg('nextMode', NEXT_MODES)) +
    '<p class="note">Vale Só para Séries. Episódios de Até 10 Min Só Avançam no Final Real, para Não Serem Cortados.</p>' +
    row('Histórico', '<button class="f btn" id="clearSeen">Limpar Assistidos</button>');
  if (sec === 'keys') return '<h2 class="settitle">Chaves de API</h2>' +
    '<p class="note">Cada Chave Fica Salva Só na TV. TMDB e OMDb Trazem Capas e Notas; Wyzie e OpenSubtitles Buscam Legendas. ' +
    (NATIVO ? 'Para Cadastrar ou Trocar, Use o Celular: a TV Mostra Só o Final de Cada Chave.' : 'Deixe um Campo Vazio e Salve para Apagar a Chave.') + '</p>' +
    keys(['tmdbKey', 'omdbKey', 'wyzieKey', 'osKey']);
  if (sec === 'adult') return '<h2 class="settitle">Conteúdo Adulto</h2>' +
    '<div class="row"><button class="f btn" id="adultLock">Bloqueio com Senha: ' + (c.adultLock ? 'ligado' : 'desligado') + '</button><button class="f btn" id="adultPin">Trocar Senha</button></div>';
  return '<h2 class="settitle">Sobre o App</h2>' +
    row('Versão ' + versaoExibida(), '<button type="button" class="f btn" id="checkUpdate" onclick="dispararAtualizacao(event)">Buscar Nova Versão do App</button>') +
    '<p class="note">Tudo Fica Salvo Só na TV. O App É Apenas um Player: Ele Não Fornece Canais Nem Conteúdo.</p>';
}
function renderSettings() {
  $('#content').innerHTML = '<div class="setwrap"><div class="setnav">' + SET_SECS.map(function (s) { return '<button class="f btn setsec' + (s[0] === S.setSec ? ' on' : '') + '" data-sec="' + s[0] + '">' + s[1] + '</button>'; }).join('') +
    '</div><div class="scroll setscroll"><div class="form sets" id="setMain">' + setPanel(S.setSec) + '</div></div></div>';
}
function showSec(sec) {
  if (sec === S.setSec) return;
  S.setSec = sec; S.draft = null;
  $$('.setsec').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-sec') === sec); });
  $('#setMain').innerHTML = setPanel(sec); $('.setscroll').scrollTop = 0;
}
function focusPanel() { var f = $('#setMain .f'); if (f) focusEl(f); }
/* Atualização da interface (OTA). No Android, o AtualizacaoInterfaceWorker baixa a interface nova do GitHub Pages
 * a cada 24 h, em segundo plano e só com o vídeo parado. Aqui o usuário pode pedir a verificação na hora:
 * o Android responde em window.sintoniaResultadoAtualizacao(estado, detalhe). A interface nova vale na próxima abertura. */
function versaoExibida() {
  if (!NATIVO) return '(navegador)';
  var b = window.SintoniaBridge, app = '', ifc = '';
  try { app = b.versaoApp(); } catch (e) {}
  try { ifc = b.obterVersaoInterface(); } catch (e) {}
  return (app || '?') + (ifc ? ' · Interface ' + ifc : '');
}
function checkUpdate(evento) {
  // O botão nunca deve submeter nada nem recarregar o index.html: a verificação acontece toda no Android.
  if (evento && evento.preventDefault) evento.preventDefault();
  if (!NATIVO || !window.SintoniaBridge.verificarAtualizacaoInterface) {
    console.error('Sintonia: SintoniaBridge.verificarAtualizacaoInterface não encontrada.');
    toast('Só Funciona na TV'); return;
  }
  setBusy('Buscando Nova Versão do App');
  window.SintoniaBridge.verificarAtualizacaoInterface();
}
// Chamada direta do botão (onclick="dispararAtualizacao(event)"), sem depender de listeners delegados.
// Fica em window porque o app.js inteiro roda dentro de uma função e o onclick só enxerga o escopo global.
window.dispararAtualizacao = function (evento) {
  checkUpdate(evento);
};
window.sintoniaResultadoAtualizacao = function (estado, detalhe) {
  setBusy('');
  if (estado === 'ATUALIZADA') { toast('Você Já Está na Versão Mais Nova'); return; }
  if (estado === 'ADIADA') { toast('Há um Vídeo em Reprodução: a Nova Versão Fica para Depois', 6000); return; }
  if (estado !== 'INSTALADA') { toast('Não Consegui Buscar a Nova Versão: ' + (detalhe || 'erro desconhecido'), 6000); return; }
  // recarregar a interface recarrega também a lista: quem decide é o usuário
  chooser('Nova Versão Pronta', [['depois', 'Usar na Próxima Vez que Abrir o App'], ['agora', 'Reiniciar Agora (Recarrega a Lista)']], 'depois', function (c) {
    if (c !== 'agora') { toast('A Nova Versão Entra na Próxima Abertura'); return; }
    try { sessionStorage.setItem('atl.after', JSON.stringify({ view: 'settings', spot: S.spot, cat: null, play: null, tv: false, full: false })); } catch (e) {}
    window.SintoniaBridge.reiniciarInterface();
  });
};
var KEY_FIELDS = [['tmdbKey', 'TMDB'], ['omdbKey', 'OMDb (IMDb)'], ['wyzieKey', 'Wyzie'], ['osKey', 'OpenSubtitles']];
function mascaraChave(v) { v = String(v || ''); return !v ? 'Não Informada' : v.length <= 4 ? 'Salva' : 'Salva · ••••' + v.slice(-4); }
/* grava as chaves (no Android e na memória), volta a aceitar chaves antes recusadas e redesenha os Ajustes */
function aplicarChaves(novas) {
  CHAVES_API.forEach(function (k) { if (typeof novas[k] === 'string') S.cfg[k] = novas[k].trim(); });
  var ponte = ponteChaves(); if (ponte) ponte.salvarChavesApi(JSON.stringify(novas));
  save('cfg', S.cfg);
  chaveRecusada = { tmdb: '', omdb: '' }; // chave nova ou corrigida: volta a tentar
}
/* Chamado pelo Android quando o celular salva chaves pela página do QR Code. */
window.sintoniaReceberChaves = function (json) {
  var novas = {}; try { novas = JSON.parse(json); } catch (e) { return; }
  CHAVES_API.forEach(function (k) { if (typeof novas[k] === 'string') S.cfg[k] = novas[k].trim(); });
  save('cfg', S.cfg);
  chaveRecusada = { tmdb: '', omdb: '' };
  if (!$('#remote').classList.contains('hidden')) closeRemote();
  if (S.view === 'settings') { renderSettings(); var b = $('#openKeysRemote'); if (b) b.focus(); }
  toast('Chaves de API Salvas');
};
function apagarChave(k) {
  var o = {}; o[k] = ''; aplicarChaves(o);
  renderSettings();
  var b = $$('[data-apagar]').filter(function (x) { return x.getAttribute('data-apagar') === k; })[0] || $('#openKeysRemote');
  if (b) b.focus();
  toast('Chave Apagada');
}
function saveKeys() {
  // os campos já vêm preenchidos com a chave atual: campo vazio quer dizer que o usuário apagou a chave
  var novas = {}; KEY_FIELDS.forEach(function (k) { var e = $('#k_' + k[0]); if (e) novas[k[0]] = e.value.trim(); });
  aplicarChaves(novas); toast('Chaves Salvas');
  chaveRecusada = { tmdb: '', omdb: '' }; // chave nova ou corrigida: volta a tentar
  renderSettings();
  var salvar = $('#saveKeys'); if (salvar) salvar.focus();
}
function rateOptions() {
  var o = [['auto', S.cfg.omdbKey ? 'Automática: IMDb, Depois TMDB' : 'Automática'], ['tmdb', 'TMDB']];
  if (S.cfg.omdbKey) o.splice(1, 0, ['imdb', 'IMDb']);
  return o;
}
function rateLabel() { var o = rateOptions().filter(function (x) { return x[0] === S.cfg.rateSrc; })[0]; return o ? o[1] : rateOptions()[0][1]; }
/* a dropdown that works with the remote: the options open over the screen */
function chooser(title, opts, cur, done) {
  var p = $('#pick'); lastFocus = document.activeElement; p._game = null; p._ask = null; p._choose = done;
  p.innerHTML = '<div class="pickbox"><h2>' + esc(title) + '</h2><div class="picklist">' + opts.map(function (o) { return '<button class="f pick resume' + (o[0] === cur ? ' chosen' : '') + '" data-choose="' + esc(o[0]) + '"><span class="pickname">' + esc(o[1]) + '</span></button>'; }).join('') + '</div></div>';
  p.classList.remove('hidden'); ($('.pick.chosen', p) || $('.pick', p)).focus();
}
function pickRateSrc() {
  chooser('Classificação', rateOptions(), S.cfg.rateSrc, function (v) { S.cfg.rateSrc = v; save('cfg', S.cfg); setText('#rateSrc span', rateLabel()); });
}
function listRow(l) {
  return '<div class="setrow"><button class="f btn listname" data-list="' + esc(l.id) + '" aria-label="Editar ' + esc(l.name) + '">' + esc(l.name) + '</button>' +
    (l.id === S.listOn ? '<span class="setvalue">Em Uso</span>' : '<button class="f btn" data-use="' + esc(l.id) + '">Ativar</button>') + '</div>';
}
function listForm(d) {
  function field(id, label, val, pw) { return '<label>' + label + '</label><input class="f inp" readonly id="' + id + '"' + (pw ? ' type="password"' : '') + ' value="' + esc(val) + '" style="width:100%">'; }
  function kind(v, label) { return '<button class="f btn' + (d.type === v ? ' on' : '') + '" data-ltype="' + v + '">' + label + '</button>'; }
  return '<div id="listForm"><h2 class="settitle">' + (d.id ? 'Editar Lista' : 'Nova Lista') + '</h2>' + field('l_name', 'Nome da Lista', d.name) +
    '<label>Tipo de Lista</label><div class="row seg">' + kind('xtream', 'Login Xtream') + kind('m3u', 'Link M3U') + '</div>' +
    '<div id="xtreamFields"' + (d.type === 'xtream' ? '' : ' class="hidden"') + '>' + field('l_server', 'Servidor (Ex.: http://exemplo.com:8080)', d.server) + field('l_user', 'Usuário', d.user) + field('l_pass', 'Senha', d.pass, true) + '</div>' +
    '<div id="m3uFields"' + (d.type === 'm3u' ? '' : ' class="hidden"') + '>' + field('l_m3u', 'Link da Lista M3U (Colar o Link Completo Preenche Servidor, Usuário e Senha)', d.m3u) + '</div>' +
    field('l_alt', 'Endereços de Servidor Secundários (Opcional · Separe por Vírgula · Tentados na Ordem se o Principal Falhar)', d.alt || '') +
    htmlSugestoes(d) +
    '<div class="row">' + (d.id === S.listOn ? '' : '<button class="f btn primary" id="listUse">Salvar e Usar Esta Lista</button>') + '<button class="f btn' + (d.id === S.listOn ? ' primary' : '') + '" id="listSave">Salvar</button>' +
    (d.id && d.id !== S.listOn ? '<button class="f btn" id="listDel">Excluir</button>' : '') + '<button class="f btn" id="listCancel">Cancelar</button></div></div>';
}
/* IPs sugeridos: aparecem na edição da lista e só viram reserva se a pessoa escolher */
function htmlSugestoes(d) {
  var l = d.id ? S.lists.filter(function (x) { return x.id === d.id; })[0] : null, sug = sugestoesPendentes(l || d);
  if (!sug.length) return '';
  return '<p class="note">Estes endereços apareceram nas respostas do servidor principal. Eles não entram sozinhos. Se escolher um, a TV testa o login e só então grava como reserva.</p>' +
    sug.map(function (a) {
      return '<div class="setrow"><span class="setlabel">' + esc(a) + '</span><button class="f btn" data-usar-sug="' + esc(a) + '">Usar como Reserva</button></div>';
    }).join('');
}
function openDraft(d) { if (S.view !== 'settings') go('settings'); S.setSec = 'lists'; S.draft = d; renderSettings(); focusEl($('#l_name')); }
function newDraft() { return { id: null, name: '', type: 'xtream', server: '', user: '', pass: '', m3u: '', alt: '' }; }
/* os reservas de uma lista já montada, sem o endereço que já é o principal */
function cleanAlt(list, l) {
  return list.filter(function (a) {
    if (l.type === 'xtream') return xBaseOf(a).toLowerCase() !== xBaseOf(l.server).toLowerCase();
    var soEndereco = /^https?:\/\/[^\/?#]+\/?$/i.test(a);
    return soEndereco ? a.replace(/\/+$/, '') !== originOf(l.m3u) : a.toLowerCase() !== String(l.m3u).toLowerCase();
  });
}
function closeDraft() { S.draft = null; renderSettings(); focusPanel(); }
function saveDraft(use) {
  var d = S.draft, v = function (id) { var e = $('#' + id); return e ? e.value.trim() : ''; }, l = { name: v('l_name') };
  if (!l.name) { toast('Dê um Nome à Lista'); $('#l_name').focus(); return; }
  if (d.type === 'xtream') {
    l.type = 'xtream'; l.server = v('l_server'); l.user = v('l_user'); l.pass = v('l_pass'); l.m3u = '';
    if (!l.server || !l.user) { toast('Preencha Servidor e Usuário'); return; }
    if (!/^https?:\/\//i.test(l.server)) l.server = 'http://' + l.server;
  } else {
    var p = parseLink(v('l_m3u'));
    if (!p) { toast('Link Inválido'); return; }
    Object.assign(l, { server: '', user: '', pass: '', m3u: '' }, p);
  }
  var ap = parseAlt(v('l_alt'));
  if (ap.bad.length) { toast('Endereço Secundário Inválido: ' + ap.bad[0], 5000); $('#l_alt').focus(); return; }
  if (ap.cut) toast('No Máximo ' + ALT_MAX + ' Endereços Secundários; os Últimos Foram Ignorados', 5000);
  l.alt = cleanAlt(ap.list, l).join(', ');
  var cur = d.id ? S.lists.filter(function (x) { return x.id === d.id; })[0] : null;
  // a new name changes nothing the TV loaded: only the connection data asks for a reload
  var moved = !cur || ENTRY_KEYS.some(function (k) { return (cur[k] || '') !== (l[k] || ''); });
  if (cur) Object.assign(cur, l);
  else { cur = Object.assign({ id: 'l' + Date.now() }, l); S.lists.push(cur); }
  save('lists', S.lists); S.draft = null;
  if ((use && cur.id !== S.listOn) || (moved && cur.id === S.listOn) || !S.listOn) { activateList(cur.id); return; }
  renderSettings(); focusPanel(); toast('Lista Salva');
}
function setActive(id) {
  var l = S.lists.filter(function (x) { return x.id === id; })[0];
  S.listOn = l ? id : null; save('listOn', S.listOn);
  if (l) { ENTRY_KEYS.forEach(function (k) { S.cfg[k] = l[k]; }); save('cfg', S.cfg); }
}
/* a list that doesn't load never strands the TV: the one that was working comes back */
function activateList(id) {
  var prev = S.listOn === id ? null : S.listOn, l = S.lists.filter(function (x) { return x.id === id; })[0];
  setActive(id); S.loaded = false; S.cat = {};
  setBusy('Carregando ' + l.name);
  loadAll().then(function () { setBusy(''); toast('Lista Carregada ✓'); go('home'); focusNav(); }, function (e) {
    if (!prev) { loadFailed(e); return; }
    setActive(prev); toast(l.name + ' Não Carregou: ' + e.message, 6000); reload();
  });
}
function deleteList() {
  var d = S.draft;
  chooser('Excluir ' + d.name + '?', [['n', 'Cancelar'], ['s', 'Excluir']], 'n', function (v) {
    if (v !== 's') { $('#listDel').focus(); return; }
    S.lists = S.lists.filter(function (x) { return x.id !== d.id; }); save('lists', S.lists); closeDraft(); toast('Lista Excluída');
  });
}
function reload() {
  S.loaded = false; S.cat = {};
  setBusy('Carregando Sua Lista');
  loadAll().then(function () { setBusy(''); toast('Lista Carregada ✓'); go('home'); focusNav(); }, loadFailed);
}
/* a list that fails to load keeps its data: Início explains and offers another try */
function loadFailed(e) { setBusy(''); status(''); S.loadError = e.message; go('home'); focusContent(); }
function focusNav() { ($('.nav.active') || $('.nav')).focus(); }

function greeting() { var h = new Date().getHours(); return h < 12 ? 'Bom Dia' : h < 18 ? 'Boa Tarde' : 'Boa Noite'; }
function clock() {
  if (S.view !== 'home') return;
  var d = new Date(), w = d.toLocaleDateString('pt-BR', { weekday: 'long' });
  status(w.charAt(0).toUpperCase() + w.slice(1).replace('-feira', '') + ' · ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2));
}
setInterval(clock, 20000);

function focusContent() { if (S.view === 'settings') { $('.setsec.on').focus(); return; } if (restoreSpot()) return; var f = $('#content .ch') || $('#content .grp.active') || $('#content .grp') || $('#content .poster') || $('#content .inp') || $('#content .f'); if (f) f.focus(); else focusNav(); }
function go(view) {
  stopTv();
  S.view = view;
  // the main menu only lives on Início; each section takes the whole screen
  $('#app').classList.toggle('norail', view !== 'home');
  $('#app').classList.toggle('tvview', view === 'live');
  $$('.nav').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === view); });
  $('#viewTitle').textContent = view === 'home' ? homeTitle() : TITLES[view];
  if (view === 'games') { renderGames(); status(''); return; }
  if (view !== 'settings' && !S.loaded) {
    var ativaFalha = S.lists.filter(function (x) { return x.id === S.listOn; })[0];
    $('#content').innerHTML = S.loadError ? '<div class="empty">Não Consegui Carregar Sua Lista: ' + esc(S.loadError) + '<br>Ela Continua Salva.</div><button class="f btn primary" id="reload">Tentar de Novo</button>' + htmlSugestoes(ativaFalha || {})
      : '<div class="empty">Nenhuma Lista Carregada Ainda.<br>Adicione Sua Lista pelo Celular, com Login Xtream ou Link M3U.</div><button class="f btn primary" data-go="settings">Adicionar Lista</button>';
    return;
  }
  if (S.loaded && view !== 'home') status(S.live.length + ' Canais · ' + S.movies.length + ' Filmes · ' + S.series.length + ' Séries');
  if (view === 'home') { renderHome(); clock(); }
  else if (view === 'live') renderChannels(view);
  else if (view === 'movies' || view === 'series') renderLibrary(view);
  else if (view === 'favorites') renderFavorites();
  else if (view === 'search') renderSearch();
  else if (view === 'settings') { S.setSec = 'lists'; S.draft = null; renderSettings(); }
}

/* ================= detail (movie / series) ================= */
var BOOKMARK = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg>';
var STAR = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>';
function laterLabel(key) { return BOOKMARK + (isLater(key) ? 'Na Lista' : 'Assistir Depois'); }
function favLabel(key) { return STAR + (isFav(key) ? 'Nos Favoritos' : 'Favorito'); }
/* ---- a página do título (filme ou série) ---- */
function fmtDur(secs) { var m = Math.max(1, Math.round(secs / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + 'h ' + ('0' + m % 60).slice(-2) + 'min'; }
/* duração do que a lista informa: segundos, "00:42:10" ou "42 min" */
function secsOf(info) {
  if (!info) return 0;
  if (+info.duration_secs > 0) return +info.duration_secs;
  var d = String(info.duration || ''), m = d.match(/^(\d+):(\d+)(?::(\d+))?$/);
  if (m) return m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
  m = d.match(/(\d+)\s*min/i);
  return m ? (+m[1]) * 60 : 0;
}
/* as notas (IMDb via OMDb, TMDB ou da lista) e a qualidade da versão aberta */
function qualPill(item) {
  var v = item.main || item, n = item.variants ? item.variants.length : 1;
  if (v.vlab === 'Padrão' && n < 2) return '';
  return '<span class="pill q" id="dQual">' + esc(v.vlab || '') + (n > 1 ? ' · ' + n + ' Versões' : '') + '</span>';
}
function ratingPills(item, r) {
  var h = '';
  if (r && r.imdb) h += '<span class="pill imdb">IMDb ' + r.imdb.toFixed(1) + '</span>';
  if (r && r.tmdb) h += '<span class="pill tmdb">TMDB ' + r.tmdb.toFixed(1) + '</span>';
  if (listRate(r, item)) h += '<span class="pill">Lista ' + (+item.rating).toFixed(1) + '</span>';
  if (r && r.tmdbId && !r.imdb && !r.tmdb) h += '<span class="pill">Poucos Votos</span>';
  return h + qualPill(item);
}
/* a ficha vem de duas fontes, a lista e o TMDB: vale o que chegar primeiro, sem trocar o que já está na tela */
function mergeFacts(d, item, add) {
  var f = d._facts || (d._facts = {});
  Object.keys(add).forEach(function (k) {
    var v = add[k], has = f[k] && (!Array.isArray(f[k]) || f[k].length);
    if (v && (!Array.isArray(v) || v.length) && !has) f[k] = v;
  });
  paintFacts(d, item);
}
function paintFacts(d, item) {
  if (d._item !== item) return;
  var f = d._facts || {}, serie = item.kind === 'series';
  var genre = f.genres && f.genres.length ? f.genres.slice(0, 3).join(', ') : String(f.genre || '').split(/[,\/|]/).slice(0, 3).map(function (g) { return g.trim(); }).filter(Boolean).join(', ');
  setText('#dMeta', [serie ? 'SÉRIE' : 'FILME', f.release || item.year, serie ? f.seasonsTxt : (f.dur ? fmtDur(f.dur) : ''), genre || item.catName].filter(Boolean).join(' · '));
  var cast = Array.isArray(f.cast) ? f.cast.join(', ') : String(f.cast || '').split(',').slice(0, 8).map(function (c) { return c.trim(); }).filter(Boolean).join(', ');
  var dir = String(f.director || '').split(',').map(function (c) { return c.trim(); }).filter(Boolean).join(', ');
  var line = [dir ? (serie ? 'Criação: ' : 'Direção: ') + dir : '', cast ? 'Elenco: ' + cast : ''].filter(Boolean).join('  ·  ');
  setText('#dFacts', line);
}
/* sinopse, elenco, direção e fundo do FILME, como a lista os informa (Xtream) */
function loadVodInfo(d, item, loaded) {
  if (item.kind !== 'movie' || S.cfg.type !== 'xtream') return;
  getJSON(xurl('get_vod_info', '&vod_id=' + item.id)).then(function (v) {
    var inf = (v && v.info) || {};
    if (d._item !== item) return;
    if (inf.plot) { item.plot = item.plot || inf.plot; setText('#dPlot', inf.plot); }
    if (inf.backdrop_path && inf.backdrop_path[0]) { item.backdrop = inf.backdrop_path[0]; d._art(cachedRating(item)); }
    mergeFacts(d, item, { release: String(inf.releasedate || '').slice(0, 4) || '', dur: secsOf(inf), genre: inf.genre, director: inf.director, cast: inf.cast });
  }).catch(function () {}).then(function () { if (loaded) loaded(); });
}
/* ficha do TMDB: elenco, direção, gêneros, duração, franquia e palavras-chave (para o universo). Cada título é pedido uma vez por sessão */
function getFicha(item) {
  if (item.kind === 'live' || item.adult || !S.cfg.tmdbKey) return Promise.resolve(null);
  return getRatings(item, true).then(function (r) {
    if (!r || !r.tmdbId) return null;
    var movie = item.kind === 'movie', type = movie ? 'movie' : 'tv';
    return tmdbFetch('/' + type + '/' + r.tmdbId, '&append_to_response=credits,keywords').then(function (x) {
      var cr = x.credits || {}, kw = (x.keywords && (x.keywords.keywords || x.keywords.results)) || [], names = function (l) { return l.map(function (p) { return p.name; }).filter(Boolean); };
      if (!r.genres || !r.genres.length) { r.genres = (x.genres || []).map(function (g) { return g.id; }); notesChanged(); }
      return {
        tmdbId: r.tmdbId, genres: names(x.genres || []), keywords: kw,
        runtime: movie ? x.runtime : (x.episode_run_time || [])[0],
        cast: names((cr.cast || []).slice(0, 8)),
        director: (movie ? names((cr.crew || []).filter(function (p) { return p.job === 'Director'; })) : names(x.created_by || [])).slice(0, 2).join(', '),
        collection: x.belongs_to_collection ? { id: x.belongs_to_collection.id, name: x.belongs_to_collection.name } : null
      };
    });
  }).catch(function () { return null; });
}
/* qual título do TMDB é qual título da lista: pelo tmdb_id que a lista informa, ou pelo nome + ano (ano ± 1) */
function relMatch(r) {
  var idx = S.vidx; if (!idx) return null;
  var m = idx.t[String(r.id)]; if (m) return m;
  var y = parseInt(String(r.release_date || '').slice(0, 4), 10) || 0, names = [r.title, r.original_title];
  for (var i = 0; i < names.length; i++) {
    if (!names[i]) continue;
    var b = vodBase(names[i], y ? String(y) : '', '');
    if (!b) continue;
    var hit = idx.n[b + '|' + (y || '')] || (y && (idx.n[b + '|' + (y - 1)] || idx.n[b + '|' + (y + 1)]));
    if (hit) return hit;
  }
  return null;
}
function kwName(s) { return String(s).replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }); }
/* filme com TMDB: a franquia, o universo e os parecidos que EXISTEM na lista */
function loadRelated(d, item, f) {
  var jobs = [], byDate = function (a, b) { return String(a.release_date || '9').localeCompare(String(b.release_date || '9')); };
  if (f.collection) jobs.push(tmdbFetch('/collection/' + f.collection.id).then(function (x) { return { t: 'Franquia · ' + (x.name || f.collection.name), l: (x.parts || []).slice().sort(byDate) }; }));
  var uni = (f.keywords || []).filter(function (k) { return /universe|universo/i.test(k.name); })[0];
  if (uni) jobs.push(tmdbFetch('/discover/movie', '&with_keywords=' + uni.id + '&sort_by=popularity.desc').then(function (x) { return { t: 'Universo · ' + kwName(uni.name), l: x.results || [] }; }));
  jobs.push(Promise.all([tmdbFetch('/movie/' + f.tmdbId + '/recommendations'), tmdbFetch('/movie/' + f.tmdbId + '/similar')]).then(function (xs) {
    return { t: 'Parecidos na Lista', l: (xs[0].results || []).concat(xs[1].results || []) };
  }));
  Promise.all(jobs.map(function (j) { return j.catch(function () { return null; }); })).then(function (secs) {
    if (d._item !== item) return;
    var used = [item], html = '', idx = 0;
    secs.filter(Boolean).forEach(function (s) {
      var items = [];
      s.l.forEach(function (r) { var m = relMatch(r); if (m && !m.adult && used.indexOf(m) < 0 && items.indexOf(m) < 0 && items.length < 14) items.push(m); });
      items.forEach(function (i) { used.push(i); });
      if (items.length) html += '<div class="relsec"><h3>' + esc(s.t) + '</h3><div class="relrow">' + items.map(function (i) { return posterHTML(i, idx++); }).join('') + '</div></div>';
    });
    var box = $('#dRels'); if (box && html) paint(box, html);
  });
}
function verBtn(item) { return item.variants && item.variants.length > 1 ? '<button class="f dbtn" id="dVer">Versões (' + item.variants.length + ')</button>' : ''; }
/* `stack`: títulos que ficam "por baixo" (abriu um parecido ou da franquia): Voltar volta para eles */
function openDetail(item, toEp, stack) {
  var d = $('#detail');
  if (item.grouped) pickMain(item); // a última assistida pode ter mudado desde que o card foi desenhado
  var key = item.kind + ':' + item.id, h = histFor(key), serie = item.kind === 'series';
  d._stack = stack || [];
  d.innerHTML = '<div class="dbg"><img id="dBg" alt=""></div><div class="dshade"></div><div class="dshade2"></div><div class="dhead">' +
    '<div class="dtop"><p class="eyebrow" id="dMeta">' + esc([serie ? 'SÉRIE' : 'FILME', item.year, item.catName].filter(Boolean).join(' · ')) + '</p><span class="dload" id="dLoad"><i class="spin sm"></i>Carregando Informações</span></div>' +
    '<h1>' + esc(shown(item)) + '</h1><div class="ratings" id="dRatings">' + ratingPills(item, cachedRating(item)) + '</div>' +
    '<div class="dfacts" id="dFacts"></div>' +
    '<div class="plot" id="dPlot">' + esc(item.plot || '') + '</div>' +
    '<div class="row"><button class="f bigbtn" id="dPlay">' + (serie && !h ? 'Carregando' : '▶ ' + (h ? 'Continuar' : 'Assistir')) + '</button>' +
    '<button class="f dbtn" id="dLater">' + laterLabel(key) + '</button><button class="f dbtn" id="dFav">' + favLabel(key) + '</button>' + verBtn(item) + '</div></div>' +
    (serie ? '<div class="dlower"><div class="seasons" id="dSeasons" role="tablist" aria-label="Temporadas"></div><div class="episodes scroll" id="dEps"><div class="dwait"><i class="spin sm"></i>Carregando Episódios</div></div></div>'
      : '<div class="dlower dmovie scroll" id="dRels"></div>');
  d.classList.remove('hidden'); d._item = item; d._eps = null; d._from = lastFocus; d._toEp = !!toEp; d._facts = null;
  // as notas e os detalhes da lista: o aviso fica até os dois chegarem
  var waits = 1 + (serie || S.cfg.type === 'xtream' ? 1 : 0);
  function loaded() { if (--waits <= 0 && d._item === item) { var e = $('#dLoad'); if (e) e.remove(); } }
  setTimeout(function () { var b = (d._toEp && $('#dEps .ep.current')) || $('#dPlay'); if (b) focusEl(b); }, 30);
  function art(r) {
    var bg = $('#dBg'); if (!bg || d._item !== item) return;
    // a wide picture fills the area; a vertical cover is shown whole, never stretched
    var wide = (r && r.backdrop) || item.backdrop, src = wide ? thumb(wide, 1280) : item.logo || (r && r.poster);
    bg.classList.toggle('tall', !wide);
    if (src && bg.getAttribute('src') !== src) bg.src = src;
  }
  d._art = art;
  art(cachedRating(item));
  getRatings(item).then(function (r) {
    if (!r || d._item !== item) return;
    $('#dRatings').innerHTML = ratingPills(item, r);
    if (r.overview && !$('#dPlot').textContent) $('#dPlot').textContent = r.overview;
    art(r);
  }).then(loaded, loaded);
  mergeFacts(d, item, { cast: item.cast, director: item.director, genre: item.genre });
  loadVodInfo(d, item, loaded);
  if (serie) loadEpisodes(item, loaded);
  // elenco, direção, duração e (filmes) franquia, universo e parecidos: só com a chave do TMDB, e sem atrasar o resto
  getFicha(item).then(function (f) {
    if (!f || d._item !== item) return;
    mergeFacts(d, item, { dur: f.runtime ? f.runtime * 60 : 0, genres: f.genres, director: f.director, cast: f.cast });
    if (item.kind === 'movie') loadRelated(d, item, f);
  });
}
/* trocou a versão do título: o que vem da versão (sinopse, fundo, ficha, qualidade) é atualizado */
function afterVersion(d, item) {
  var key = item.kind + ':' + item.id, h = histFor(key);
  $('#dRatings').innerHTML = ratingPills(item, cachedRating(item));
  setText('#dPlot', item.plot || (cachedRating(item) || {}).overview || '');
  d._art(cachedRating(item));
  if (item.kind === 'movie') { d._facts = null; mergeFacts(d, item, { cast: item.cast, director: item.director, genre: item.genre }); loadVodInfo(d, item); getFicha(item).then(function (f) { if (f && d._item === item) mergeFacts(d, item, { dur: f.runtime ? f.runtime * 60 : 0, genres: f.genres, director: f.director, cast: f.cast }); }); }
  if (item.kind === 'movie') setText('#dPlay', '▶ ' + (h ? 'Continuar' : 'Assistir'));
}
/* "Versões": a escolhida à mão vale sempre; "Automático" volta para última assistida e, depois, melhor imagem */
function pickVersion() {
  var d = $('#detail'), item = d._item; if (!item || !item.grouped) return;
  var rec = S.ver[item.nk], manual = rec && rec.m ? rec.k : '', cur = item.kind + ':' + item.main.id;
  var opts = item.vsBase.map(function (v) {
    var k = item.kind + ':' + v.id, notes = [];
    if (k === manual) notes.push('Escolhida'); else if (k === cur) notes.push(manual ? '' : 'Principal');
    if (v.cin) notes.push('Baixa Qualidade');
    return [k, v.vlab + (notes.filter(Boolean).length ? '  ·  ' + notes.filter(Boolean).join(' · ') : '')];
  });
  opts.push(['__auto', 'Automático (Última Assistida, Depois Melhor Imagem)']);
  chooser('Versões de ' + shown(item), opts, manual || '__auto', function (v) {
    if (v === '__auto') chooseVersion(item, null);
    else chooseVersion(item, item.vsBase.filter(function (x) { return item.kind + ':' + x.id === v; })[0]);
    afterVersion(d, item);
    toast('Versão: ' + item.vlab + (v === '__auto' ? ' (Automático)' : ''), 3000);
    var b = $('#dVer'); if (b) b.focus();
  });
}
function epTitle(t, n) { var m = String(t).match(/S\d+\s*E\d+\s*(?:[-–:]\s*(.+))?$/i); return m ? (m[1] || 'Episódio ' + n) : t; }
/* episódios de UMA versão (a lista dela) */
function epsOfVariant(v) {
  if (v._eps) return Promise.resolve(v._eps);
  var vk = 'series:' + v.id;
  var p = v.episodes ? Promise.resolve(v.episodes) : getJSON(xurl('get_series_info', '&series_id=' + v.id)).then(function (r) {
    var eps = [], inf = (r && r.info) || {};
    if (inf.plot) v.plot = v.plot || inf.plot;
    if (inf.backdrop_path && inf.backdrop_path[0]) v.backdrop = inf.backdrop_path[0];
    ['cast', 'director', 'genre'].forEach(function (k) { if (inf[k] && !v[k]) v[k] = inf[k]; });
    if (!v.release && (inf.releaseDate || inf.release_date)) v.release = String(inf.releaseDate || inf.release_date).slice(0, 4);
    Object.keys((r && r.episodes) || {}).forEach(function (s) {
      (r.episodes[s] || []).forEach(function (e) {
        eps.push({ id: e.id, title: epTitle(e.title, +e.episode_num), season: +s, num: +e.episode_num, plot: e.info && e.info.plot, img: e.info && e.info.movie_image, dur: secsOf(e.info),
          url: xbase() + '/series/' + S.cfg.user + '/' + S.cfg.pass + '/' + e.id + '.' + (e.container_extension || 'mp4') });
      });
    });
    return eps;
  });
  return p.then(function (eps) { eps.forEach(function (e) { e.vk = vk; }); v._eps = eps.slice().sort(function (a, b) { return a.season - b.season || a.num - b.num; }); return v._eps; });
}
/* série com várias versões: os episódios de todas viram uma só lista (T·E), cada um sabendo em quais versões existe (`alts`).
 * Versão que mostra ser OUTRO programa (ver sameShow) sai do título e fica gravada em vsplit para não voltar. */
function fetchEps(item) {
  if (item._eps) return Promise.resolve(item._eps);
  if (!(item.grouped && item.variants.length > 1)) return epsOfVariant(item).then(function (eps) { item._eps = eps; return eps; });
  return Promise.all(item.variants.slice().map(function (v) {
    return epsOfVariant(v).then(function (eps) { return { v: v, eps: eps }; }, function (e) { return { v: v, err: e }; });
  })).then(function (rs) {
    var ok = rs.filter(function (r) { return r.eps && r.eps.length; });
    if (!ok.length) { var bad = rs.filter(function (r) { return r.err; })[0]; if (bad) throw bad.err; item._eps = []; return item._eps; }
    var ref = ok[0], keep = [ref], odd = [];
    ok.slice(1).forEach(function (r) { if (sameShow(ref.eps, r.eps)) keep.push(r); else odd.push(r.v); });
    if (odd.length) splitVariants(item, ref.v, odd);
    var order = [], map = {};
    keep.forEach(function (r) { r.eps.forEach(function (e) { var k = e.season + 'x' + e.num, g = map[k]; if (!g) { g = map[k] = []; order.push(g); } g.push({ v: r.v, ep: e }); }); });
    var merged = order.map(function (alts) {
      var e = Object.assign({}, alts[0].ep);
      alts.forEach(function (a) { ['plot', 'img', 'dur'].forEach(function (k) { if (!e[k] && a.ep[k]) e[k] = a.ep[k]; }); });
      e.alts = alts;
      if (alts.length > 1) { var ids = alts.map(function (a) { return String(a.ep.id); }); ids.forEach(function (id) { S.epAlias[id] = ids; }); }
      return e;
    }).sort(function (a, b) { return a.season - b.season || a.num - b.num; });
    keep.forEach(function (r) { ['plot', 'backdrop', 'cast', 'director', 'genre', 'release'].forEach(function (k) { if (!item[k] && r.v[k]) item[k] = r.v[k]; }); });
    item._eps = merged;
    return merged;
  });
}
function splitVariants(item, refV, odd) {
  var sp = vodSplit(); odd.forEach(function (v) { sp['series:' + v.id] = String(refV.id); });
  rawSet('vsplit.' + listId(), sp);
  item.variants = item.variants.filter(function (v) { return odd.indexOf(v) < 0; });
  item.vsBase = item.vsBase.filter(function (v) { return odd.indexOf(v) < 0; });
  S.vodDirty = true;
}
/* o episódio que toca: o da versão principal, ou o da primeira versão que o tem */
function epPlay(item, e) {
  if (!e.alts) return e;
  var a = e.alts.filter(function (x) { return x.v === item.main; })[0] || e.alts[0];
  return a.ep;
}
function playList(item) { return (item._eps || []).map(function (e) { return epPlay(item, e); }); }
/* o episódio do histórico é este? (mesmo id, o mesmo T·E em outra versão ou o id de qualquer versão dele) */
function isCurEp(h, e) {
  if (!h || !h.ep) return false;
  if (String(h.ep.id) === String(e.id)) return true;
  return !!e.alts && (e.alts.some(function (a) { return String(a.ep.id) === String(h.ep.id); }) || (+h.ep.season === +e.season && +h.ep.num === +e.num));
}
function epSeen(e) { var p = posAny('ep:' + e.id); return !!(p && p.seen); }
function seasonList(eps) { var seasons = []; eps.forEach(function (e) { if (seasons.indexOf(e.season) < 0) seasons.push(e.season); }); return seasons; }
function paintSeasons(d) {
  var box = $('#dSeasons'); if (!box || !d._eps) return;
  var on = $('.season.on', box), cur = on ? on.getAttribute('data-s') : null, f = document.activeElement, had = f && f.classList && f.classList.contains('season') ? f.getAttribute('data-s') : null;
  box.innerHTML = seasonList(d._eps).map(function (s) {
    var l = d._eps.filter(function (e) { return e.season === s; }), all = l.every(epSeen);
    return '<button class="f season' + (String(s) === cur ? ' on' : '') + '" role="tab" aria-selected="' + (String(s) === cur) + '" data-s="' + s + '">Temporada ' + s + (all ? ' ✓' : '') + '</button>';
  }).join('') + '<span class="shint">Segure OK na Temporada para Marcar ou Desmarcar Todos</span>';
  if (had != null) { var b = $$('.season', box).filter(function (x) { return x.getAttribute('data-s') === had; })[0]; if (b) b.focus({ preventScroll: true }); }
}
function loadEpisodes(item, loaded) {
  var d = $('#detail'), key = item.kind + ':' + item.id;
  fetchEps(item).then(function (eps) {
    if (d._item !== item) return;
    if (!$('#dPlot').textContent && item.plot) $('#dPlot').textContent = item.plot;
    d._art(cachedRating(item));
    if (!eps.length) { $('#dEps').innerHTML = '<div class="empty">Sem Episódios.</div>'; return; }
    d._eps = eps;
    var seasons = seasonList(eps);
    mergeFacts(d, item, { cast: item.cast, director: item.director, genre: item.genre, release: item.release, seasonsTxt: seasons.length + (seasons.length > 1 ? ' TEMPORADAS' : ' TEMPORADA') });
    paintSeasons(d);
    var h = histFor(key), cur = null;
    eps.forEach(function (e) { if (cur == null && isCurEp(h, e)) cur = e.season; });
    if (cur == null || seasons.indexOf(cur) < 0) cur = seasons[0];
    if (h && h.ep) $('#dPlay').textContent = '▶ Continuar T' + h.ep.season + ' · E' + h.ep.num;
    else $('#dPlay').textContent = '▶ Assistir T' + eps[0].season + ' · E' + eps[0].num;
    showSeason(item, cur);
    var on = d._toEp && $('#dEps .ep.current'); if (on) focusEl(on);
  }).catch(function (e) { var w = $('#dEps'); if (w) w.innerHTML = '<div class="empty">Erro ao Carregar Episódios: ' + esc(e.message) + '</div>'; setText('#dPlay', 'Sem Episódios'); }).then(loaded);
}
function epHTML(e, i, h) {
  var p = posAny('ep:' + e.id), cur = isCurEp(h, e), badge = '', bar = '', pct;
  if (p && p.seen) { badge = '<span class="epbadge seen">Visto</span>'; bar = '<span class="epbar"><span style="width:100%"></span></span>'; }
  else if (p && p.d) { pct = p.t / p.d * 100; badge = '<span class="epbadge">' + esc(fmtLeft(p.d - p.t).replace('faltam', 'Faltam')) + '</span>'; bar = '<span class="epbar"><span style="width:' + pct + '%"></span></span>'; }
  return '<button class="f ep' + (cur ? ' current' : '') + '" data-i="' + i + '"><span class="epthumb"><img class="lz" alt="" decoding="async" data-ep="' + esc(e.id) + '"' + (e.img ? ' data-src="' + esc(thumb(e.img, 500)) + '"' : '') + '>' + bar + badge + '</span>' +
    '<span class="eptitle">E' + e.num + ' · ' + esc(e.title) + '</span><span class="epmeta">' + (e.dur ? fmtDur(e.dur) : '') + '</span><span class="epplot">' + esc(e.plot || '') + '</span></button>';
}
function showSeason(item, s) {
  var d = $('#detail'), h = histFor(item.kind + ':' + item.id), html = '';
  $$('.season').forEach(function (b) { var on = +b.getAttribute('data-s') === s; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  d._eps.forEach(function (e, i) { if (e.season === s) html += epHTML(e, i, h); });
  paint($('#dEps'), html); $('#dEps').scrollTop = 0;
  loadStills(item, s);
}
/* segurar OK na temporada: marca todos os episódios como vistos; se já estavam todos vistos, desmarca (apaga o progresso deles) */
function toggleSeason(s) {
  var d = $('#detail'), item = d._item; if (!item || !d._eps) return;
  var list = d._eps.filter(function (e) { return e.season === s; });
  if (!list.length) return;
  var all = list.every(epSeen), now = Date.now();
  list.forEach(function (e) {
    var p = posAny('ep:' + e.id), keys = posAlias('ep:' + e.id);
    keys.forEach(function (k) { if (all) delete S.pos[k]; else S.pos[k] = { t: 0, d: (p && p.d) || e.dur || 0, at: now, seen: 1 }; });
  });
  save('pos', S.pos);
  paintSeasons(d); showSeason(item, s);
  toast('Temporada ' + s + (all ? ' Desmarcada' : ' Marcada como Vista'), 3000);
}
/* episode thumbnails, synopsis and length come from TMDB when the list has none; they stay in memory for the session */
function loadStills(item, s) {
  var ck = item.id + '|' + s;
  S.stillInfo = S.stillInfo || {};
  function apply(map, info) {
    var d = $('#detail');
    $$('#dEps img[data-ep]').forEach(function (img) { var e = d._eps[+img.parentNode.parentNode.getAttribute('data-i')]; if (e && map[e.num] && !e.img) img.src = map[e.num]; });
    $$('#dEps .ep').forEach(function (b) {
      var e = d._eps[+b.getAttribute('data-i')], x = e && info && info[e.num]; if (!x) return;
      if (!e.plot && x.plot) { e.plot = x.plot; var pl = $('.epplot', b); if (pl) pl.textContent = x.plot; }
      if (!e.dur && x.dur) { e.dur = x.dur; var mt = $('.epmeta', b); if (mt) mt.textContent = fmtDur(x.dur); }
    });
  }
  if (S.stills[ck]) return apply(S.stills[ck], S.stillInfo[ck]);
  if (!S.cfg.tmdbKey) return;
  getRatings(item).then(function (r) {
    if (!r || !r.tmdbId) return null;
    return tmdbFetch('/tv/' + r.tmdbId + '/season/' + s).then(function (x) {
      var map = {}, info = {};
      (x.episodes || []).forEach(function (e) {
        if (e.still_path) map[e.episode_number] = 'https://image.tmdb.org/t/p/w500' + e.still_path;
        info[e.episode_number] = { plot: e.overview || '', dur: (e.runtime || 0) * 60 };
      });
      S.stills[ck] = map; S.stillInfo[ck] = info; if ($('#detail')._item === item) apply(map, info);
    });
  }).catch(function () {});
}
/* password pad: works with the pointer, the arrows or the remote's number keys */
function askPin(title, done, free) {
  var p = $('#pick'), keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'x'];
  if (!free && document.activeElement && document.activeElement !== document.body && !lastFocus) lastFocus = document.activeElement;
  p._game = null; p._ask = null; p._pin = { v: '', done: done, free: !!free };
  p.innerHTML = '<div class="pickbox pinbox"><h2>' + esc(title) + '</h2><p class="muted" id="pinMsg">Digite a Senha de 4 Números</p><div class="pindots" id="pinDots"></div><div class="pinpad">' + keys.map(function (k) {
    return k === 'x' ? '<button class="f pinkey" data-k="x">Cancelar</button>' : '<button class="f pinkey" data-k="' + k + '">' + (k === 'del' ? 'Apagar' : k) + '</button>';
  }).join('') + '</div></div>';
  p.classList.remove('hidden'); pinDots(); $('.pinkey', p).focus();
}
function pinOpen() { return pickOpen() && !!$('#pinDots'); }
function pinDots() { var v = $('#pick')._pin.v, h = ''; for (var i = 0; i < 4; i++) h += '<i class="' + (i < v.length ? 'on' : '') + '"></i>'; $('#pinDots').innerHTML = h; }
function pinPress(k) {
  var p = $('#pick'), st = p._pin;
  if (k === 'x') { closePick(); return; }
  if (k === 'del') st.v = st.v.slice(0, -1); else if (st.v.length < 4) st.v += k;
  pinDots();
  if (st.v.length < 4) return;
  if (st.free || st.v === S.cfg.pin) { var v = st.v; closePick(); st.done(v); return; }
  st.v = ''; pinDots(); setText('#pinMsg', 'Senha Incorreta. Tente de Novo.');
}
function toggleAdultLock(btn) {
  lastFocus = btn;
  askPin(S.cfg.adultLock ? 'Desligar o Bloqueio' : 'Ligar o Bloqueio', function () {
    S.cfg.adultLock = !S.cfg.adultLock; save('cfg', S.cfg);
    btn.textContent = 'Bloqueio com Senha: ' + (S.cfg.adultLock ? 'ligado' : 'desligado');
    toast('Bloqueio ' + (S.cfg.adultLock ? 'ligado' : 'desligado'));
  });
}
function changePin(btn) {
  lastFocus = btn;
  askPin('Senha Atual', function () {
    askPin('Nova Senha', function (a) {
      askPin('Repita a Nova Senha', function (b) {
        if (a !== b) { toast('As Senhas Não São Iguais. Nada Mudou.', 3500); return; }
        S.cfg.pin = a; save('cfg', S.cfg); toast('Senha Trocada');
      }, true);
    }, true);
  });
}
/* wiping the history asks first: there is no undo */
function askClearSeen() {
  var p = $('#pick'); lastFocus = document.activeElement; p._game = null; p._ask = null;
  p.innerHTML = '<div class="pickbox"><h2>Limpar Assistidos</h2><p class="muted">Apaga Continuar Assistindo e o Progresso. Sua Lista, Favoritos e Assistir Depois Continuam. Não Dá para Desfazer.</p>' +
    '<div class="picklist">' + [['0', 'Cancelar'], ['movie', 'Filmes'], ['series', 'Séries'], ['all', 'Ambos']].map(function (o) { return '<button class="f pick resume" data-clear="' + o[0] + '"><span class="pickname">' + o[1] + '</span></button>'; }).join('') + '</div></div>';
  p.classList.remove('hidden'); $('.pick', p).focus();
}
function clearSeen(what) {
  var movies = what !== 'series', series = what !== 'movie';
  function gone(k) { return /^movie:/.test(k) ? movies : /^(series|ep):/.test(k) ? series : false; }
  S.hist = S.hist.filter(function (h) { return !gone(h.key); });
  Object.keys(S.pos).forEach(function (k) { if (gone(k)) delete S.pos[k]; });
  save('hist', S.hist); save('pos', S.pos);
  closePick(); toast(what === 'movie' ? 'Filmes Assistidos Apagados' : what === 'series' ? 'Séries Assistidas Apagadas' : 'Assistidos Apagados');
}
/* an unfinished title asks before playing; the Continuar buttons have already answered */
function askResume(item, opts) {
  var p = $('#pick'), key = opts.ep ? 'ep:' + opts.ep.id : item.kind + ':' + item.id, s = posAny(key);
  if (!s || s.seen || !s.d || s.t <= 60 || s.t >= s.d - 120) { play(item, opts); return; }
  p._ask = { item: item, opts: opts }; p._game = null;
  p.innerHTML = '<div class="pickbox"><h2>' + esc(opts.ep ? 'T' + opts.ep.season + ' · E' + opts.ep.num + ' · ' + opts.ep.title : shown(item)) + '</h2><p class="muted">Você Parou em ' + fmtTime(s.t) + ' de ' + fmtTime(s.d) + '</p>' +
    '<div class="picklist"><button class="f pick resume" data-r="1"><span class="pickname">Continuar de Onde Parou (' + fmtTime(s.t) + ')</span></button><button class="f pick resume" data-r="0"><span class="pickname">Do Início</span></button></div></div>';
  p.classList.remove('hidden'); $('.pick', p).focus();
}
// inside the detail lastFocus follows its own buttons: the way back is the poster that opened it
function closeDetail() {
  var d = $('#detail'), f = d._from, st = d._stack || [];
  // abriu um título de dentro de outro (franquia, parecidos): Voltar volta para o de baixo
  if (st.length) { var s = st[st.length - 1]; openDetail(s.item, false, st.slice(0, -1)); d._from = s.from; return; }
  d.classList.add('hidden'); d.innerHTML = ''; d._item = null; d._eps = null; d._facts = null; d._stack = [];
  // uma série mostrou ser outro programa: os cards se refazem sem a versão que saiu
  if (S.vodDirty) { S.vodDirty = false; regroupVod(); if (S.view === 'movies' || S.view === 'series') { renderLibrary(S.view); focusContent(); return; } }
  if (f && document.body.contains(f)) { lastFocus = f; f.focus({ preventScroll: true }); } else focusContent();
}
function refreshDetail() { var d = $('#detail'); if (d._item && d._eps) { var cur = $('.season.on'); paintSeasons(d); if (cur) showSeason(d._item, +cur.getAttribute('data-s')); } }

/* ================= Adicionar lista pelo celular =================
 * No Android, o servidor HTTP (NanoHTTPD, porta 8080) roda dentro do app. O QR Code aponta para ele;
 * quando o celular envia o formulário, o Android chama window.sintoniaReceberLista(nome, url). */
function openRemote() { abrirPareamento(false); }
function openKeysRemote() { abrirPareamento(true); }
/* Tela do QR Code: lista (`chaves` falso) ou chaves de API. O mesmo token vale para as duas páginas do celular. */
function abrirPareamento(chaves) {
  var r = $('#remote');
  r._chaves = chaves;
  r.innerHTML = (chaves
    ? '<div class="rleft"><h1>Cadastre as Chaves pelo Celular</h1><ol><li><span>1</span>Aponte a Câmera do Celular para o Código</li><li><span>2</span>Cole as Chaves do TMDB, OMDb, Wyzie ou OpenSubtitles</li><li><span>3</span>Toque em Salvar. A TV Usa na Hora.</li></ol>'
    : '<div class="rleft"><h1>Adicione Sua Lista pelo Celular</h1><ol><li><span>1</span>Aponte a Câmera do Celular para o Código</li><li><span>2</span>Cole o Link M3U ou o Login que o Provedor Mandou</li><li><span>3</span>Toque em Enviar. A TV Carrega Sozinha.</li></ol>') +
    '<p class="muted">O Celular Precisa Estar no Mesmo Wi-Fi da TV.</p><p class="muted" id="rUrl"></p></div>' +
    '<div class="rright"><div id="qr" class="qr"></div><div class="rwait"><i></i><span id="rState">Ligando</span></div></div>';
  r.classList.remove('hidden');
  if (!NATIVO) { setText('#rState', 'Só Funciona na TV'); return; }
  var ponte = window.SintoniaBridge, ip = ponte.obterIpLocal();
  if (!ip) { setText('#rState', 'A TV Está Sem Rede. Conecte ao Wi-Fi.'); return; }
  if (!ponte.servidorAtivo()) { setText('#rState', 'Não Consegui Ligar o Servidor (porta ' + ponte.obterPortaServidor() + ')'); return; }
  // o token do QR Code vale só enquanto esta tela está aberta: quem não leu o QR Code não consegue enviar nada
  showQR('http://' + ip + ':' + ponte.obterPortaServidor() + '/?t=' + ponte.obterTokenPareamento() + (chaves ? '&p=chaves' : ''));
}
function showQR(url) {
  var q = qrcode(0, 'M'), n, x, y, d = '', cell = 8; q.addData(url); q.make(); n = q.getModuleCount();
  for (y = 0; y < n; y++) for (x = 0; x < n; x++) if (q.isDark(y, x)) d += 'M' + (x + 4) * cell + ' ' + (y + 4) * cell + 'h' + cell + 'v' + cell + 'h-' + cell + 'z';
  var size = (n + 8) * cell;
  $('#qr').innerHTML = '<svg viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="QR Code"><path fill="#000" d="' + d + '"/></svg>';
  setText('#rUrl', 'Ou Abra no Navegador: ' + url); setText('#rState', 'Aguardando o Celular');
}
function receiveList(l) {
  var d = newDraft();
  if (l.link) { var p = parseLink(l.link); if (!p) { toast('Link Inválido'); return; } Object.assign(d, p); }
  else if (l.server) { d.server = /^https?:\/\//i.test(l.server) ? l.server : 'http://' + l.server; d.user = l.user || ''; d.pass = l.pass || ''; }
  else return;
  // the same list sent again edits the saved one instead of repeating it
  var had = S.lists.filter(function (x) { return x.type === d.type && (d.type === 'm3u' ? x.m3u === d.m3u : x.server === d.server && x.user === d.user); })[0];
  if (had) { d.id = had.id; d.name = had.name; }
  // reservas enviadas junto (campo do celular): inválidas são ignoradas; reenviar sem elas não apaga as que a lista já tem
  var ap = parseAlt(l.alt);
  if (ap.bad.length) toast('Endereço Secundário Inválido Ignorado: ' + ap.bad[0], 5000);
  var reservas = cleanAlt(ap.list, d).join(', ');
  d.alt = reservas || (had && had.alt) || '';
  closeRemote();
  var nome = String(l.nome || '').trim();
  if (!nome) { openDraft(d); toast('Lista Recebida. Dê um Nome a Ela.', 5000); return; }
  // named on the phone: nothing left to type on the TV
  d.name = nome; if (!d.id) { d.id = 'l' + Date.now(); S.lists.push(d); } else Object.assign(had, d);
  save('lists', S.lists); activateList(d.id);
}
/* Chamado pelo Android quando o celular envia o formulário (nome e URL da lista).
 * receiveList valida o link, grava a lista no LocalStorage (save 'lists') e a ativa. */
window.sintoniaReceberLista = function (nome, url, alt) {
  receiveList({ nome: nome, link: url, alt: alt });
};
function closeRemote() {
  if (NATIVO) { try { window.SintoniaBridge.encerrarPareamento(); } catch (e) {} } // o servidor volta a recusar envios
  var chaves = $('#remote')._chaves;
  $('#remote').classList.add('hidden'); $('#remote').innerHTML = '';
  var b = chaves ? $('#openKeysRemote') : $('#openRemote'); if (b) b.focus();
}

/* ================= refresh: drop everything the app holds and load the list again ================= */
function refreshApp() {
  var live = playerShown() && P.item && P.item.kind === 'live';
  setBusy('Recarregando a Lista: Limpando o Cache');
  try { sessionStorage.setItem('atl.after', JSON.stringify({ view: S.view || 'home', spot: S.spot, cat: groupAdult(S.view, S.cat[S.view]) ? null : S.cat[S.view], play: live && !P.item.adult ? P.item.kind + ':' + P.item.id : null, tv: !!P.tv, full: playerOpen() })); } catch (e) {}
  if (playerShown()) saveProgress();
  teardown();
  var wipe = window.caches ? caches.keys().then(function (k) { return Promise.all(k.map(function (n) { return caches.delete(n); })); }) : Promise.resolve();
  wipe.catch(function () {}).then(function () { location.reload(); });
}

/* ================= player ================= */

/* ---- Vídeo nativo no Android ----
 * No Fire TV o vídeo é decodificado pelo ExoPlayer (Media3), que desenha atrás do WebView.
 * `criarVideoNativo` devolve um objeto com a mesma interface do <video> que o resto do app usa
 * (play, pause, currentTime, duration, eventos...), mas que controla o ExoPlayer pelo SintoniaBridge.
 * Os estados chegam do Android em window.sintoniaStatusVideo(status, detalhe). */
var NATIVO = !!(window.SintoniaBridge && window.SintoniaBridge.reproduzir);

function criarVideoNativo() {
  var ponte = window.SintoniaBridge, ouvintes = {}, src = '', querTocar = false, metaEnviada = false, ultimaPos = -1;
  var faixas = [], escolhida = ''; // legendas embutidas que o ExoPlayer informou, e o id da que está ligada nele
  function ligarFaixa(id) { escolhida = id; if (ponte.selecionarLegenda) ponte.selecionarLegenda(id); }
  function novaFaixa(f) {
    var t = { id: f.id, kind: 'subtitles', language: f.idioma || '', label: f.nome || '', activeCues: [], ouvintes: [],
      addEventListener: function (nome, fn) { if (nome === 'cuechange') t.ouvintes.push(fn); } };
    Object.defineProperty(t, 'mode', {
      get: function () { return escolhida === t.id ? 'hidden' : 'disabled'; },
      set: function (m) { if (m === 'disabled') { if (escolhida === t.id) ligarFaixa(''); } else if (escolhida !== t.id) ligarFaixa(t.id); }
    });
    return t;
  }
  function emitir(nome) {
    (ouvintes[nome] || []).slice().forEach(function (fn) {
      try { fn.call(v, { type: nome, target: v }); } catch (e) { console.error('Sintonia: erro no evento "' + nome + '": ' + e); }
    });
  }
  var v = {
    nativo: true,
    get textTracks() { return faixas; },
    /* Lista de faixas do conteúdo atual: [{ id, nome, idioma, ativa }]. Objetos já conhecidos são mantidos. */
    aoLegendas: function (lista) {
      if (!src) return;
      escolhida = '';
      faixas = lista.map(function (f) {
        if (f.ativa) escolhida = f.id;
        return faixas.filter(function (t) { return t.id === f.id && t.language === (f.idioma || ''); })[0] || novaFaixa(f);
      });
    },
    /* Texto que o ExoPlayer manda mostrar agora (vazio apaga). */
    aoTextoDeLegenda: function (texto) {
      faixas.forEach(function (t) {
        if (t.id !== escolhida) return;
        t.activeCues = texto ? [{ text: texto }] : [];
        t.ouvintes.forEach(function (fn) { fn(); });
      });
    },
    audioTracks: undefined,
    addEventListener: function (nome, fn) { (ouvintes[nome] = ouvintes[nome] || []).push(fn); },
    canPlayType: function () { return 'probably'; }, // o ExoPlayer toca HLS nativamente
    getAttribute: function (nome) { return nome === 'src' ? src : null; },
    removeAttribute: function (nome) { if (nome === 'src') v.parar(); },
    load: function () {},
    play: function () { querTocar = true; if (src) ponte.retomar(); return Promise.resolve(); },
    pause: function () { querTocar = false; if (src) ponte.pausar(); },
    /* Para o ExoPlayer e esquece o conteúdo atual. */
    parar: function () { src = ''; querTocar = false; metaEnviada = false; ultimaPos = -1; faixas = []; escolhida = ''; ponte.parar(); },
    /* Recebe o status enviado pelo Android: BUFFERING, PLAYING, PAUSED, ENDED ou ERROR. */
    aoStatus: function (status) {
      if (!src) return; // evento atrasado de um vídeo que já foi encerrado
      if (status === 'BUFFERING') { emitir('waiting'); return; }
      if (status === 'PLAYING' || status === 'PAUSED') {
        if (!metaEnviada) { metaEnviada = true; emitir('loadedmetadata'); }
        if (status === 'PLAYING') { querTocar = true; emitir('play'); emitir('playing'); }
        else { querTocar = false; emitir('pause'); }
        return;
      }
      if (status === 'ENDED') { querTocar = false; emitir('ended'); return; }
      if (status === 'ERROR') { querTocar = false; emitir('error'); }
    }
  };
  Object.defineProperty(v, 'src', {
    get: function () { return src; },
    set: function (url) {
      src = String(url || ''); querTocar = !!src; metaEnviada = false; ultimaPos = -1; faixas = []; escolhida = '';
      if (src) ponte.reproduzir(src); else ponte.parar();
    }
  });
  Object.defineProperty(v, 'paused', { get: function () { return !(src && querTocar); } });
  Object.defineProperty(v, 'videoWidth', { get: function () { return src ? ponte.obterLarguraVideo() : 0; } });
  Object.defineProperty(v, 'currentTime', {
    get: function () { return src ? ponte.obterPosicaoAtual() / 1000 : 0; },
    set: function (s) { if (src && isFinite(s)) ponte.buscar(Math.round(Math.max(0, s) * 1000)); }
  });
  Object.defineProperty(v, 'duration', {
    get: function () {
      if (!src) return NaN;
      var ms = ponte.obterDuracaoTotal();
      if (ms > 0) return ms / 1000;
      return metaEnviada ? Infinity : NaN; // Infinity = ao vivo; NaN = ainda não se sabe
    }
  });
  // O ExoPlayer não envia "timeupdate": a posição é consultada a cada 250 ms enquanto toca.
  setInterval(function () {
    if (!src || !querTocar || !metaEnviada) return;
    var pos = ponte.obterPosicaoAtual();
    if (pos !== ultimaPos) { ultimaPos = pos; emitir('timeupdate'); }
  }, 250);
  return v;
}

/* Chamados pelo Android: faixas de legenda embutidas do conteúdo atual e o texto a mostrar. */
window.sintoniaLegendas = function (lista) { if (NATIVO) { video.aoLegendas(lista || []); conferirEmbutida(); } };
window.sintoniaTextoLegenda = function (texto) { if (NATIVO) video.aoTextoDeLegenda(texto); };

/* Chamado pelo Android a cada mudança de estado do player. */
window.sintoniaStatusVideo = function (status, detalhe) {
  if (NATIVO) video.aoStatus(status, detalhe);
};

/* O vídeo nativo fica atrás do WebView: a interface precisa deixar um "buraco" transparente
 * onde ele deve aparecer. Em tela cheia o app por baixo é escondido; na janela pequena (mini)
 * da tela Ao Vivo o ExoPlayer é posicionado exatamente sobre o retângulo dela. */
var areaVideoAtual = '';
function sincronizarAreaVideo() {
  if (!NATIVO) return;
  var p = $('#player'), oculto = p.classList.contains('hidden'), mini = p.classList.contains('mini');
  document.documentElement.classList.toggle('video-cheio', !oculto && !mini);
  var a = [0, 0, 1, 1];
  if (!oculto && mini) {
    var r = p.getBoundingClientRect(); // a página tem tamanho fixo de 1920x1080
    a = [r.left / 1920, r.top / 1080, r.width / 1920, r.height / 1080];
  }
  var chave = a.join(',');
  if (chave === areaVideoAtual) return;
  areaVideoAtual = chave;
  window.SintoniaBridge.definirAreaVideo(a[0], a[1], a[2], a[3]);
}
if (NATIVO) {
  document.documentElement.classList.add('android');
  new MutationObserver(sincronizarAreaVideo).observe($('#player'), { attributes: true, attributeFilter: ['class'] });
  sincronizarAreaVideo();
}

var video = NATIVO ? criarVideoNativo() : $('#video'), hls = null, P = { item: null, list: null, index: 0, subs: null, subIdx: -1, subOffset: 0, posKey: null, plan: [], cur: null };
var osdT;
function showOSD(stay) {
  var p = $('#player'); p.classList.add('osd-on'); paintTime();
  if (!p.contains(document.activeElement) || document.activeElement === document.body) { var b = $('.pbtn[data-act="play"]'); b.focus(); }
  clearTimeout(osdT); if (!stay) osdT = setTimeout(hideOSD, 5000);
}
function hideOSD() { if (!$('#menu').classList.contains('hidden')) return; $('#player').classList.remove('osd-on'); document.activeElement && document.activeElement.blur(); }
function spinner(on) { $('#spinner').classList.toggle('hidden', !on); }
function nativeHls() { return !!video.canPlayType('application/vnd.apple.mpegurl'); }
function isHlsUrl(u) { return /\.m3u8(\?|$)|output=hls|\/hls(\?|$)/i.test(u); }

/* a fresh <video> for each playback: releases the TV's decoder and whatever the last stream buffered */
function destroyHls() { if (hls) { try { hls.destroy(); } catch (e) {} hls = null; } }
function teardown() {
  destroyHls(); clearTimeout(P.wd); scrubCancel();
  if (NATIVO) { video.parar(); return; } // o ExoPlayer é reaproveitado: basta parar
  try { video.pause(); video.removeAttribute('src'); video.load(); } catch (e) {}
  var v = document.createElement('video'); v.id = 'video'; v.setAttribute('playsinline', '');
  video.parentNode.replaceChild(v, video); video = v; bindVideo(v);
}
function planFor(url, label) {
  var out = [];
  if (isHlsUrl(url)) {
    if (nativeHls()) out.push({ url: url, mode: 'native', label: label });
    if (!NATIVO && window.Hls && Hls.isSupported()) out.push({ url: url, mode: 'hls', label: label }); // no Android o ExoPlayer já toca HLS
    out.push({ url: url.replace(/\.m3u8/, '.ts'), mode: 'native', label: label });
  } else out.push({ url: url, mode: 'native', label: label });
  return out;
}
function play(item, opts) {
  opts = opts || {};
  teardown();
  P.item = item; P.list = opts.list || null; P.index = opts.index || 0; P.ep = opts.ep || null;
  P.tv = !!(opts.mini || opts.tv);
  $('#player').classList.toggle('mini', !!opts.mini);
  P.posKey = item.kind === 'live' || item.adult ? null : (P.ep ? 'ep:' + P.ep.id : item.kind + ':' + item.id);
  // a versão que realmente toca (o episódio pode ser de outra versão do título): é dela a abertura marcada e as faixas escolhidas
  P.vkey = P.ep && P.ep.vk ? P.ep.vk : item.kind + ':' + item.id;
  if (item.kind !== 'live' && !item.adult) noteWatched(item, P.vkey);
  P.seek = null; P.resumed = !!opts.fromStart; P.subIdx = -1; P.cur = null; P.mediaRetry = 0; P.markStart = null; P.introDone = false; P.nextCancel = false; P.nextHold = false; P.cardAt = null; P.ended = false; P.autoSubDone = false;
  P.subsOff = false; P.embId = null; clearExtSubs(); hideCard(); $('#skipIntro').classList.add('hidden');
  restoreSub();
  P.plan = []; P.queue = null; P.curV = null;
  if (item.kind === 'live' && item.variants) {
    // aberto de um grupo 4K (ou pedido pelos Jogos), a 4K vai na frente; uma versão escolhida na fila vai antes de tudo
    var p4k = opts.prefer4k != null ? !!opts.prefer4k : (S.view === 'live' && isUhdGroup(S.cat.live)) || (S.view === 'games' && !!(G.want4k && G.want4k[item.kind + ':' + item.id]));
    P.queue = buildQueue(item, { prefer4k: p4k, first: opts.first });
    P.queue.forEach(function (v) { planFor(v.url, qLabel(v)).forEach(function (a) { a.v = v; P.plan.push(a); }); });
  } else P.plan = planFor(P.ep ? P.ep.url : item.url, '');
  paintQueue();
  setText('#osdTitle', P.ep ? shown(item) + ' · T' + P.ep.season + ' · E' + P.ep.num : shown(item));
  setText('#osdNow', item.kind === 'live' ? (item.catName || '') : (P.ep ? P.ep.title : ''));
  $('#tDur').textContent = ''; $('#tCur').textContent = ''; $('#barFill').style.width = '0';
  $('#player').classList.remove('hidden'); $('#menu').classList.add('hidden');
  setButtons();
  spinner(true); if (!opts.quiet && !opts.mini) showOSD();
  nextAttempt();
  if (item.kind === 'live') loadEPG(item);
}
function nextAttempt() {
  var a = P.plan.shift();
  clearTimeout(P.wd);
  // uma versão do canal só falhou quando todas as tentativas dela acabaram: ela vai para o fim da fila por 30 minutos
  if (P.cur && P.cur.v && (!a || a.v !== P.cur.v)) { markBad(P.cur.v); paintQueue(); }
  if (!a) { spinner(false); toast('Não Foi Possível Reproduzir Este Conteúdo', 4000); return; }
  if (P.cur && P.cur.v && a.v && a.v !== P.cur.v) toast(qLabel(P.cur.v) + ' Falhou, Abrindo ' + qLabel(a.v), 3500);
  P.cur = a; P.curV = a.v || null; paintQueue();
  P.wd = setTimeout(nextAttempt, 15000);
  startStream(a);
}
/* a fila de versões do canal, na barra do player: as setas escolhem a versão e OK abre */
function paintQueue() {
  var box = $('#verQ'); if (!box) return;
  var q = P.queue, live = P.item && P.item.kind === 'live';
  if (!live || !q || q.length < 2) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  var had = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-vid'), bad = badMap();
  var seen = {}, rot = q.map(function (v) { var l = qLabel(v); seen[l] = (seen[l] || 0) + 1; return seen[l] > 1 ? l + ' ' + seen[l] : l; });
  box.innerHTML = '<span class="vlabel">Versões</span>' + q.map(function (v, i) {
    var on = P.curV === v, flag = bad[v.id] ? ' bad' : '';
    return '<button type="button" class="f vchip' + (on ? ' on' : '') + flag + '" data-vid="' + esc(String(v.id)) + '" aria-label="Versão ' + (i + 1) + ': ' + esc(rot[i]) + (bad[v.id] ? ' (falhou há pouco)' : '') + '">' + esc(rot[i]) + (bad[v.id] ? ' ⚠' : '') + '</button>';
  }).join('');
  box.classList.remove('hidden');
  if (had) { var again = $$('.vchip', box).filter(function (b) { return b.getAttribute('data-vid') === had; })[0]; if (again) again.focus(); }
}
/* OK numa versão da fila: ela abre primeiro e as outras seguem como reserva */
function openVersion(vid) {
  var item = P.item; if (!item || !item.variants) return;
  var mini = $('#player').classList.contains('mini');
  play(item, { list: P.list, index: P.index, tv: P.tv, mini: mini, first: vid, prefer4k: false });
  var b = $$('.vchip').filter(function (x) { return x.getAttribute('data-vid') === String(vid); })[0]; if (b) b.focus();
}
function startStream(a) {
  destroyHls();
  video.removeAttribute('src'); video.load();
  if (a.mode === 'hls') {
    hls = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 30, renderTextTracksNatively: true });
    hls.on(Hls.Events.MANIFEST_PARSED, function () { video.play().catch(function () {}); });
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, function () { autoAudio(); setButtons(); });
    hls.on(Hls.Events.ERROR, function (ev, data) {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && P.mediaRetry++ < 1) { hls.recoverMediaError(); return; }
      destroyHls(); nextAttempt();
    });
    hls.loadSource(a.url); hls.attachMedia(video);
  } else { video.src = a.url; video.play().catch(function () {}); }
}
/* the TV's own decoder comes first; hls.js only steps in to switch audio or subtitles */
function canUpgrade() { return !NATIVO && P.cur && P.cur.mode === 'native' && isHlsUrl(P.cur.url) && !hls && window.Hls && Hls.isSupported(); }
function upgradeToHls(then) {
  P.seek = isFinite(video.duration) ? video.currentTime : null; P.resumed = false;
  P.cur = { url: P.cur.url, mode: 'hls', label: P.cur.label, v: P.cur.v };
  spinner(true); startStream(P.cur);
  closeMenu(); toast('Procurando Faixas');
  if (then) setTimeout(then, 2500);
}

function bindVideo(v) {
  v.addEventListener('playing', function () {
    spinner(false); clearTimeout(P.wd); autoAudio();
    // H.265 the TV can't decode may play sound with no picture: try the next version
    if (P.item && P.item.kind === 'live' && v.videoWidth === 0 && P.plan.length) setTimeout(function () { if (v === video && v.videoWidth === 0) nextAttempt(); }, 2000);
  });
  v.addEventListener('play', paintPlay); v.addEventListener('pause', paintPlay);
  v.addEventListener('waiting', function () { spinner(true); });
  v.addEventListener('loadedmetadata', function () {
    autoAudio(); hookTextTracks(); setButtons(); autoTitleSub();
    if (P.resumed) return; P.resumed = true;
    var saved = P.posKey && posAny(P.posKey);
    if (P.seek != null) v.currentTime = P.seek;
    else if (saved && saved.t > 60 && saved.t < v.duration - 120) { v.currentTime = saved.t; toast('Continuando de ' + fmtTime(saved.t)); }
  });
  v.addEventListener('error', function () { if (v !== video || hls || !v.getAttribute('src')) return; nextAttempt(); });
  v.addEventListener('ended', onVideoEnded);
  v.addEventListener('timeupdate', onTime);
}
var lastPosSave = 0;
function paintTime() {
  var d = video.duration, t = video.currentTime;
  $('#tCur').textContent = fmtTime(t);
  if (isFinite(d) && d > 0) { $('#tDur').textContent = fmtTime(d); $('#barFill').style.width = (t / d * 100) + '%'; }
  else { $('#tDur').textContent = 'AO VIVO'; $('#barFill').style.width = '100%'; }
}
function onTime() {
  var d = video.duration, t = video.currentTime, vod = P.posKey && isFinite(d) && d > 0;
  if ($('#player').classList.contains('osd-on')) paintTime();
  if (vod && Date.now() - lastPosSave > 10000) { lastPosSave = Date.now(); saveProgress(); }
  renderExtSub(t);
  if (P.ep && vod) { tickIntro(t); tickNext(t, d); }
}
function saveProgress() {
  var d = video.duration, t = video.currentTime;
  if (!P.posKey || !isFinite(d) || t < 5) return;
  if (t > d * 0.95) { finish(); return; }
  savePos(P.posKey, { t: t, d: d, at: Date.now() });
  updateHist(P.item, P.ep, t, d);
}
/* the title is done: series move on to the next episode in the history, movies leave it */
function finish() {
  if (!P.posKey) return;
  var key = P.item.kind + ':' + P.item.id, n = nextEp();
  // visto vale para todas as versões do episódio; filme terminado apaga o ponto de parada de todas as versões
  if (P.ep) posSetAll(P.posKey, { t: 0, d: video.duration || 0, at: Date.now(), seen: 1 }); else posDelete(P.posKey);
  if (n) updateHist(P.item, n, 0, 0); else dropHist(key);
}
/* the series page may not be open behind the player (Continuar on Início starts the episode straight away):
 * open it then, on the episode that was playing, instead of falling back to Início */
function playerEpisodes() {
  if (!$('#detail').classList.contains('hidden')) { closePlayer(); return; }
  var item = P.item; closePlayer(); openDetail(item, true);
}
function closePlayer() {
  saveProgress();
  teardown(); clearExtSubs(); hideCard();
  $('#player').classList.add('hidden'); $('#player').classList.remove('osd-on'); $('#menu').classList.add('hidden'); $('#notice').classList.add('hidden'); $('#skipIntro').classList.add('hidden');
  if (!$('#detail').classList.contains('hidden')) {
    var at = lastFocus && lastFocus.getAttribute && lastFocus.getAttribute('data-i');
    refreshDetail();
    var again = at != null && $('.ep[data-i="' + at + '"]');
    if (again) lastFocus = again; else if (!document.body.contains(lastFocus)) lastFocus = $('#dPlay');
  } else if (S.view === 'home') { go('home'); var h = $('[data-hist], [data-go]', $('#content')); if (h) h.focus(); return; }
  if (lastFocus && document.body.contains(lastFocus)) lastFocus.focus({ preventScroll: true }); else if (S.view === 'home') focusNav(); else focusContent();
  pumpArt();
}
function zap(dir) {
  if (!P.list || P.item.kind !== 'live') return;
  var i = (P.index + dir + P.list.length) % P.list.length;
  play(P.list[i], { list: P.list, index: i, tv: P.tv });
}
function epgEmpty(msg) { var e = $('#epgList'); if (e) e.innerHTML = '<p class="muted">' + msg + '</p>'; }
function epgFor(item, limit) {
  if (S.cfg.type !== 'xtream') return Promise.resolve([]);
  var vs = (item.variants || [item]).filter(function (v) { return v.epg; }), now = Date.now() / 1000;
  vs = (vs.length ? vs : [item]).slice(0, 3);
  function tryAt(i) {
    if (i >= vs.length) return Promise.resolve([]);
    return getJSON(xurl('get_short_epg', '&stream_id=' + vs[i].id + '&limit=12')).then(function (r) {
      var l = ((r && r.epg_listings) || []).filter(function (x) { return +x.stop_timestamp > now; }).sort(function (a, b) { return a.start_timestamp - b.start_timestamp; });
      return l.length ? l.slice(0, limit) : tryAt(i + 1);
    }, function () { return tryAt(i + 1); });
  }
  return tryAt(0);
}
function loadEPG(item) {
  epgEmpty('Carregando Programação');
  if (S.cfg.type !== 'xtream') { epgEmpty('Esta Lista Não Traz Programação.'); return; }
  epgFor(item, 6).then(function (l) {
    if (P.item !== item) return;
    if (!l.length) { epgEmpty('A Lista Não Traz Programação Deste Canal.'); return; }
    var now = l[0], next = l[1];
    var hm = function (s) { var dt = new Date((+s) * 1000); return ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2); };
    $('#osdNow').textContent = 'Agora: ' + b64(now.title) + ' (' + hm(now.start_timestamp) + '–' + hm(now.stop_timestamp) + ')' + (next ? '   ·   Depois: ' + b64(next.title) : '');
    var e = $('#epgList');
    if (e) e.innerHTML = l.map(function (x, i) { return '<div class="epgrow' + (i ? '' : ' now') + '"><span>' + hm(x.start_timestamp) + '</span><b>' + esc(b64(x.title)) + '</b>' + (i ? '' : '<i>AGORA</i>') + '</div>'; }).join('');
  }).catch(function () { if (P.item === item) epgEmpty('Não Consegui Carregar a Programação.'); });
}

/* ---- next episode card + new season notice ---- */
/* Modo escolhido nos Ajustes (S.cfg.nextMode):
 *   off = não avança sozinho · ask = pergunta antes de avançar · 10 / 30 / 60 = avança nos últimos N segundos */
var NEXT_MODES = [['off', 'Desativado'], ['ask', 'Perguntar'], ['10', 'Últimos 10 s'], ['30', 'Últimos 30 s'], ['60', 'Último 1 min']];
var NEXT_SHORT_DUR = 600; // episódio de até 10 min é "curto": não recebe o corte antecipado das séries longas
var NEXT_SHORT_TAIL = 10; // num episódio curto o cartão só aparece nos últimos 10 s (e a contagem vai até o fim real)
var NEXT_SHORT_MIN = 30;  // abaixo de 30 s não há cartão: o episódio toca inteiro e avança no fim
var NEXT_ASK_TAIL = 30;   // no modo "Perguntar" (episódio longo) a pergunta aparece nos últimos 30 s
var NEXT_COUNT_MAX = 10;  // contagem regressiva do cartão em episódio longo (nos modos de segundos), em s
function nextMode() { var m = String(S.cfg.nextMode); return NEXT_MODES.some(function (o) { return o[0] === m; }) ? m : '30'; }
/* Janela final (em segundos) em que o cartão do próximo episódio aparece, ou 0 = só no fim real do episódio.
 * REGRA POR DURAÇÃO (d, em segundos):
 *   d > 10 min  -> janela escolhida (10 / 30 / 60 s; "Perguntar" = 30 s); o cartão avança com a contagem de NEXT_COUNT_MAX.
 *   d <= 10 min -> episódio curto: sem corte antecipado. Janela fixa de 10 s (a pergunta, no modo "Perguntar"),
 *                  e o avanço automático só acontece no fim real. Com d < 30 s nem o cartão aparece.
 *   modo "Desativado" -> nunca há janela, em nenhuma duração. */
function isShortEp(d) { return d <= NEXT_SHORT_DUR; }
function nextWindow(d) {
  var m = nextMode(); if (m === 'off') return 0;
  if (isShortEp(d)) return d >= NEXT_SHORT_MIN ? NEXT_SHORT_TAIL : 0;
  return m === 'ask' ? NEXT_ASK_TAIL : +m;
}
function nextEp() { return P.ep && P.list && P.list[P.index + 1] || null; }
function hideCard() { $('#nextCard').classList.add('hidden'); P.cardAt = null; }
function cardOpen() { return !$('#nextCard').classList.contains('hidden'); }
/* Mostra o cartão (miniatura, título e dicas). `t` é a posição atual, base da contagem regressiva. */
function showNextCard(n, t) {
  if (P.cardAt != null) return;
  P.cardAt = t; P.cardShownAt = Date.now();
  var map = S.stills[P.item.id + '|' + n.season], th = $('#nextThumb'), ask = nextMode() === 'ask';
  if (map && map[n.num]) th.src = map[n.num]; else th.removeAttribute('src');
  setText('#nextTitle', 'T' + n.season + ' · E' + n.num + ' · ' + n.title);
  setText('#nextHint', ask ? 'OK: Próximo Episódio · Voltar: Continuar Assistindo' : 'OK: Assistir Agora · Voltar: Cancelar');
  setText('#nextCount', ask ? 'Ir para o Próximo Episódio?' : '');
  $('#nextCard').classList.remove('hidden');
}
function tickNext(t, d) {
  var n = nextEp(), w = nextWindow(d);
  if (!n || !w) return;
  if (d - t > w) { if (P.cardAt != null) hideCard(); P.nextCancel = false; P.nextHold = false; return; }
  if (P.nextCancel) return;
  showNextCard(n, t);
  if (nextMode() === 'ask') return; // pergunta: só OK avança; sem OK o episódio toca até o fim
  if (P.nextHold) return; // the viewer touched the remote: only OK or the episode's end moves on
  // episódio longo: conta metade da janela (máx. 10 s) e avança; curto: a contagem vai até o fim real (quem avança é o 'ended')
  var left = Math.ceil((isShortEp(d) ? w : Math.min(NEXT_COUNT_MAX, Math.ceil(w / 2))) - (t - P.cardAt));
  if (left <= 0) { if (!isShortEp(d)) goNext(); return; }
  setText('#nextCount', 'Próximo Episódio em ' + left + ' s');
}
/* Voltar no cartão: continua assistindo (e o episódio não avança sozinho); se o vídeo já terminou, fecha o player. */
function cancelNext() {
  P.nextCancel = true; hideCard();
  if (P.ended) { finish(); closePlayer(); }
}
/* O vídeo chegou ao fim de verdade: segue o modo escolhido. */
function onVideoEnded() {
  P.ended = true;
  var n = nextEp(), mode = nextMode();
  if (!n || mode === 'off' || P.nextCancel) { finish(); closePlayer(); return; }
  if (mode === 'ask') { showNextCard(n, video.currentTime || 0); return; } // espera a resposta (OK ou Voltar)
  goNext();
}
function goNext() {
  var n = nextEp(); if (!n) return;
  var newSeason = n.season !== P.ep.season;
  finish();
  play(P.item, { ep: n, list: P.list, index: P.index + 1, quiet: true });
  if (newSeason) seasonNotice(n);
}
var noticeT;
function seasonNotice(ep) {
  setText('#noticeText', 'Temporada ' + ep.season + ' · Episódio ' + ep.num);
  $('#notice').classList.remove('hidden');
  clearTimeout(noticeT); noticeT = setTimeout(function () { $('#notice').classList.add('hidden'); }, 3000);
}

/* ---- skip intro: marked by hand once per series, then offered inside a time window ---- */
function introKey() { return P.vkey || P.item.kind + ':' + P.item.id; }
function markIntro() {
  if (!P.ep) return;
  var t = video.currentTime;
  if (P.markStart == null) { P.markStart = t; toast('Início Marcado em ' + fmtTime(t) + '. Aperte o amarelo no fim da abertura.', 4000); return; }
  if (t < P.markStart + 5) { toast('O Fim Precisa Vir Depois do Início'); return; }
  S.intro[introKey()] = { s: P.markStart, e: t }; save('intro', S.intro);
  toast('Abertura Salva para Esta Série'); P.markStart = null; setButtons();
}
function tickIntro(t) {
  var m = S.intro[introKey()], show = m && !P.introDone && t >= m.s - 20 && t <= m.e + 40;
  $('#skipIntro').classList.toggle('hidden', !show);
}
function skipOpen() { return !$('#skipIntro').classList.contains('hidden'); }
function skipIntro() {
  var m = S.intro[introKey()], t = video.currentTime;
  if (!m) return;
  // openings drift between episodes: past the marked end, this one started later
  video.currentTime = t < m.e - 5 ? m.e : t + (m.e - m.s);
  P.introDone = true; $('#skipIntro').classList.add('hidden');
  if (document.activeElement === $('#skipIntro')) showOSD();
}
function setButtons() {
  var live = P.item && P.item.kind === 'live';
  $$('.pbtn[data-for="vod"]').forEach(function (b) { b.classList.toggle('hidden', live); });
  $('#seekBar').classList.toggle('f', !live); // live has no position to move to: the arrows skip the bar
  paintPlay();
}
function paintPlay() {
  var b = $('.pbtn[data-act="play"]'), name = video.paused ? 'Continuar' : 'Pausar';
  b.setAttribute('aria-label', name); b.title = name;
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + (video.paused ? 'M7 5l13 7-13 7z' : 'M6 5h4v14H6zM14 5h4v14h-4z') + '"/></svg>';
}
/* the bar stays short: everything else lives behind the gear */
function gearMenu(at) {
  var key = introKey(), live = P.item.kind === 'live', a = audioList().filter(function (x) { return x.on; })[0];
  function toggle(fn, i) { return function () { fn(key); gearMenu(i); }; }
  var opts = [{ name: 'Áudio: ' + (a ? a.name.split(' — ')[0] : 'Padrão'), fn: audioMenu }, { name: 'Legenda: ' + (P.subIdx === -1 ? 'Desligada' : 'Ligada'), fn: subsMenu }];
  opts.push({ name: isFav(key) ? 'Tirar dos Favoritos' : 'Favorito', fn: toggle(toggleFav, 2) });
  if (!live) opts.push({ name: isLater(key) ? 'Tirar de Assistir Depois' : 'Assistir Depois', fn: toggle(toggleLater, 3) });
  if (P.ep) opts.push({ name: 'Episódios', fn: playerEpisodes });
  if (live) opts.push({ name: 'Recarregar Lista', fn: refreshApp });
  menu('Opções', opts);
  var b = at != null && $('#menu .opt[data-i="' + at + '"]'); if (b) b.focus();
}

/* ---- language labels ---- */
var LANGS = { pt: 'Português', por: 'Português', pob: 'Português (BR)', 'pt-br': 'Português (BR)', ptbr: 'Português (BR)', en: 'Inglês', eng: 'Inglês', es: 'Espanhol', spa: 'Espanhol',
  fr: 'Francês', fre: 'Francês', fra: 'Francês', it: 'Italiano', ita: 'Italiano', de: 'Alemão', ger: 'Alemão', deu: 'Alemão', ja: 'Japonês', jpn: 'Japonês' };
function langName(code, label) {
  var c = String(code || '').toLowerCase(); var n = LANGS[c] || LANGS[c.split('-')[0]];
  if (label && n && norm(label) !== norm(n)) return n + ' — ' + label;
  return n || label || (code ? code.toUpperCase() : 'Faixa');
}
function isLang(code, label, want) {
  var c = norm(code) + ' ' + norm(label);
  if (want === 'pt') return /\b(pt|por|pob|pt-br|portug|dublado|brazil)/.test(c);
  if (want === 'en') return /\b(en|eng|english|ingles)/.test(c);
  return false;
}

/* ---- audio tracks (hls.js or native webOS audioTracks) ---- */
function audioList() {
  if (hls && hls.audioTracks && hls.audioTracks.length) return hls.audioTracks.map(function (t, i) { return { i: i, name: langName(t.lang, t.name), on: hls.audioTrack === i, code: t.lang, label: t.name }; });
  var at = video.audioTracks, out = [];
  if (at) for (var i = 0; i < at.length; i++) out.push({ i: i, name: langName(at[i].language, at[i].label), on: at[i].enabled, code: at[i].language, label: at[i].label });
  return out;
}
function setAudio(i) {
  if (hls && hls.audioTracks && hls.audioTracks.length) { hls.audioTrack = i; return; }
  var at = video.audioTracks; if (!at) return;
  at[i].enabled = true; // the new one first: the TV never stays a moment without any track
  for (var k = 0; k < at.length; k++) if (k !== i) at[k].enabled = false;
}
function autoAudio() {
  var saved = P.posKey && S.trk[introKey()] && S.trk[introKey()].audio, list = audioList(), want = S.cfg.prefAudio, i;
  if (list.length < 2) return;
  // the title's own choice wins; it is matched by language because track order changes between files
  if (saved) for (i = 0; i < list.length; i++) if (String(list[i].code) === saved) { if (!list[i].on) setAudio(list[i].i); return; }
  if (!want) return;
  for (i = 0; i < list.length; i++) if (isLang(list[i].code, list[i].label, want)) { if (!list[i].on) setAudio(list[i].i); return; }
}

/* ---- subtitles: embedded tracks + external (SRT/VTT, OpenSubtitles) all drawn in our own large overlay ---- */
function textTrackList() {
  var out = [], tt = video.textTracks;
  for (var i = 0; i < tt.length; i++) if (/subtitles|captions/.test(tt[i].kind) || !tt[i].kind) out.push({ i: i, t: tt[i], name: langName(tt[i].language, tt[i].label) });
  return out;
}
function hookTextTracks() {
  var tt = video.textTracks;
  for (var i = 0; i < tt.length; i++) {
    if (tt[i]._hooked) continue; tt[i]._hooked = true;
    (function (track) {
      track.addEventListener('cuechange', function () {
        if (P.subIdx === -1 || P.subs || track.mode !== 'hidden') return;
        var c = track.activeCues, txt = [];
        for (var j = 0; c && j < c.length; j++) txt.push(c[j].text);
        $('#subOverlay')._h = null;
        $('#subOverlay').innerHTML = txt.map(function (s) { return esc(s.replace(/<[^>]+>/g, '')).replace(/\n/g, '<br>'); }).join('<br>');
      });
    })(tt[i]);
  }
}
/* o que vale para o título: legenda online/externa ('sub'), faixa embutida ('emb') ou desligada ('off') */
function lembrarFonte(k, v) { ['sub', 'emb', 'off'].forEach(function (n) { setTrk(n, n === k ? v : null); }); }
function esquecerExterna() { if (P.posKey && S.subs.last[P.posKey]) { delete S.subs.last[P.posKey]; saveSubs(); } }
function embeddedList() {
  if (hls && hls.subtitleTracks && hls.subtitleTracks.length) return hls.subtitleTracks.map(function (t, i) { return { i: i, id: String(i), lang: t.lang || '', name: langName(t.lang, t.name) }; });
  return textTrackList().map(function (t) { return { i: t.i, id: String(t.t.id || t.i), lang: t.t.language || '', name: t.name }; });
}
/* `auto`: foi o app que ligou (lembrança do título ou padrão do vídeo), então não grava escolha nenhuma */
function selectEmbeddedSub(i, auto) {
  var alvo = embeddedList().filter(function (x) { return x.i === i; })[0];
  clearExtSubs(); var tt = video.textTracks;
  P.subIdx = i; P.subsOff = false; P.embId = alvo ? alvo.id : null;
  if (!auto) { esquecerExterna(); lembrarFonte('emb', (alvo && alvo.lang) || '?'); }
  if (hls && hls.subtitleTracks && hls.subtitleTracks.length) {
    // hls.js creates matching textTracks; select by index in hls list
    hls.subtitleTrack = i; hls.subtitleDisplay = false;
    setTimeout(hookTextTracks, 300);
  } else {
    hookTextTracks();
    for (var k = 0; k < tt.length; k++) if (k !== i) tt[k].mode = 'disabled';
    if (tt[i]) tt[i].mode = 'hidden';
  }
}
/* a lista de faixas chegou (ou mudou): mantém o que o usuário quer ver, sem desenhar duas legendas ao mesmo tempo */
function conferirEmbutida() {
  if (!P.item) return;
  var tt = video.textTracks, lista = embeddedList(), salvo = P.posKey ? S.trk[introKey()] : null, k;
  hookTextTracks();
  if (P.subs || P.subsOff || (salvo && salvo.off)) { for (k = 0; k < tt.length; k++) tt[k].mode = 'disabled'; return; }
  var quer = P.embId != null ? lista.filter(function (x) { return x.id === P.embId; })[0] : null;
  if (!quer && salvo && salvo.emb) quer = lista.filter(function (x) { return (x.lang || '?') === salvo.emb; })[0];
  if (quer) { selectEmbeddedSub(quer.i, true); return; }
  // o próprio vídeo marcou uma faixa como padrão: o menu mostra que ela está ligada
  for (k = 0; k < tt.length; k++) if (tt[k].mode === 'hidden') { P.subIdx = k; P.embId = String(tt[k].id || k); return; }
  P.subIdx = -1;
}
function subsOff() {
  esquecerExterna(); lembrarFonte('off', 1);
  clearExtSubs(); P.subIdx = -1; P.subsOff = true; P.embId = null;
  if (hls) hls.subtitleTrack = -1;
  var tt = video.textTracks; for (var k = 0; k < tt.length; k++) tt[k].mode = 'disabled';
  limparLegenda();
}
function limparLegenda() { var ov = $('#subOverlay'); ov.innerHTML = ''; ov._h = ''; }
function clearExtSubs() { P.subs = null; P.subOffset = 0; P.subRate = 1; P.subId = null; P.ancora = null; limparLegenda(); }

function parseSubs(text) {
  text = text.replace(/\r/g, '').replace(/^﻿/, '');
  var blocks = text.split(/\n\n+/), cues = [];
  var ts = function (s) { var m = s.trim().replace(',', '.').match(/(?:(\d+):)?(\d+):(\d+)\.(\d+)/); if (!m) return NaN; return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+('0.' + m[4])); };
  blocks.forEach(function (b) {
    var lines = b.split('\n'), k = 0;
    while (k < lines.length && lines[k].indexOf('-->') < 0) k++;
    if (k >= lines.length) return;
    var parts = lines[k].split('-->'), s = ts(parts[0]), e = ts(parts[1].split(' ').filter(Boolean)[0] || '');
    if (isNaN(s) || isNaN(e)) return;
    var said = lines.slice(k + 1).join('\n').replace(/<[^>]+>|\{[^}]+\}/g, '');
    if (!/store\.wyzie\.io/i.test(said)) cues.push({ s: s, e: e, t: said }); // the free plan adds an ad as the first line
  });
  return cues.sort(function (a, b) { return a.s - b.s; });
}
function useExtSubs(text, label, id) {
  var cues = parseSubs(text);
  if (!cues.length) { toast('Arquivo de Legenda Inválido'); return; }
  var tt = video.textTracks; for (var k = 0; k < tt.length; k++) tt[k].mode = 'disabled';
  if (hls) hls.subtitleTrack = -1;
  var kept = P.posKey && S.subs.last[P.posKey];
  // lines past the end of the video: made for 23,976 fps on a 25 fps file, the pace fix lines it up
  if (!kept || kept.id !== id) kept = { off: 0, rate: subEnd(cues) > video.duration + 5 ? RATE_FAST : 1 };
  P.subs = cues; P.subIdx = 'ext'; P.subOffset = kept.off; P.subRate = kept.rate; P.subLabel = label; P.subId = id || null;
  P.subsOff = false; P.embId = null; P.ancora = null;
  keepSync(); limparLegenda(); renderExtSub(video.currentTime);
  toast('Legenda Carregada: ' + label);
}
function renderExtSub(t) {
  if (!P.subs) return; t = (t - P.subOffset) * P.subRate;
  var out = [];
  for (var i = 0; i < P.subs.length; i++) { var c = P.subs[i]; if (c.s > t) break; if (c.e >= t) out.push(c.t); }
  var html = out.map(function (s) { return esc(s).replace(/\n/g, '<br>'); }).join('<br>');
  var ov = $('#subOverlay'); if (ov._h !== html) { ov.innerHTML = html; ov._h = html; }
}
// também com o vídeo pausado: avançar, voltar ou acertar a sincronia redesenha na hora
setInterval(function () { if (P.subs && playerShown()) renderExtSub(video.currentTime); }, 200);
/* legendas brasileiras costumam vir em Windows-1252: lidas como UTF-8, os acentos viram "�" */
function decodificarLegenda(buf) {
  var b = new Uint8Array(buf);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
}
function lerLegenda(r) {
  if (r.ok === false) throw new Error('HTTP ' + r.status);
  return r.arrayBuffer && window.TextDecoder ? r.arrayBuffer().then(decodificarLegenda) : r.text();
}

var OS = 'https://api.opensubtitles.com/api/v1';
function osHeaders() { return { 'Api-Key': S.cfg.osKey, 'Content-Type': 'application/json', 'User-Agent': 'Sintonia v1.0', 'X-User-Agent': 'Sintonia v1.0' }; }
/* Dois serviços, conforme as chaves cadastradas. O Wyzie dá 1000 downloads por dia e busca pelo ID do TMDB; o
 * OpenSubtitles só dá 5 no plano gratuito (buscar não gasta, baixar sim). Por isso a busca manual lista os dois, mas
 * a legenda automática silenciosa (próximos episódios) usa só o Wyzie: o OpenSubtitles só baixa a pedido. */
/* o que o usuário escolheu fica salvo com o título: uma série mantém a escolha nos próximos episódios */
function setTrk(k, v) {
  if (!P.posKey) return;
  var key = introKey(), t = S.trk[key] || (S.trk[key] = {});
  if (v == null) delete t[k]; else t[k] = v;
  save('trk', S.trk);
}
/* Busca no Wyzie pelo ID do TMDB (o do IMDb só entra se o TMDB não tiver achado o título). */
function wyzieList(lang) {
  return getRatings(P.item, true).then(function (r) {
    var id = r && (r.tmdbId || r.imdbId);
    if (!id) throw new Error('Título Não Encontrado');
    return getJSON('https://sub.wyzie.io/search?id=' + encodeURIComponent(id) + '&language=' + lang.slice(0, 2) + '&format=srt&key=' + encodeURIComponent(S.cfg.wyzieKey) + (P.ep ? '&season=' + P.ep.season + '&episode=' + P.ep.num : ''), {});
  }).then(function (list) {
    var ep = P.ep;
    // the search also brings other episodes of the season: the release name tells them apart
    function other(x) { var m = ep && String(x.release).match(/s(\d+)e(\d+)/i); return m && (+m[1] !== ep.season || +m[2] !== ep.num); }
    return (Array.isArray(list) ? list : []).filter(function (x) { return x.url && !other(x); }).sort(function (a, b) { return wyzieBr(a) - wyzieBr(b); });
  });
}
function wyzieBr(x) { return /brazil|\bbr\b|pt-br/i.test(x.display + ' ' + x.flagUrl) ? 0 : 1; }
/* O plano gratuito do Wyzie injeta um anúncio como PRIMEIRA legenda do arquivo (ex.: "store.wyzie.io").
 * Se o primeiro bloco do SRT citar o Wyzie, ele é descartado inteiro e os blocos seguintes são renumerados.
 * Só o primeiro bloco é examinado: falas reais do filme nunca são tocadas. */
function limparAnuncioWyzie(texto) {
  var t = String(texto || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\s+/, '');
  var blocos = t.split(/\n{2,}/);
  if (!blocos.length || !/wyzie/i.test(blocos[0])) return t; // primeiro bloco limpo: nada a fazer
  blocos.shift();
  var n = 0;
  return blocos.filter(Boolean).map(function (b) {
    var linhas = b.replace(/\s+$/, '').split('\n');
    if (/^\d+$/.test(linhas[0].trim()) && linhas[1] && linhas[1].indexOf('-->') >= 0) linhas[0] = String(++n);
    return linhas.join('\n');
  }).join('\n\n') + '\n';
}
function wyzieText(x) {
  var had = S.subs.files['w' + x.id];
  if (had) return Promise.resolve(limparAnuncioWyzie(had.text)); // legendas salvas antes desta limpeza também passam por ela
  return timeoutFetch(x.url, {}, 30000).then(lerLegenda).then(limparAnuncioWyzie);
}
function subEnd(cues) { return cues.length ? cues[cues.length - 1].e : 0; }
function subBd(x) { return /blu-?ray|bd-?rip|br-?rip/i.test([x.release, x.fileName, x.origin].join(' ')); }
function srtTime(t) { var ms = Math.round(t * 1000), p = function (n, w) { return ('00' + n).slice(-w); };
  return p(Math.floor(ms / 36e5), 2) + ':' + p(Math.floor(ms / 6e4) % 60, 2) + ':' + p(Math.floor(ms / 1000) % 60, 2) + ',' + p(ms % 1000, 3); }
function toSrt(cues) { return cues.map(function (c, i) { return (i + 1) + '\n' + srtTime(c.s) + ' --> ' + srtTime(c.e) + '\n' + c.t; }).join('\n\n') + '\n'; }
/* two subtitles of one episode are split into the same lines even when worded apart: their start times give the shift.
 * Each block of 40 lines tries shifts of up to 20 s; a block with too few matches keeps the shift of the one before.
 * Moves the cues in place and returns how much of them matched, so a failed alignment can be thrown away */
function retime(cues, ref) {
  var rs = ref.map(function (c) { return c.s; }), BLOCK = 40, hits = 0, last = 0;
  function near(t) {
    var lo = 0, hi = rs.length - 1;
    while (lo < hi) { var m = (lo + hi) >> 1; if (rs[m] < t) lo = m + 1; else hi = m; }
    return Math.abs(rs[lo] - t) <= 0.25 || (lo > 0 && Math.abs(rs[lo - 1] - t) <= 0.25);
  }
  for (var i = 0; i < cues.length; i += BLOCK) {
    var part = cues.slice(i, i + BLOCK), top = 0, shift = last;
    for (var d = -200; d <= 200; d++) {
      var n = 0;
      for (var k = 0; k < part.length; k++) if (near(part[k].s + d / 10)) n++;
      // on a tie the shift closest to the last block wins
      if (n > top || (n === top && Math.abs(d / 10 - last) < Math.abs(shift - last))) { top = n; shift = d / 10; }
    }
    if (top < part.length * 0.35) shift = last; else hits += top;
    last = shift;
    part.forEach(function (c) { c.s += shift; c.e += shift; });
  }
  cues.sort(function (a, b) { return a.s - b.s; });
  return hits / (cues.length || 1);
}
/* the right subtitle ends just before the video does: credits take up to 6% of it. Brazilian ones are tried first,
 * five downloads at most; with none in that range the closest one wins, and useExtSubs fixes its pace if it runs long */
function autoSub(lang, quiet) {
  var item = P.item, ep = P.ep, d = video.duration;
  if (!isFinite(d)) { if (!quiet) toast('Aguarde o Vídeo Começar para Usar a Legenda Automática'); return; }
  if (!S.cfg.wyzieKey) { if (!quiet && S.cfg.osKey) autoOpenSubs(lang); return; }
  var vivo = quiet ? null : carregando('Procurando a Melhor Legenda');
  wyzieList(lang).then(function (list) {
    var tries = list.filter(subBd).slice(0, 3).concat(list.filter(function (x) { return !subBd(x); }).slice(0, 2)), best = null;
    if (!tries.length) throw new Error('Nenhuma Legenda');
    function gapOf(g) { return g >= -5 && g <= d * 0.06 ? 0 : Math.abs(g); }
    function next(i) {
      if (i >= tries.length) return best;
      return wyzieText(tries[i]).then(function (txt) {
        var g = gapOf(d - subEnd(parseSubs(txt)));
        if (!best || g < best.g) best = { x: tries[i], txt: txt, g: g };
        return g === 0 ? best : next(i + 1);
      }, function () { return next(i + 1); });
    }
    return next(0).then(function (b) {
      if (!b || lang.slice(0, 2) !== 'pt' || !wyzieBr(b.x) || !subBd(b.x)) return b;
      // the BluRay timing is right but it isn't Brazilian: the Brazilian text takes that timing
      var br = list.filter(function (x) { return !wyzieBr(x); })[0];
      if (!br) return b;
      return wyzieText(br).then(function (txt) {
        var cues = parseSubs(txt);
        if (retime(cues, parseSubs(b.txt)) < 0.35) return b;
        return { x: br, txt: toSrt(cues), g: 0, id: 'w' + br.id + 'r' + b.x.id };
      }, function () { return b; });
    });
  }).then(function (b) {
    if (!b) throw new Error('Nenhuma Legenda');
    if (P.item !== item || P.ep !== ep || (vivo && !vivo())) return; // saiu do título ou desistiu pelo Voltar
    var id = b.id || 'w' + b.x.id, label = b.x.release || b.x.display || 'online';
    S.subs.files[id] = { text: b.txt, label: label, at: Date.now() };
    lembrarFonte('sub', lang.slice(0, 2));
    useExtSubs(b.txt, label, id);
    if (!quiet) closeMenu();
    toast('Legenda Automática Carregada');
  }).catch(function (e) {
    if (!vivo || !vivo()) return;
    var opts = S.cfg.osKey ? [{ name: 'Tentar no OpenSubtitles (Usa 1 dos 5 do Dia)', fn: function () { autoOpenSubs(lang); } }] : [];
    menu('Legenda Automática: ' + e.message, opts.concat([{ name: 'Voltar', fn: subsMenu }]), subsMenu);
  });
}
function autoTitleSub() {
  var t = P.posKey && S.trk[introKey()];
  if (t && t.sub && !P.subs && !P.autoSubDone && S.cfg.wyzieKey) { P.autoSubDone = true; autoSub(t.sub, true); }
}
/* mostra "Buscando…" e devolve uma função que diz se o usuário ainda está esperando essa resposta */
function carregando(titulo) {
  menu(titulo, [{ name: 'Cancelar', fn: subsMenu }], subsMenu);
  var m = $('#menu'), seq = m._seq, item = P.item, ep = P.ep;
  return function () { return m._seq === seq && !m.classList.contains('hidden') && P.item === item && P.ep === ep; };
}
function erroDeLegenda(titulo) { menu(titulo, [{ name: 'Voltar', fn: subsMenu }], subsMenu); }
function idiomaOs(lang) { return lang.slice(0, 2) === 'en' ? 'en' : 'pt-br,pt-pt'; }
function osList(lang) {
  var ct = cleanTitle(P.item.name), q = '&query=' + encodeURIComponent(ct.title);
  if (P.ep) q += '&season_number=' + P.ep.season + '&episode_number=' + P.ep.num + '&type=episode';
  else { q += '&type=movie'; if (P.item.year || ct.year) q += '&year=' + (P.item.year || ct.year); }
  return getJSON(OS + '/subtitles?languages=' + idiomaOs(lang) + q, { headers: osHeaders() }).then(function (r) {
    return (r.data || []).filter(function (x) { return x.attributes && x.attributes.files && x.attributes.files[0]; });
  });
}
/* lista PT ou EN juntando os serviços que têm chave; um que falhe não esconde o resultado do outro */
function searchOnlineSubs(lang) {
  var wy = !!S.cfg.wyzieKey, os = !!S.cfg.osKey;
  if (!wy && !os) { erroDeLegenda('Cadastre a Chave do Wyzie ou do OpenSubtitles em Ajustes > Chaves de API'); return; }
  var vivo = carregando('Buscando Legendas'), erros = [], max = wy && os ? 8 : 14;
  function falha(nome) { return function (e) { erros.push(nome + ': ' + e.message); return []; }; }
  Promise.all([
    wy ? wyzieList(lang).then(function (l) {
      return l.slice(0, max).map(function (x) {
        return { name: 'Wyzie · ' + (S.subs.files['w' + x.id] ? 'Já Baixada · ' : '') + (wyzieBr(x) ? '' : 'BR · ') + (x.release || x.fileName || x.display), fn: function () { downloadWyzie(x); } };
      });
    }).catch(falha('Wyzie')) : [],
    os ? osList(lang).then(function (l) {
      return l.slice(0, max).map(function (x) {
        var a = x.attributes, f = a.files[0];
        return { name: 'OpenSubtitles · ' + (S.subs.files[f.file_id] ? 'Já Baixada · ' : '') + (a.language || '').toUpperCase() + ' · ' + (a.fps ? String(a.fps).replace('.', ',') + ' fps · ' : '') + (a.release || f.file_name || 'legenda'),
          fn: function () { downloadSub(f.file_id, a.release || 'online', lang); } };
      });
    }).catch(falha('OpenSubtitles')) : []
  ]).then(function (r) {
    if (!vivo()) return;
    var opts = r[0].concat(r[1]);
    if (!opts.length) { erroDeLegenda(erros.length ? 'Busca Indisponível · ' + erros.join(' · ') : 'Nenhuma Legenda Encontrada'); return; }
    var notas = erros.map(function (t) { return { note: t }; });
    if (r[1].length) notas.push({ note: 'No OpenSubtitles, Cada Download Novo Usa 1 dos 5 do Dia' });
    menu('Legendas Encontradas', notas.concat(opts), subsMenu);
  });
}
/* aplica uma legenda recém-baixada ao título que a pediu */
function aplicarLegenda(txt, label, id, lang) {
  if (!parseSubs(txt).length) { erroDeLegenda('Arquivo de Legenda Inválido'); return false; }
  S.subs.files[id] = { text: txt, label: label, at: Date.now() };
  lembrarFonte('sub', String(lang || 'pt').slice(0, 2));
  useExtSubs(txt, label, id); closeMenu();
  return true;
}
function downloadWyzie(x) {
  var vivo = carregando('Baixando Legenda');
  wyzieText(x)
    .then(function (txt) { if (vivo() && aplicarLegenda(txt, x.release || x.display || 'online', 'w' + x.id, x.language)) toast('Legenda Carregada do Wyzie'); })
    .catch(function (e) { if (vivo()) erroDeLegenda('Erro: ' + e.message); });
}
function downloadSub(fileId, label, lang, depois) {
  var had = S.subs.files[fileId];
  if (had) { if (aplicarLegenda(had.text, had.label, fileId, lang) && depois) depois(); return; }
  var vivo = carregando('Baixando Legenda'), restam = null;
  getJSON(OS + '/download', { method: 'POST', headers: osHeaders(), body: JSON.stringify({ file_id: fileId, sub_format: 'srt' }) })
    .then(function (r) { if (!r.link) throw new Error(r.message || 'limite diário atingido'); restam = r.remaining; return timeoutFetch(r.link, {}, 30000); })
    .then(lerLegenda)
    .then(function (txt) {
      if (!vivo()) { S.subs.files[fileId] = { text: txt, label: label, at: Date.now() }; saveSubs(); return; } // o download já foi gasto: fica guardada
      if (!aplicarLegenda(txt, label, fileId, lang)) return;
      if (restam != null) toast('Legenda Carregada · Restam ' + restam + ' Downloads Hoje', 4000);
      if (depois) depois();
    })
    .catch(function (e) { if (vivo()) erroDeLegenda(/HTTP 40[36]|limite/.test(e.message) ? 'Acabaram os Downloads de Hoje. As Já Baixadas Continuam Disponíveis.' : 'Erro: ' + e.message); });
}
/* automática só pelo OpenSubtitles: um único download, escolhido pelos dados da busca, e a duração é conferida depois */
function autoOpenSubs(lang) {
  var vivo = carregando('Procurando a Melhor Legenda');
  osList(lang).then(function (l) {
    if (!vivo()) return;
    if (!l.length) { erroDeLegenda('Nenhuma Legenda Encontrada'); return; }
    function nota(x) {
      var a = x.attributes;
      return (S.subs.files[a.files[0].file_id] ? 4e9 : 0) + (a.hearing_impaired ? 0 : 2e9) + (subBd({ release: a.release }) ? 1e9 : 0) + (+a.download_count || 0);
    }
    var x = l.slice().sort(function (a, b) { return nota(b) - nota(a); })[0];
    downloadSub(x.attributes.files[0].file_id, x.attributes.release || 'online', lang, function () {
      var d = video.duration, sobra = d - (subEnd(P.subs) / P.subRate + P.subOffset);
      if (isFinite(d) && (sobra < -5 || sobra > d * 0.06)) toast('A Duração Não Bate com a do Vídeo: Confira a Sincronia', 5000);
    });
  }).catch(function (e) { if (vivo()) erroDeLegenda('OpenSubtitles: ' + e.message); });
}

/* ---- player menus ---- */
/* opções: { name, fn, on, k }, { input, fn }, { note } (só texto) ou { label, row: [opções] } (botões lado a lado) */
function menu(title, opts, back) {
  var m = $('#menu'), flat = []; m._back = back || null; m._seq = (m._seq || 0) + 1;
  function botao(o) {
    flat.push(o);
    return '<button class="f opt' + (o.on ? ' on' : '') + '"' + (o.k ? ' data-k="' + o.k + '"' : '') + ' data-i="' + (flat.length - 1) + '">' + esc(o.name) + '</button>';
  }
  m.innerHTML = '<h3>' + esc(title) + '</h3>' + opts.map(function (o) {
    if (o.input) { flat.push(o); return '<input class="f inp" readonly id="menuInput" placeholder="' + esc(o.input) + '"><button class="f opt" data-i="' + (flat.length - 1) + '">Carregar</button>'; }
    if (o.note) return '<p class="mnote">' + esc(o.note) + '</p>';
    if (o.row) return (o.label ? '<p class="mnote">' + esc(o.label) + '</p>' : '') + '<div class="mrow">' + o.row.map(botao).join('') + '</div>';
    return botao(o);
  }).join('');
  m._opts = flat; m.classList.remove('hidden'); showOSD(true);
  var first = $('.opt.on', m) || $('.f', m); if (first) first.focus();
}
function focarOpcao(k) { var b = k && $('#menu .opt[data-k="' + k + '"]'); if (b) b.focus(); }
function closeMenu() { $('#menu').classList.add('hidden'); setButtons(); showOSD(); $('.pbtn[data-act="gear"]').focus(); }
// com o menu aberto a legenda chega para o lado, para o acerto de tamanho e sincronia ser visto na hora
new MutationObserver(function () { $('#player').classList.toggle('menu-open', !$('#menu').classList.contains('hidden')); }).observe($('#menu'), { attributes: true, attributeFilter: ['class'] });
function audioMenu() {
  var l = audioList();
  if (l.length < 2) {
    var one = [{ name: l.length ? l[0].name + ' (Única Faixa)' : 'Este Vídeo Tem Só uma Faixa de Áudio', on: true, fn: closeMenu }];
    if (canUpgrade()) one.push({ name: 'Procurar Mais Faixas de Áudio', fn: function () { upgradeToHls(); } });
    menu('Áudio', one, gearMenu); return;
  }
  menu('Áudio', l.map(function (a) { return { name: a.name, on: a.on, fn: function () { setAudio(a.i); if (a.code) setTrk('audio', String(a.code)); toast('Áudio: ' + a.name); closeMenu(); } }; }), gearMenu);
}
var TAMANHOS_LEGENDA = [[38, 'Pequena'], [48, 'Média'], [60, 'Grande'], [74, 'Enorme']];
function idiomaPreferido() { return S.cfg.prefSub === 'en' ? 'en' : 'pt'; }
function subsMenu(focar) {
  hookTextTracks();
  var opts = [{ name: 'Desligada', k: 'off', on: P.subIdx === -1, fn: function () { subsOff(); closeMenu(); } }];
  embeddedList().forEach(function (t) { opts.push({ name: 'Embutida: ' + t.name, on: P.subIdx === t.i, fn: function () { selectEmbeddedSub(t.i); closeMenu(); } }); });
  if (P.subs) opts.push({ name: 'Externa: ' + P.subLabel, on: true, fn: closeMenu });
  if (canUpgrade()) opts.push({ name: 'Procurar Legendas Embutidas', fn: function () { upgradeToHls(); } });
  if (P.item.kind !== 'live') {
    if (S.cfg.wyzieKey || S.cfg.osKey) opts.push({ name: 'Automática (' + (idiomaPreferido() === 'en' ? 'Inglês' : 'Português') + ')', fn: function () { autoSub(idiomaPreferido()); } });
    opts.push({ name: 'Buscar Legenda em Português', fn: function () { searchOnlineSubs('pt-br,pt-pt'); } });
    opts.push({ name: 'Buscar Legenda em Inglês', fn: function () { searchOnlineSubs('en'); } });
    opts.push({ name: 'Carregar Legenda por Link (.srt / .vtt)', fn: linkSubMenu });
  }
  if (P.subs) opts.push({ name: 'Ajustar Sincronia (' + syncLabel() + ')', fn: function () { syncMenu(); } });
  opts.push({ label: 'Tamanho da Letra', row: TAMANHOS_LEGENDA.map(function (s) {
    return { name: s[1], k: 'tam' + s[0], on: S.cfg.subSize === s[0], fn: function () { S.cfg.subSize = s[0]; save('cfg', S.cfg); applySubSize(); subsMenu('tam' + s[0]); } };
  }) });
  opts.push({ label: 'Cor da Letra', row: CORES_LEGENDA.map(function (c) {
    return { name: c[1], k: 'cor' + c[0], on: S.cfg.subColor === c[0], fn: function () { S.cfg.subColor = c[0]; save('cfg', S.cfg); applySubSize(); subsMenu('cor' + c[0]); } };
  }) });
  menu('Legenda', opts, gearMenu);
  // abre na fonte em uso, não no tamanho marcado
  var atual = $('#menu > .opt.on'); if (atual) atual.focus();
  if (typeof focar === 'string') focarOpcao(focar);
}
function linkSubMenu() {
  menu('Link da Legenda', [{ input: 'https://…/legenda.srt', fn: function () {
    var u = ($('#menuInput').value || '').trim(); if (!u) return;
    if (!/^https?:\/\/\S+$/i.test(u)) { toast('O Link Precisa Começar com http:// ou https://', 4000); return; }
    var vivo = carregando('Baixando Legenda');
    timeoutFetch(u, {}, 30000).then(lerLegenda).then(function (t) {
      if (!vivo()) return;
      var nome = u.split(/[?#]/)[0].split('/').filter(Boolean).pop() || 'link';
      if (aplicarLegenda(t, nome, 'l:' + u, idiomaPreferido())) setTrk('sub', null); // o link vale só para este vídeo
    }).catch(function (e) { if (vivo()) erroDeLegenda('Não Foi Possível Baixar o Link: ' + e.message); });
  } }, { name: 'Voltar', fn: subsMenu }], subsMenu);
}
var CORES_LEGENDA = [['white', 'Branca'], ['yellow', 'Amarela']];
/* aparência da legenda: tamanho e cor, lidos pelo CSS */
function applySubSize() {
  var estilo = document.documentElement.style;
  estilo.setProperty('--subsize', S.cfg.subSize + 'px');
  estilo.setProperty('--subcolor', S.cfg.subColor === 'yellow' ? '#ffe14d' : '#fff');
}

function playerAction(act) {
  if (act === 'play') { if (video.paused) video.play(); else video.pause(); showOSD(); }
  else if (act === 'back10') seek(-10); else if (act === 'fwd10') seek(10);
  else if (act === 'gear') gearMenu();
  else if (act === 'fav') toggleFav(P.item.kind + ':' + P.item.id);
}
function seek(s) { if (isFinite(video.duration)) { video.currentTime = Math.max(0, Math.min(video.duration - 1, video.currentTime + s)); } showOSD(); }

/* ---- fast seek: the arrows move a marker and the video jumps once, when the key is let go ---- */
var SC = { on: false, t: 0, down: 0, from: 0, last: 0, timer: null };
function scrubStep(held) { return held < 1500 ? 10 : held < 3500 ? 30 : held < 6000 ? 60 : 300; }
function scrubPaint() {
  var p = $('#player'), d = video.duration;
  $('#seekMark').style.transform = 'translateX(' + Math.round(SC.t / d * $('.bar').clientWidth) + 'px)';
  $('#seekTip').textContent = fmtTime(SC.t);
  p.classList.add('osd-on', 'scrub'); paintTime();
  clearTimeout(osdT); osdT = setTimeout(hideOSD, 5000);
}
function scrubStart() {
  var d = video.duration; if (!isFinite(d) || d <= 0) return false;
  if (!SC.on) { SC.on = true; SC.t = video.currentTime; }
  return true;
}
function scrubKey(k, dir) {
  var now = Date.now(), held = SC.down === k;
  if (!scrubStart()) { showOSD(); return; }
  if (held && now - SC.last < 250) return; // key repeat speed differs per remote: the jump size is what speeds up
  if (!held) { SC.down = k; SC.from = now; }
  SC.last = now;
  SC.t = Math.max(0, Math.min(video.duration - 1, SC.t + dir * scrubStep(now - SC.from)));
  scrubPaint();
  // the keyup may never arrive (focus changes, pointer): the jump still happens
  clearTimeout(SC.timer); SC.timer = setTimeout(scrubCommit, 1500);
}
function scrubUp() { SC.down = 0; clearTimeout(SC.timer); SC.timer = setTimeout(scrubCommit, 450); }
function scrubTo(pct) {
  if (!scrubStart()) return;
  SC.t = video.duration * pct; scrubPaint();
  clearTimeout(SC.timer); SC.timer = setTimeout(scrubCommit, 300);
}
function scrubCommit() {
  clearTimeout(SC.timer); SC.down = 0;
  if (!SC.on) return;
  SC.on = false; $('#player').classList.remove('scrub');
  video.currentTime = SC.t; paintTime();
}
function scrubCancel() { clearTimeout(SC.timer); SC.on = false; SC.down = 0; $('#player').classList.remove('scrub'); }

/* ================= spatial navigation ================= */
function scope() {
  if (playerOpen()) return !$('#menu').classList.contains('hidden') ? $('#menu') : $('#player');
  if (pickOpen()) return $('#pick');
  if (!$('#remote').classList.contains('hidden')) return $('#remote');
  if (!$('#detail').classList.contains('hidden')) return $('#detail');
  return $('#app');
}
function visible(el) { if (!el.offsetParent && el.tagName !== 'BODY') return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
/* Resultados da busca: cada categoria (canais, filmes, séries) é um contêiner irmão; devolve o primeiro item visível
 * do próximo contêiner abaixo, ou null se a categoria atual é a última. */
function primeiroDaProximaCategoria(contenedor) {
  for (var s = contenedor.nextElementSibling; s; s = s.nextElementSibling) {
    if (!s.matches('.channels, .posters')) continue; // pula os títulos de seção
    var primeiro = $$('.search-item', s).filter(visible)[0];
    if (primeiro) return primeiro;
  }
  return null;
}
function move(dir) {
  var sc = scope(), cur = document.activeElement;
  var els = $$('.f', sc).filter(visible);
  if (!els.length) return;
  // the menu may be hidden: only ever start from something on screen
  if (!cur || !sc.contains(cur) || cur === document.body || !visible(cur)) {
    if (sc.id === 'app' && S.view !== 'home') { focusContent(); return; } // lost focus goes back to the remembered item, never to the search box
    (els.filter(function (e) { return e.matches('.nav.active, .opt.on'); })[0] || els[0]).focus(); return; }
  // inside a list or grid the up and down arrows stay in it: at the end they stop on the last item
  var col = cur.closest('.chlist, .posters');
  if (col && (dir === 'down' || dir === 'up')) {
    var box = cur.getBoundingClientRect(), mine = els.filter(function (el) { return col.contains(el); });
    if (dir === 'down') {
      els = mine;
      if (col._items && col._shown < col._items.length && !mine.some(function (el) { return el.getBoundingClientRect().top >= box.bottom - 4; })) { growGrid(col); els = $$('.f', col).filter(visible); }
      // Busca: na última linha da categoria (ex.: Filmes) o foco segue para o primeiro item da próxima (ex.: Séries),
      // em vez de ficar preso; na última categoria ele para, como nas outras telas
      if (cur.classList.contains('search-item') && !els.some(function (el) { return el.getBoundingClientRect().top >= box.bottom - 4; })) {
        var seguinte = primeiroDaProximaCategoria(col);
        if (seguinte) { focusEl(seguinte); return; }
      }
    } else if (mine.some(function (el) { return el.getBoundingClientRect().bottom <= box.top + 4; })) els = mine;
  }
  // a fila de versões do player: esquerda e direita andam só entre as versões (não escapam para os botões)
  if (cur.classList.contains('vchip') && (dir === 'left' || dir === 'right')) els = els.filter(function (el) { return el.classList.contains('vchip'); });
  if (cur.closest('#menu') && (dir === 'left' || dir === 'right')) els = els.filter(function (el) { return el.parentNode === cur.parentNode && cur.parentNode.classList.contains('mrow'); });
  if (cur.classList.contains('setsec')) {
    if (dir === 'right') { focusPanel(); return; }
    if (dir === 'up' || dir === 'down') els = $$('.setsec');
  }
  var a0 = cur.getBoundingClientRect(), row = cur.classList.contains('game') && (dir === 'up' || dir === 'down');
  if (row) {
    var more = els.filter(function (el) { var q = el.getBoundingClientRect(); return el.classList.contains('game') && (dir === 'up' ? q.bottom <= a0.top + 4 : q.top >= a0.bottom - 4); });
    if (more.length) els = more;
  }
  var a = a0, ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bs = Infinity;
  els.forEach(function (el) {
    if (el === cur) return;
    var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, dx = x - ax, dy = y - ay, p, s2;
    if (dir === 'left') { if (r.right > a.left + 4) return; p = -dx; s2 = Math.abs(dy); }
    else if (dir === 'right') { if (r.left < a.right - 4) return; p = dx; s2 = Math.abs(dy); }
    else if (dir === 'up') { if (r.bottom > a.top + 4) return; p = -dy; s2 = Math.abs(dx); }
    else { if (r.top < a.bottom - 4) return; p = dy; s2 = Math.abs(dx); }
    // in Ajustes up and down go row by row, entering each row by its first button, and never leak into the sections
    if ((dir === 'up' || dir === 'down') && cur.closest('.sets')) { if (!el.closest('.sets')) return; s2 = Math.abs(r.left - a.left) * 0.1; }
    if (row) s2 *= 0.02; // leagues with fewer games: the nearest row wins, even with its cards off to one side
    var sc2 = p + s2 * 2.5; if (sc2 < bs) { bs = sc2; best = el; }
  });
  if (!best) return;
  // entering the sidebar or category list: land on the active entry
  if (!cur.classList.contains('nav') && best.classList.contains('nav')) best = $('.nav.active') || best;
  else if (!cur.classList.contains('grp') && best.classList.contains('grp') && $('.grp.active')) best = $('.grp.active');
  else if (!cur.classList.contains('setsec') && best.classList.contains('setsec')) best = $('.setsec.on');
  else if (!cur.classList.contains('vchip') && best.classList.contains('vchip')) best = $('.vchip.on') || best; // entra na fila pela versão em reprodução
  focusEl(best);
}
/* each screen and each group remembers its selected item; focusEl centers it, so the scroll comes back with it */
var SPOT_ATTRS = ['data-game', 'data-hist', 'data-go', 'data-view', 'data-gf', 'data-key', 'id'];
function rowId(x) { return x.kind ? x.kind + ':' + x.id : x.cat; }
function noteSpot(el) {
  if (!el.closest || !el.closest('#app') || el.tagName === 'INPUT') return;
  var v = S.view, lists = v === 'live' || v === 'movies' || v === 'series';
  if (!lists) {
    for (var i = 0; i < SPOT_ATTRS.length; i++) if (el.hasAttribute(SPOT_ATTRS[i])) { S.spot[v + '|'] = { a: SPOT_ATTRS[i], v: el.getAttribute(SPOT_ATTRS[i]), i: el.getAttribute('data-idx') }; return; }
    return;
  }
  if (el.closest('#libGroups')) { S.spot[v + '|pane'] = 'groups'; return; }
  if (!el.closest('#gridWrap') || S.q || S.spotOff || !el.hasAttribute('data-idx')) return;
  S.spot[v + '|pane'] = 'grid';
  S.spot[v + '|' + S.cat[v]] = { v: el.getAttribute('data-key') || el.getAttribute('data-grp'), i: +el.getAttribute('data-idx') };
}
function spotInGrid(m) {
  var grid = $('#gridWrap .chlist, #gridWrap .posters'); if (!grid || !grid._items || !grid._items.length) return null;
  var list = grid._items, i = m.i;
  // the order may have changed since: look the item up, or stay near where it was
  if (!list[i] || rowId(list[i]) !== m.v) { i = -1; for (var k = 0; k < list.length; k++) if (rowId(list[k]) === m.v) { i = k; break; } }
  if (i < 0) i = Math.min(m.i, list.length - 1);
  if (i >= grid._shown) growGrid(grid, i + 1);
  return grid.children[i];
}
function restoreSpot(view, cat) {
  view = view || S.view;
  var lists = view === 'live' || view === 'movies' || view === 'series', el = null, m;
  if (lists) {
    if (S.spot[view + '|pane'] === 'groups' && cat == null && $('#libGroups')) el = $('.grp.active');
    else { m = S.spot[view + '|' + (cat || S.cat[view])]; if (m) el = spotInGrid(m); }
  } else if ((m = S.spot[view + '|'])) {
    var same = $$('[' + m.a + ']', $('#app')).filter(function (b) { return b.getAttribute(m.a) === m.v && visible(b); });
    el = same.filter(function (b) { return b.getAttribute('data-idx') === m.i; })[0] || same[0];
  }
  if (!el) return false;
  focusEl(el);
  return true;
}
function focusEl(el) {
  el.focus({ preventScroll: true }); noteSpot(el);
  el.scrollIntoView({ block: el.classList.contains('poster') || el.classList.contains('ch') || el.classList.contains('grp') ? 'center' : 'nearest', inline: 'nearest' });
  var grid = el.parentNode;
  if (grid && grid._items && +el.getAttribute('data-idx') >= grid._shown - 18 && grid._shown < grid._items.length) growGrid(grid);
  if (el.classList.contains('poster')) ratePoster(el);
}
var rateT;
function ratePoster(el) {
  clearTimeout(rateT);
  rateT = setTimeout(function () {
    var it = S.byKey[el.getAttribute('data-key')]; if (!it || !S.cfg.tmdbKey) return;
    getRatings(it).then(function (r) { showRate(el, it, r); });
    // warm up the next few posters in the row too
    var sib = el.nextElementSibling, n = 0;
    while (sib && n++ < 5) { (function (s) { var i2 = S.byKey[s.getAttribute('data-key')]; if (i2) getRatings(i2).then(function (r) { showRate(s, i2, r); }); })(sib); sib = sib.nextElementSibling; }
  }, 500);
}

/* ================= input ================= */
var lastFocus = null;
var K = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, BACK: 461, ESC: 27, BKSP: 8, RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406, PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, FF: 417, RW: 412, STOP: 413, CHUP: 33, CHDOWN: 34 };

/* text boxes stay locked while navigating, otherwise the TV's keyboard pops up on focus; OK unlocks them */
// webOS ignores the box if it is unlocked and focused in the same moment: it needs a beat in between
// and the first keyboard after launch may not answer at all, so it gets one more try
var kbOpen = false;
var campoSeq = 0;
/* No Android o teclado vem de um diálogo nativo (MainActivity.abrirTeclado): o campo do WebView não abre o teclado do
 * Fire TV de forma confiável. Os campos continuam readonly na navegação; só o OK/clique chama a digitação, então
 * simplesmente passar o foco por um campo com o D-pad nunca abre nada. */
function abrirTecladoNativo(a) {
  if (!a.id) a.id = 'campo' + (++campoSeq); // o Android devolve o texto pelo id
  var rotulo = a.getAttribute('placeholder') ||
    (a.previousElementSibling && a.previousElementSibling.tagName === 'LABEL' ? a.previousElementSibling.textContent.split(' · ')[0] : '');
  window.SintoniaBridge.abrirTeclado(a.value, a.id, rotulo || 'Digite o Texto', a.type === 'password');
}
// Resultado do diálogo nativo: texto === null quer dizer que o usuário cancelou.
window.sintoniaTextoDigitado = function (id, texto) {
  var a = document.getElementById(id);
  if (!a) return;
  a.focus({ preventScroll: true });
  if (texto === null) return;
  a.value = texto;
  a.dispatchEvent(new Event('input', { bubbles: true })); // quem escuta o campo (busca, filtro) reage como se tivesse sido digitado
  clearTimeout(searchT); // a busca é disparada logo abaixo; o adiamento do 'input' repetiria o trabalho
  // o filtro da biblioteca redesenha a grade ~150 ms depois do 'input': só então o foco pode ir para o primeiro pôster
  setTimeout(function () { if (document.body.contains(a)) confirmInput(a); }, a.id === 'libQ' ? 250 : 0);
};
// O que o OK/Enter faz depois de digitar em cada campo (igual para o teclado do WebView e para o diálogo nativo).
function confirmInput(a) {
  if (a.id === 'menuInput') { var o = $('#menu')._opts; o[0].fn(); }
  else if (a.id === 'q') { clearTimeout(searchT); doSearch(a.value); stopEdit(a); }
  else if (a.id === 'libQ') { var first = $('#gridWrap .poster'); if (first) focusEl(first); else stopEdit(a); }
  else stopEdit(a);
}
function editInput(a, again) {
  if (NATIVO && window.SintoniaBridge.abrirTeclado) { abrirTecladoNativo(a); return; }
  a.blur();
  setTimeout(function () {
    a.readOnly = false; a.focus();
    try { a.setSelectionRange(a.value.length, a.value.length); } catch (e) {}
    if (!again) setTimeout(function () { if (!kbOpen && document.activeElement === a && !a.readOnly) editInput(a, true); }, 800);
  }, 120);
}
function stopEdit(a) { a.blur(); a.readOnly = true; a.focus({ preventScroll: true }); }
function onBack() {
  var ed = document.activeElement;
  if (ed && ed.tagName === 'INPUT' && !ed.readOnly) { stopEdit(ed); return; }
  if (playerOpen()) {
    if (cardOpen()) { cancelNext(); return; }
    if (!$('#menu').classList.contains('hidden')) { var mb = $('#menu')._back; if (mb) mb(); else closeMenu(); return; }
    if ($('#player').classList.contains('osd-on')) { $('#player').classList.remove('osd-on'); document.activeElement.blur(); return; }
    if (P.tv) leaveFull(); else closePlayer();
    return;
  }
  if (pickOpen()) { var pv = $('#pick')._back; if (pv) pv(); else closePick(); return; } // perfis: do editor volta ao seletor
  if (!$('#remote').classList.contains('hidden')) { closeRemote(); return; }
  if (!$('#detail').classList.contains('hidden')) { closeDetail(); return; }
  if (S.draft) { closeDraft(); return; }
  if (S.view === 'settings' && ed && ed.closest('.sets')) { $('.setsec.on').focus(); return; }
  // deep inside a group, Voltar first goes back to its top; from the top, it goes to the group list
  if (ed && ed.closest && ed.closest('#gridWrap') && +ed.getAttribute('data-idx') > 0 && S.cat[S.view] !== '__groups') {
    var top = $('#gridWrap [data-idx="0"]');
    if (top) { $('#gridWrap').scrollTop = 0; focusEl(top); return; }
  }
  if ((S.view === 'live') && S.cat[S.view] && S.cat[S.view] !== '__groups') { backToGroups(S.view); return; }
  var cur = document.activeElement, grp = $('#libGroups .grp.active') || $('#libGroups .grp');
  if (grp && cur && (cur.id === 'libQ' || cur.closest('#gridWrap'))) {
    if (groupAdult(S.view, S.cat[S.view])) { showCat(S.view, '__all'); grp = $('#libGroups .grp.active') || grp; }
    focusEl(grp); return;
  }
  if (S.view !== 'home') { go('home'); if (!restoreSpot('home')) focusNav(); return; }
  var a = document.activeElement;
  if (a && !a.classList.contains('nav')) { focusNav(); return; }
  // Nada mais para voltar: na tela principal. No Android, o app nativo decide fechar com base nesta confirmação.
  naTelaPrincipal = true;
}

/* ---- Ponte com o Android (MainActivity.kt) ---- */
var naTelaPrincipal = false;

/* Chamado pelo Android ao pressionar o botão físico Voltar.
 * Retorna true se a interface tratou o Voltar (voltou uma tela, fechou um painel etc.)
 * e false se já estava na tela principal e não há mais para onde voltar (o app pode fechar). */
window.sintoniaVoltar = function () {
  naTelaPrincipal = false;
  try { onBack(); } catch (e) { console.error('Sintonia: erro ao processar Voltar: ' + e); }
  return !naTelaPrincipal;
};

/* Chamado pelo Android para repassar teclas físicas do controle remoto.
 * Simula o evento de teclado com o mesmo keyCode que o webOS enviava. */
window.sintoniaTecla = function (codigo, tipo, repeticao) {
  var alvo = document.activeElement || document.body;
  var ev = new KeyboardEvent(tipo === 'keyup' ? 'keyup' : 'keydown', { bubbles: true, cancelable: true, repeat: !!repeticao });
  Object.defineProperty(ev, 'keyCode', { get: function () { return codigo; } });
  Object.defineProperty(ev, 'which', { get: function () { return codigo; } });
  var naoTratada = alvo.dispatchEvent(ev); // false se algum tratador chamou preventDefault()
  // Evento criado por script não tem a ação padrão do navegador: o OK (Enter) não viraria clique no botão focado.
  // Se o app.js não tratou o OK por conta própria, faz aqui o clique que o navegador faria.
  if (naoTratada && codigo === 13 && tipo !== 'keyup' && !repeticao && alvo !== document.body && alvo.click &&
      alvo.tagName !== 'INPUT' && alvo.tagName !== 'TEXTAREA') {
    alvo.click();
  }
};

document.addEventListener('keydown', function (e) {
  var k = e.keyCode, a = document.activeElement, inInput = a && a.tagName === 'INPUT' && !a.readOnly;
  var inPlayer = playerOpen();
  if (busyOn()) { e.preventDefault(); return; }
  if (k >= 48 && k <= 57 && pinOpen()) { e.preventDefault(); pinPress(String(k - 48)); return; }
  // the notice takes OK and Voltar without stealing focus; the short delay keeps a press already under way from opening it
  if (remindOpen() && !inInput && !pinOpen()) {
    if (k === K.BACK || k === K.ESC) { e.preventDefault(); closeRem(); return; }
    if (k === K.ENTER && Date.now() - remShownAt > 1200) { e.preventDefault(); watchRem(); return; }
  }
  if (k === K.ENTER && a && a.tagName === 'INPUT' && a.readOnly) { e.preventDefault(); editInput(a); return; }
  if (k === K.BACK || k === K.ESC || (k === K.BKSP && !inInput)) { e.preventDefault(); onBack(); return; }
  // segurar OK numa temporada marca (ou desmarca) todos os episódios; um toque rápido abre a temporada, no keyup
  if (k === K.ENTER && !inPlayer && a && a.classList && a.classList.contains('season') && !pickOpen() && !$('#detail').classList.contains('hidden')) {
    e.preventDefault();
    if (!e.repeat) {
      if (seasonHold) clearTimeout(seasonHold.t);
      var sh = seasonHold = { el: a, done: false, t: 0 };
      sh.t = setTimeout(function () { sh.done = true; if (document.body.contains(sh.el)) toggleSeason(+sh.el.getAttribute('data-s')); }, SEASON_HOLD_MS);
    }
    return;
  }

  if (inPlayer) {
    var osdOn = $('#player').classList.contains('osd-on'), live = P.item && P.item.kind === 'live';
    // OK logo no instante em que o cartão aparece costuma ser o OK de outra ação: espera 0,8 s para não avançar sem querer
    if (k === K.ENTER && cardOpen()) { e.preventDefault(); if (Date.now() - P.cardShownAt > 800) goNext(); return; }
    // any other key during the countdown stops it; the key still does its own job
    if (cardOpen() && !P.nextHold && nextMode() !== 'ask') { P.nextHold = true; setText('#nextCount', 'Contagem Parada · OK: Próximo Episódio'); }
    if (k === K.PLAY || k === K.PAUSE || k === K.PLAYPAUSE) { playerAction('play'); e.preventDefault(); return; }
    if (!live && (k === K.FF || k === K.RW)) { scrubKey(k, k === K.FF ? 1 : -1); return; }
    if (k === K.STOP) { if (P.tv) leaveFull(); else closePlayer(); return; }
    if (k === K.CHUP) { zap(1); return; } if (k === K.CHDOWN) { zap(-1); return; }
    if (k === K.RED) { playerAction('fav'); return; }
    if (k === K.GREEN) { toggleLater(introKey()); return; }
    if (k === K.YELLOW) { markIntro(); return; }
    if (k === K.BLUE && live) { refreshApp(); return; }
    if (!live && !inInput && k >= 48 && k <= 57) { e.preventDefault(); scrubTo((k - 48) / 10); return; }
    // the seek bar shows without a button selected: the arrows keep seeking until OK or up/down picks one
    if (!osdOn || a === document.body || !a || !$('#player').contains(a)) {
      e.preventDefault();
      if (k === K.ENTER && skipOpen()) { skipIntro(); return; }
      if (!live && (k === K.LEFT || k === K.RIGHT)) { scrubKey(k, k === K.LEFT ? -1 : 1); return; }
      showOSD(); return;
    }
    if (a.id === 'seekBar') {
      if (k === K.LEFT || k === K.RIGHT) { e.preventDefault(); scrubKey(k, k === K.LEFT ? -1 : 1); return; }
      if (k === K.ENTER) { e.preventDefault(); if (SC.on) scrubCommit(); else playerAction('play'); return; }
      if (k === K.DOWN) { e.preventDefault(); $('.pbtn[data-act="play"]').focus(); showOSD(); return; }
    }
    showOSD(!$('#menu').classList.contains('hidden'));
  }

  var key = a && a.getAttribute && a.getAttribute('data-key');
  if (!key && !$('#detail').classList.contains('hidden') && $('#detail')._item) key = $('#detail')._item.kind + ':' + $('#detail')._item.id;
  if (k === K.RED) { if (key) { toggleFav(key); setText2('#dFav', favLabel(key)); } return; }
  if (k === K.GREEN) { if (key) { toggleLater(key); setText2('#dLater', laterLabel(key)); } return; }
  if (inInput && (k === K.LEFT || k === K.RIGHT)) return;
  if (k === K.LEFT) { e.preventDefault(); move('left'); }
  else if (k === K.RIGHT) { e.preventDefault(); move('right'); }
  else if (k === K.UP) { e.preventDefault(); move('up'); }
  else if (k === K.DOWN) { e.preventDefault(); move('down'); }
  else if (k === K.ENTER && inInput) confirmInput(a);
});
var seasonHold = null, SEASON_HOLD_MS = 700;
document.addEventListener('keyup', function (e) {
  if (SC.down === e.keyCode) scrubUp();
  if (e.keyCode === K.ENTER && seasonHold) {
    var sh = seasonHold; seasonHold = null; clearTimeout(sh.t);
    if (!sh.done && document.body.contains(sh.el)) sh.el.click(); // toque rápido: abre a temporada
  }
});
function setText2(sel, html) { var e = $(sel); if (e) e.innerHTML = html; }

document.addEventListener('click', function (e) {
  // Magic Remote pointer: a click on the bar goes straight to that point
  var sb = e.target.closest && e.target.closest('#seekBar.f');
  if (sb) { var bx = sb.getBoundingClientRect(); scrubTo(Math.max(0, Math.min(1, (e.clientX - bx.left) / bx.width))); return; }
  var box = e.target.closest && e.target.closest('input.inp');
  if (box) { if (box.readOnly) editInput(box); return; }
  var t = e.target.closest ? e.target.closest('button') : null; if (!t) return;
  if (profileClick(t)) return; // botão redondo de perfis (menu) e tudo do seletor/editor de perfis
  if (t.id === 'refreshBtn') { refreshApp(); return; }
  if (t.id === 'skipIntro') { skipIntro(); return; }
  if (t.id === 'remGo') { watchRem(); return; }
  if (t.id === 'remNo') { closeRem(); return; }
  if (t.hasAttribute('data-gs')) { sheetAction(t.getAttribute('data-gs')); return; }
  if (t.classList.contains('gmin')) { S.cfg.remMin = +t.getAttribute('data-min'); save('cfg', S.cfg); $$('.gmin').forEach(function (b) { b.classList.toggle('active', b === t); }); saveRem(); return; }
  if (t.classList.contains('gfav')) { S.teams = S.teams.filter(function (x) { return x.k !== t.getAttribute('data-team'); }); save('teams', S.teams); paintGames(); $('.gfilter.active').focus(); return; }
  if (t.classList.contains('nav')) { go(t.getAttribute('data-view')); if (S.view === 'home') focusNav(); else focusContent(); return; }
  if (t.classList.contains('grp')) { openGroup(S.view, t.getAttribute('data-grp'), t); return; }
  if (t.classList.contains('pinkey')) { pinPress(t.getAttribute('data-k')); return; }
  if (t.classList.contains('gfilter')) { G.filter = t.getAttribute('data-gf'); $$('.gfilter').forEach(function (b) { b.classList.toggle('active', b === t); }); paintGames(); return; }
  if (t.classList.contains('game')) { openGame(t); return; }
  if (t.hasAttribute('data-clear')) { if (t.getAttribute('data-clear') === '0') closePick(); else clearSeen(t.getAttribute('data-clear')); return; }
  if (t.hasAttribute('data-choose')) { var cf = $('#pick')._choose, cv = t.getAttribute('data-choose'); closePick(); cf(cv); return; }
  if (t.id === 'rateSrc') { pickRateSrc(); return; }
  if (t.hasAttribute('data-sec')) { showSec(t.getAttribute('data-sec')); focusPanel(); return; }
  if (t.id === 'newList') { openDraft(newDraft()); return; }
  if (t.hasAttribute('data-usar-sug')) { usarSugestao(t.getAttribute('data-usar-sug')); return; }
  if (t.hasAttribute('data-list')) { openDraft(JSON.parse(JSON.stringify(S.lists.filter(function (x) { return x.id === t.getAttribute('data-list'); })[0]))); return; }
  if (t.hasAttribute('data-use')) { activateList(t.getAttribute('data-use')); return; }
  if (t.hasAttribute('data-ltype')) {
    S.draft.type = t.getAttribute('data-ltype');
    $$('[data-ltype]').forEach(function (b) { b.classList.toggle('on', b === t); });
    $('#xtreamFields').classList.toggle('hidden', S.draft.type !== 'xtream'); $('#m3uFields').classList.toggle('hidden', S.draft.type !== 'm3u');
    return;
  }
  if (t.id === 'listUse' || t.id === 'listSave') { saveDraft(t.id === 'listUse'); return; }
  if (t.id === 'listDel') { deleteList(); return; }
  if (t.id === 'listCancel') { closeDraft(); return; }
  if (t.classList.contains('resume')) { resumeChoice(t.getAttribute('data-r')); return; }
  if (t.classList.contains('pick')) { var pk = $('#pick'), pl = pk._items, pi = +t.getAttribute('data-i'); closePick(); play(pl[pi], { list: pl, index: pi }); return; }
  if (t.id === 'genreBtn') { lastFocus = t; pickGenre(); return; }
  if (t.id === 'hideBr') { S.hideBr = !S.hideBr; save('hideBr', S.hideBr); renderLibrary(S.view); $('#hideBr').focus(); return; }
  if (t.classList.contains('sort')) { S.sort = t.getAttribute('data-sort'); save('sort', S.sort); $$('[data-sort]').forEach(function (b) { b.classList.toggle('active', b === t); }); delete S.spot[S.view + '|' + S.cat[S.view]]; showCat(S.view, S.cat[S.view] || '__all'); return; }
  if (t.classList.contains('vchip')) { openVersion(t.getAttribute('data-vid')); return; }
  if (t.classList.contains('pbtn')) { playerAction(t.getAttribute('data-act')); return; }
  if (t.classList.contains('opt')) { var o = $('#menu')._opts[+t.getAttribute('data-i')]; if (o && o.fn) o.fn(); return; }
  if (t.hasAttribute('data-seg')) {
    S.cfg[t.getAttribute('data-seg')] = t.getAttribute('data-val');
    if (t.getAttribute('data-seg') === 'subSize') { S.cfg.subSize = +S.cfg.subSize; applySubSize(); }
    if (t.getAttribute('data-seg') === 'subColor') applySubSize();
    $$('[data-seg="' + t.getAttribute('data-seg') + '"]').forEach(function (b) { b.classList.toggle('on', b === t); });
    save('cfg', S.cfg);
    if (t.getAttribute('data-seg') === 'quality') { regroupLive(); toast(S.cfg.quality === 'h265' && S.liveMode !== 'h265' ? 'Nenhum Canal H.265 na Lista: Usando Melhor' : 'Canais Reorganizados', 3500); }
    if (t.getAttribute('data-seg') === 'groupVod') { regroupVod(); toast(S.cfg.groupVod === 'on' ? 'Versões Agrupadas: Um Card por Título' : 'Cada Versão em Seu Próprio Card', 3500); }
    if (t.getAttribute('data-seg') === 'prefAudio') save('pcfg', { prefAudio: S.cfg.prefAudio }); // o idioma do áudio é do perfil
    return;
  }
  if (t.id === 'saveKeys') { saveKeys(); return; }
  if (t.id === 'openKeysRemote') { openKeysRemote(); return; }
  if (t.hasAttribute('data-apagar')) { apagarChave(t.getAttribute('data-apagar')); return; }
  // 'checkUpdate' não é tratado aqui: o botão chama window.dispararAtualizacao direto pelo onclick (evita disparar duas vezes)
  if (t.id === 'checkUpdate') return;
  if (t.id === 'reload') { reload(); return; }
  if (t.id === 'openRemote') { openRemote(); return; }
  if (t.id === 'clearSeen') { askClearSeen(); return; }
  if (t.id === 'adultLock') { toggleAdultLock(t); return; }
  if (t.id === 'adultPin') { changePin(t); return; }
  if (t.hasAttribute('data-hist')) { lastFocus = t; var h = histFor(t.getAttribute('data-hist')); if (h) resume(h); return; }
  if (t.hasAttribute('data-go')) { go(t.getAttribute('data-go')); focusContent(); return; }
  var d = $('#detail');
  if (t.id === 'dPlay') {
    var it = d._item, hh = histFor(it.kind + ':' + it.id); lastFocus = t;
    if (hh) resume(hh);
    else if (it.kind === 'movie') askResume(it, {});
    else if (d._eps) { var pl0 = playList(it); play(it, { ep: pl0[0], list: pl0, index: 0 }); }
    return;
  }
  if (t.id === 'dVer') { lastFocus = t; pickVersion(); return; }
  if (t.id === 'dFav') { var k2 = d._item.kind + ':' + d._item.id; toggleFav(k2); t.innerHTML = favLabel(k2); return; }
  if (t.id === 'dLater') { var k3 = d._item.kind + ':' + d._item.id; toggleLater(k3); t.innerHTML = laterLabel(k3); return; }
  if (t.classList.contains('season')) { showSeason(d._item, +t.getAttribute('data-s')); return; }
  if (t.classList.contains('ep')) { var i = +t.getAttribute('data-i'), pl = playList(d._item); lastFocus = t; askResume(d._item, { ep: pl[i], list: pl, index: i }); return; }
  var key = t.getAttribute('data-key');
  if (key) {
    var item = S.byKey[key]; if (!item) return; lastFocus = t;
    if (item.kind === 'live') {
      var list = (t.parentNode && t.parentNode._items) || $$('[data-key^="live:"]', t.parentNode).map(function (b) { return S.byKey[b.getAttribute('data-key')]; });
      if (S.view === 'live') { if (P.tv && P.item === item) enterFull(); else selectChannel(item, list); }
      else play(item, { list: list, index: Math.max(0, list.indexOf(item)) });
    } else if (t.closest('#detail')) {
      // um título da franquia ou dos parecidos: abre por cima, e Voltar volta para este
      var prev = { item: d._item, from: d._from }; openDetail(item, false, (d._stack || []).concat([prev]));
    } else openDetail(item);
  }
});
document.addEventListener('focusin', function (e) { noteSpot(e.target); if (e.target.classList && e.target.classList.contains('setsec')) showSec(e.target.getAttribute('data-sec')); });
document.addEventListener('input', function (e) { if (e.target.id === 'libQ') typedSearch(e.target.value); });
document.addEventListener('focusout', function (e) { if (e.target.matches && e.target.matches('input.inp')) e.target.readOnly = true; });
// the keyboard closed by its own buttons: lock the box again so the arrows keep navigating
document.addEventListener('keyboardStateChange', function (e) {
  var a = document.activeElement; kbOpen = !!(e.detail && e.detail.visibility);
  if (e.detail && e.detail.visibility === false && a && a.tagName === 'INPUT' && !a.readOnly) stopEdit(a);
});
// mouse / Magic Remote pointer
document.addEventListener('mouseover', function (e) { var t = e.target.closest && e.target.closest('.f'); if (t && t !== document.activeElement && scope().contains(t)) t.focus({ preventScroll: true }); });

/* ================= Perfis ================= */
/* 6 constelações: estrelas em uma grade 100x100 e as linhas que as ligam (pares de índices das estrelas) */
var AVATARS = [
  { nome: 'Cruzeiro do Sul', cor: '#1d4ed8', st: [[50, 16], [50, 84], [26, 42], [74, 50], [38, 66]], ln: [[0, 1], [2, 3]] },
  { nome: 'Órion', cor: '#6d28d9', st: [[28, 18], [72, 22], [38, 46], [50, 48], [62, 50], [30, 84], [70, 82]], ln: [[0, 1], [0, 2], [1, 4], [2, 3], [3, 4], [2, 5], [4, 6]] },
  { nome: 'Ursa Maior', cor: '#0f766e', st: [[10, 34], [28, 40], [44, 48], [58, 56], [64, 78], [88, 72], [86, 50]], ln: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]] },
  { nome: 'Cassiopeia', cor: '#b45309', st: [[10, 62], [30, 30], [50, 58], [70, 26], [90, 50]], ln: [[0, 1], [1, 2], [2, 3], [3, 4]] },
  { nome: 'Escorpião', cor: '#9d174d', st: [[22, 18], [30, 32], [36, 46], [44, 60], [58, 68], [72, 64], [82, 52], [84, 38]], ln: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7]] },
  { nome: 'Cisne', cor: '#334155', st: [[50, 12], [50, 42], [50, 88], [20, 32], [80, 32]], ln: [[0, 1], [1, 2], [3, 1], [1, 4]] }
];
/* o estilo inline vence as regras '.nav svg' do menu, que desenhariam o avatar só com contorno */
function avatarSvg(i, px) {
  var a = AVATARS[i] || AVATARS[0];
  return '<svg viewBox="0 0 100 100" style="width:' + px + 'px;height:' + px + 'px;fill:none;stroke:none" aria-hidden="true"><circle cx="50" cy="50" r="50" fill="' + a.cor + '"/>' +
    '<g stroke="#fff" stroke-opacity=".6" stroke-width="1.8" stroke-linecap="round">' + a.ln.map(function (l) { return '<line x1="' + a.st[l[0]][0] + '" y1="' + a.st[l[0]][1] + '" x2="' + a.st[l[1]][0] + '" y2="' + a.st[l[1]][1] + '"/>'; }).join('') + '</g>' +
    '<g fill="#fff">' + a.st.map(function (s) { return '<circle cx="' + s[0] + '" cy="' + s[1] + '" r="3.4"/>'; }).join('') + '</g></svg>';
}
function profileById(id) { return PROFILES.filter(function (p) { return p.id === id; })[0] || null; }
function curProfile() { return profileById(PROFILE); }
function paintProfileBtn() {
  var b = $('#profileBtn'), p = curProfile(); if (!b || !p) return;
  b.innerHTML = '<i class="avatar">' + avatarSvg(p.avatar, 54) + '</i><span>' + esc(p.name) + '</span>';
  b.setAttribute('aria-label', 'Quem está assistindo? Perfil atual: ' + p.name);
}
/* com mais de um perfil, o título de Início diz para quem é */
function homeTitle() { return greeting() + (PROFILES.length > 1 && curProfile() ? ', ' + curProfile().name : ''); }
/* O id do lembrete no Android (AlarmManager) precisa ser único entre perfis: o Principal segue com o id puro
 * (alarmes já agendados continuam valendo) e os outros ganham o prefixo 'p2|'. */
function remNativeId(r, pid) { pid = pid || PROFILE; return pid === PROFILE_MAIN ? String(r.id) : pid + '|' + r.id; }

/* Troca de perfil sem recarregar o app: guarda o que é do perfil que sai, lê o do que entra e, se o novo perfil tem uma
 * lista padrão diferente da carregada, ativa essa lista. `semLista` ignora a lista padrão (usado pelo lembrete). */
function loadProfileState() {
  S.favs = load('favs', []); S.later = load('later', []); S.pos = load('pos', {}); S.hist = load('hist', []); S.ver = load('ver', {});
  S.teams = load('teams', []); S.rem = load('rem', []); S.sort = load('sort', 'year'); S.hideBr = load('hideBr', false);
  applyProfileCfg();
  S.cat = {}; S.spot = {};
}
function switchProfile(pid, semLista) {
  var p = profileById(pid); if (!p || pid === PROFILE) return false;
  if (playerOpen()) closePlayer(); // salva o progresso no perfil que está saindo
  save('pcfg', { prefAudio: S.cfg.prefAudio });
  PROFILE = pid; rawSet('profileOn', pid);
  loadProfileState();
  paintProfileBtn(); saveRem(); // saveRem agenda no Android os lembretes do perfil que entrou
  var alvo = !semLista && p.listId && p.listId !== S.listOn && S.lists.some(function (l) { return l.id === p.listId; }) ? p.listId : null;
  if (alvo) { activateList(alvo); return true; }
  if (S.loaded) { switchListData(); refreshMains(); } // favoritos e histórico deste perfil que pertencem à lista carregada; a versão principal de cada título é a deste perfil
  go('home'); focusNav();
  return true;
}
function nextProfileId() { for (var n = 2; n <= 9; n++) if (!profileById('p' + n)) return 'p' + n; return null; }
function saveProfiles() { rawSet('profiles', PROFILES); }
/* apaga TUDO do perfil: favoritos, assistir depois, histórico, progresso, times, lembretes, cópias por lista... */
function wipeProfileData(pid) {
  var pre = 'atl.p.' + pid + '.', apagar = [];
  try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(pre) === 0) apagar.push(k); } } catch (e) {}
  apagar.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
}
function deleteProfile(pid) {
  if (pid === PROFILE_MAIN || pid === PROFILE) return false; // as duas regras também valem aqui, não só na tela
  if (NATIVO) (rawGet(scoped('rem', pid)) || []).forEach(function (r) { try { window.SintoniaBridge.cancelarLembrete(remNativeId(r, pid)); } catch (e) {} });
  wipeProfileData(pid);
  PROFILES = PROFILES.filter(function (p) { return p.id !== pid; }); saveProfiles();
  return true;
}
/* por que este perfil não pode ser excluído agora ('' = pode) */
function deleteBlock(pid) {
  if (pid === PROFILE_MAIN) return 'O Perfil Principal Não Pode Ser Excluído.';
  if (pid === PROFILE) return 'Este Perfil Está em Uso. Troque para Outro Perfil e Depois Exclua Este.';
  return '';
}

/* ---- telas: o seletor e o editor usam o overlay #pick (mesma navegação por D-pad e mesmo Voltar) ---- */
function profilesOpen() { return pickOpen() && !!$('#pick')._profiles; }
function openProfiles(manage) {
  var p = $('#pick'); lastFocus = document.activeElement;
  p._game = null; p._ask = null; p._choose = null; p._profiles = true; p._back = profilesBack; p._manage = !!manage; p._draft = null; p._delAsk = false;
  p.classList.remove('hidden'); paintProfiles(PROFILE); // visível antes de pintar, senão o foco não entra
}
function paintProfiles(focusId, focusSel) {
  var p = $('#pick'), manage = p._manage;
  p._draft = null;
  p.innerHTML = '<div class="pickbox profbox"><h2>' + (manage ? 'Gerenciar Perfis' : 'Quem Está Assistindo?') + '</h2><div class="profgrid">' +
    PROFILES.map(function (x) {
      return '<button class="f prof' + (x.id === PROFILE ? ' cur' : '') + '" data-prof="' + x.id + '"><i class="avatar big">' + avatarSvg(x.avatar, 128) + (manage ? '<em class="edit">Editar</em>' : '') + '</i><b>' + esc(x.name) + '</b><small>' + (x.id === PROFILE ? 'Em Uso' : '&nbsp;') + '</small></button>';
    }).join('') +
    (PROFILES.length < PROFILE_MAX ? '<button class="f prof add" id="profNew"><i class="avatar big plus">+</i><b>Adicionar</b><small>&nbsp;</small></button>' : '') +
    '</div><div class="row"><button class="f btn" id="profManage">' + (manage ? 'Concluir' : 'Gerenciar Perfis') + '</button></div>' +
    '<p class="nexthint">' + (manage ? 'OK: Editar o Perfil · Voltar: Concluir' : 'OK: Entrar no Perfil · Voltar: Fechar') + '</p></div>';
  var f = (focusSel && $(focusSel, p)) || (focusId && $('[data-prof="' + focusId + '"]', p)) || $('.prof', p); if (f) f.focus();
}
function profilesBack() {
  var p = $('#pick');
  if (p._draft) { var id = p._draft.id; p._delAsk = false; paintProfiles(id || PROFILE); return; } // editor -> seletor
  if (p._manage) { p._manage = false; paintProfiles(PROFILE); return; }
  closePick();
}
function openProfileEditor(pid) {
  var p = $('#pick'), x = pid ? profileById(pid) : null;
  var lista = x && x.listId && S.lists.some(function (l) { return l.id === x.listId; }) ? x.listId : null;
  p._delAsk = false; // o modo (selecionar/gerenciar) não muda: ao salvar ou cancelar volta-se para onde se estava
  p._draft = x ? { id: x.id, name: x.name, avatar: x.avatar, listId: lista } : { id: null, name: 'Perfil ' + (PROFILES.length + 1), avatar: PROFILES.length % AVATARS.length, listId: null };
  paintProfileEditor();
}
function paintProfileEditor(focusSel) {
  var p = $('#pick'), d = p._draft, bloqueio = d.id ? deleteBlock(d.id) : '';
  p.innerHTML = '<div class="pickbox profbox"><h2>' + (d.id ? 'Editar Perfil' : 'Novo Perfil') + '</h2>' +
    '<label>Nome do Perfil</label><input class="f inp" readonly id="pf_name" maxlength="14" value="' + esc(d.name) + '" style="width:100%">' +
    '<label>Imagem</label><div class="row avatars">' + AVATARS.map(function (a, i) {
      return '<button class="f avatarbtn' + (d.avatar === i ? ' on' : '') + '" data-avatar="' + i + '" aria-label="' + esc(a.nome) + '"><i class="avatar">' + avatarSvg(i, 84) + '</i></button>';
    }).join('') + '</div>' +
    '<label>Lista Padrão deste Perfil</label><div class="row seg"><button class="f btn' + (d.listId ? '' : ' on') + '" data-plist="">Última Usada</button>' +
    S.lists.map(function (l) { return '<button class="f btn' + (d.listId === l.id ? ' on' : '') + '" data-plist="' + esc(l.id) + '">' + esc(l.name) + '</button>'; }).join('') + '</div>' +
    '<div class="row"><button class="f btn primary" id="pfSave">Salvar</button>' +
    (d.id ? '<button class="f btn danger' + (bloqueio ? ' locked' : '') + '" id="pfDel"' + (bloqueio ? ' aria-disabled="true"' : '') + '>' + (p._delAsk ? 'Confirmar Exclusão' : 'Excluir Perfil') + '</button>' : '') +
    '<button class="f btn" id="pfCancel">Cancelar</button></div>' +
    '<p class="note' + (bloqueio ? ' warn' : '') + '" id="pfNote">' + esc(p._delAsk ? 'Apaga os Favoritos e o Histórico de ' + d.name + '. Não Dá para Desfazer.' : bloqueio) + '</p></div>';
  var f = focusSel && $(focusSel, p); if (!f) f = $('#pf_name', p); if (f) f.focus();
}
function profileNote(msg, aviso) { var n = $('#pfNote'); if (n) { n.textContent = msg; n.classList.toggle('warn', !!aviso); } }
function saveProfileDraft() {
  var p = $('#pick'), d = p._draft, inp = $('#pf_name', p), nome = (inp ? inp.value : d.name).replace(/\s+/g, ' ').trim().slice(0, 14);
  if (!nome) { toast('Dê um Nome ao Perfil'); profileNote('Dê um Nome ao Perfil.', true); if (inp) inp.focus(); return; }
  if (PROFILES.some(function (x) { return x.id !== d.id && norm(x.name) === norm(nome); })) { toast('Já Existe um Perfil com Esse Nome'); profileNote('Já Existe um Perfil com Esse Nome.', true); if (inp) inp.focus(); return; }
  var alvo = d.id ? profileById(d.id) : null;
  if (alvo) { alvo.name = nome; alvo.avatar = d.avatar; alvo.listId = d.listId; }
  else {
    if (PROFILES.length >= PROFILE_MAX) { toast('No Máximo ' + PROFILE_MAX + ' Perfis'); return; }
    var id = nextProfileId(); if (!id) return;
    alvo = { id: id, name: nome, avatar: d.avatar, listId: d.listId };
    PROFILES.push(alvo);
    rawSet(scoped('pcfg', id), { prefAudio: S.cfg.prefAudio }); // o idioma do áudio começa igual ao de quem criou, e daí em diante é só deste perfil
  }
  saveProfiles(); paintProfileBtn();
  if (S.view === 'home') $('#viewTitle').textContent = homeTitle();
  toast(d.id ? 'Perfil Salvo' : 'Perfil Criado');
  paintProfiles(alvo.id);
}
function askDeleteProfile() {
  var p = $('#pick'), d = p._draft, bloqueio = deleteBlock(d.id);
  if (bloqueio) { toast(bloqueio, 4500); profileNote(bloqueio, true); return; } // o botão trancado explica em vez de não fazer nada
  if (!p._delAsk) { p._delAsk = true; paintProfileEditor('#pfDel'); return; }
  var nome = d.name; p._delAsk = false;
  if (deleteProfile(d.id)) { toast('Perfil Excluído: ' + nome); paintProfiles(PROFILE); }
}
/* cliques do seletor e do editor; devolve true se o botão era daqui */
function profileClick(t) {
  var p = $('#pick');
  if (t.id === 'profileBtn') { openProfiles(false); return true; }
  if (!profilesOpen()) return false;
  if (t.hasAttribute('data-prof')) {
    var pid = t.getAttribute('data-prof');
    if (p._manage) { openProfileEditor(pid); return true; }
    if (pid === PROFILE) { closePick(); return true; }
    closePick(); if (switchProfile(pid)) toast('Perfil: ' + curProfile().name);
    return true;
  }
  if (t.id === 'profNew') { openProfileEditor(null); return true; }
  if (t.id === 'profManage') { p._manage = !p._manage; paintProfiles(PROFILE, '#profManage'); return true; }
  if (t.hasAttribute('data-avatar')) { p._draft.avatar = +t.getAttribute('data-avatar'); $$('.avatarbtn', p).forEach(function (b) { b.classList.toggle('on', b === t); }); return true; }
  if (t.hasAttribute('data-plist')) { p._draft.listId = t.getAttribute('data-plist') || null; $$('[data-plist]', p).forEach(function (b) { b.classList.toggle('on', b === t); }); return true; }
  if (t.id === 'pfSave') { saveProfileDraft(); return true; }
  if (t.id === 'pfDel') { askDeleteProfile(); return true; }
  if (t.id === 'pfCancel') { profilesBack(); return true; }
  return false;
}

/* A notificação do Android abre o app com o id do lembrete. Na abertura a interface o busca na ponte;
 * com o app já aberto, o Android chama window.sintoniaAbrirLembrete(id).
 * O id de um lembrete de outro perfil vem como 'p2|<jogo>': entra nesse perfil (sem trocar de lista) e abre o aviso dele. */
function openLaunchRem(idDireto) {
  var id = idDireto != null ? idDireto : (NATIVO ? window.SintoniaBridge.obterLembreteDeAbertura() : '');
  var m = /^(p\d+)\|(.+)$/.exec(String(id || ''));
  if (m) { if (m[1] !== PROFILE && profileById(m[1])) switchProfile(m[1], true); id = m[2]; }
  var r = id && remFor(id);
  if (r) { $('#remind')._rem = r; watchRem(); }
}
window.sintoniaAbrirLembrete = function (id) { openLaunchRem(String(id)); };

/* ================= boot ================= */
bindVideo(video);
// No webOS um serviço local baixava imagens que o navegador da TV recusava (ex.: imgur); no Android o WebView as carrega direto.
applySubSize();
var after = null;
try { after = JSON.parse(sessionStorage.getItem('atl.after') || 'null'); sessionStorage.removeItem('atl.after'); } catch (e) {}
S.fresh = !!after;
// o app abre direto no último perfil usado (PROFILE vem de 'atl.profileOn'); se ele tem lista padrão, é ela que abre
(function () {
  var p = curProfile();
  if (p && p.listId && p.listId !== S.listOn && S.lists.some(function (l) { return l.id === p.listId; })) setActive(p.listId);
})();
paintProfileBtn();
var configured = S.cfg.server || S.cfg.m3u;
go(configured ? 'home' : 'settings');
// Avisa o Android que a interface iniciou: sem isso, uma interface baixada (OTA) é descartada e o app volta para a do APK.
try { if (NATIVO && window.SintoniaBridge.interfaceCarregada) window.SintoniaBridge.interfaceCarregada(); } catch (e) {}
setTimeout(function () { if (S.loadError) return; if (S.view === 'home') focusNav(); else focusContent(); }, 50);
if (configured) {
  setBusy(after ? 'Recarregando a Lista…' : 'Carregando Sua Lista');
  loadAll().then(function () {
    S.fresh = false;
    setBusy('');
    if (after && after.cat) S.cat[after.view] = after.cat;
    if (after && after.spot) S.spot = after.spot;
    go(after && TITLES[after.view] != null ? after.view : 'home');
    if (S.view === 'home') focusNav(); else focusContent();
    saveRem(); remTick(); setInterval(remTick, 20000);
    openLaunchRem();
    var item = after && after.play && S.byKey[after.play];
    if (item && after.tv) {
      var b = $('.ch[data-key="' + item.kind + ':' + item.id + '"]'); if (b) b.focus();
      selectChannel(item, S.live);
      if (after.full) enterFull();
    } else if (item) play(item, { list: S.live, index: Math.max(0, S.live.indexOf(item)), quiet: true });
    if (after) toast('Lista Recarregada ✓');
  }, function (e) { S.fresh = false; loadFailed(e); });
}

window.__atl = { S: S, P: P, go: go, showSec: showSec, loadAll: loadAll, groupChannels: groupChannels, regroupLive: regroupLive, buildQueue: buildQueue, markBad: markBad, isBad: isBad, chanKey: chanKey, countryOf: countryOf, openVersion: openVersion, nextAttempt: nextAttempt, isFav: isFav, toggleFav: toggleFav, parseAlt: parseAlt, listId: listId, discoverAlt: discoverAlt, discoverXtreamAlt: discoverXtreamAlt, sugerirUpstreams: sugerirUpstreams, enderecosDoUpstream: enderecosDoUpstream, sugestoesPendentes: sugestoesPendentes, usarSugestao: usarSugestao, m3uLinks: m3uLinks, xtreamHosts: xtreamHosts, retime: retime, toSrt: toSrt, shortGroup: shortGroup, reload: reload, genCover: genCover, catIsAdult: catIsAdult, useExtSubs: useExtSubs, syncMenu: syncMenu, subsMenu: subsMenu, gearMenu: gearMenu, searchOnlineSubs: searchOnlineSubs, autoSub: autoSub, linkSubMenu: linkSubMenu, subsOff: subsOff, selectEmbeddedSub: selectEmbeddedSub, marcarPonto: marcarPonto, corrigirDrift: corrigirDrift, decodificarLegenda: decodificarLegenda, pickChannel: pickChannel, askResume: askResume, fetchEps: fetchEps, epTitle: epTitle, parseM3U: parseM3U, parseLink: parseLink, quality: quality, channelBase: channelBase, parseSubs: parseSubs, cleanTitle: cleanTitle, lerJogosDoSite: lerJogosDoSite, tvSiteGames: tvSiteGames, play: play, showQR: showQR, receiveList: receiveList, mascaraChave: mascaraChave, groupVod: groupVod, regroupVod: regroupVod, groupKind: groupKind, vodBase: vodBase, sameShow: sameShow, pickMain: pickMain, chooseVersion: chooseVersion, noteWatched: noteWatched, aliasKeys: aliasKeys, posAny: posAny, posDelete: posDelete, posSetAll: posSetAll, playList: playList, epPlay: epPlay, toggleSeason: toggleSeason, genresOf: genresOf, relMatch: relMatch, pickVersion: pickVersion, openDetail: openDetail, histFor: histFor, histUniq: histUniq, updateHist: updateHist, finish: finish, itemsFor: itemsFor, searched: searched, shown: shown, refreshMains: refreshMains, closePlayer: closePlayer, video: function () { return video; } };
})();
