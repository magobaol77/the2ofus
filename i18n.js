// the 2 of us – lingua dell'interfaccia (italiano / inglese).
// Il gioco produce i testi in italiano (motore, interfaccia, dati delle carte). In inglese ogni testo mostrato viene
// tradotto sullo schermo di chi lo legge: così, online, ognuno vede la partita nella propria lingua.
// Ordine: frase esatta → modelli con parti variabili ({} = parte variabile, tradotta a sua volta) → frase divisa
// sui separatori (" · ", ", ", "; ", " / ") → testo originale.
'use strict';
const I18N = (() => {
  const KEY = 'hf.lang';
  let lang = 'it';
  try { lang = localStorage.getItem(KEY) === 'en' ? 'en' : 'it'; } catch (e) { }
  const exact = new Map();
  const rules = [];
  const cache = new Map();
  const missing = new Set();
  const seen = (typeof window !== 'undefined' && window.__I18N_COLLECT) ? new Set() : null; // solo per i test
  const ORIG = new WeakMap();      // nodo → testo italiano originale
  const ORIGA = new WeakMap();     // elemento → {attributo: valore originale}
  const ATTRS = ['title', 'placeholder', 'aria-label'];

  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function compile(it) {
    // {} parte variabile tradotta; {n} solo numeri; {=} parte variabile lasciata com'è (nomi)
    const kinds = [];
    const src = esc(it).replace(/\\\{(n|=)?\\\}/g, (m, k) => { kinds.push(k || 't'); return k === 'n' ? '([-+−]?\\d+(?:[.,]\\d+)?)' : k === '=' ? '([^:;·]+?)' : '([\\s\\S]+?)'; });
    return { re: new RegExp('^' + src + '$'), kinds };
  }
  // dizionari: add({ 'frase italiana': 'English' }) — le chiavi con {} diventano modelli
  function add(dict) {
    for (const [it, en] of Object.entries(dict)) {
      if (/\{(n|=)?\}/.test(it)) { const c = compile(it); rules.push({ re: c.re, kinds: c.kinds, en, w: it.replace(/\{(n|=)?\}/g, '').length, paren: /\)[.?…!]*$/.test(it), endsVar: /\{(n|=)?\}$/.test(it) }); }
      else exact.set(norm(it), en);
    }
    rules.sort((a, b) => b.w - a.w); // prima i modelli più specifici (più testo fisso)
    cache.clear();
  }
  const norm = s => s.replace(/\s+/g, ' ').trim();
  function fill(en, m, kinds) {
    return typeof en === 'function' ? en(...m.slice(1).map((g, i) => kinds[i] === 't' ? tr(g) : g))
      : en.replace(/\$(\d)/g, (_, i) => { const g = m[+i]; return g == null ? '' : kinds[+i - 1] === 't' ? tr(g) : g; });
  }
  // separatori in ordine di priorità; si divide solo fuori dalle parentesi
  const SEPS = [' · ', ' — ', ' – ', '; ', ': ', ' → ', ' -> ', ' OPPURE ', ', ', ' + ', ' / '];
  const STRONG = [' · ', ' — ', ' – ', '; ', ' → ', ' -> '];
  function splitTop(c, sep) {
    const out = []; let depth = 0, last = 0;
    for (let i = 0; i < c.length; i++) {
      const ch = c[i];
      if (ch === '(' || ch === '[') depth++;
      else if ((ch === ')' || ch === ']') && depth > 0) depth--;
      else if (depth === 0 && c.startsWith(sep, i)) { out.push(c.slice(last, i)); last = i + sep.length; i += sep.length - 1; }
    }
    out.push(c.slice(last));
    return out;
  }
  function trailParen(c) {
    const m = c.match(/\)([.?…!]*)$/); if (!m) return null;
    let depth = 0, end = c.length - m[1].length - 1;
    for (let i = end; i >= 0; i--) {
      if (c[i] === ')') depth++;
      else if (c[i] === '(') { depth--; if (depth === 0) { if (i === 0 || c[i - 1] !== ' ') return null; return { head: c.slice(0, i - 1), inner: c.slice(i + 1, end), tail: m[1] }; } }
    }
    return null;
  }
  function leafMissing(c) { if (/[a-zà-ù]{3,}/i.test(c)) missing.add(c); }
  function core(c) {
    if (!c) return c;
    if (exact.has(c)) return exact.get(c);
    if (c.startsWith('· ') && c.length > 2) return '· ' + tr(c.slice(2));
    // nota finale tra parentesi: prima i modelli che la prevedono, altrimenti si traducono a parte testo e nota
    const tp = trailParen(c);
    if (tp && !STRONG.concat([': ']).some(sp => splitTop(tp.head, sp).length > 1)) {
      // valgono solo i modelli che prevedono la parentesi o che finiscono con testo fisso
      for (const r of rules) { if (!r.paren && r.endsVar) continue; const m = c.match(r.re); if (m && !m.slice(1).some(g => g && STRONG.some(sp => splitTop(g, sp).length > 1))) return fill(r.en, m, r.kinds); }
      return tr(tp.head) + ' (' + tr(tp.inner) + ')' + tp.tail;
    }
    for (const r of rules) {
      const m = c.match(r.re); if (!m) continue;
      // una parte variabile non attraversa i separatori forti: altrimenti il modello "mangerebbe" una frase composta
      const stop = r.endsVar ? STRONG.concat([': ']) : STRONG; // un modello che finisce con una parte variabile non ingloba "X: Y"
      if (m.slice(1).some(g => g && stop.some(sp => splitTop(g, sp).length > 1))) continue;
      return fill(r.en, m, r.kinds);
    }
    for (const sep of SEPS) {
      const parts = splitTop(c, sep);
      if (parts.length < 2) continue;
      if (sep === ': ') { const a = parts[0], b = parts.slice(1).join(': '); return tr(a) + ': ' + tr(b); }
      return parts.map(p => tr(p)).join(sep === ' OPPURE ' ? ' OR ' : sep);
    }
    // parte finale tra parentesi: "testo (nota)"
    let m = c.match(/^([\s\S]*?\S)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)([.?…]*)$/);
    if (m) return tr(m[1]) + ' (' + tr(m[2]) + ')' + m[3];
    m = c.match(/^\(([\s\S]+)\)$/); if (m) return '(' + tr(m[1]) + ')';
    m = c.match(/^([\s\S]+?)([?….!]+)$/); if (m && (exact.has(m[1]) || rules.some(r => r.re.test(m[1])))) return tr(m[1]) + m[2];
    leafMissing(c);
    return c;
  }
  function trLang(s) { return lang === 'en' ? trEN(s) : s; }
  function tr(s) { return trEN(s); } // uso interno: traduzione sempre in inglese
  function trEN(s) {
    if (s == null) return s;
    s = String(s);
    if (cache.has(s)) return cache.get(s);
    if (s.includes('\n') && s.trim().includes('\n')) { const o = s.split('\n').map(trEN).join('\n'); cache.set(s, o); return o; }
    const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const out = m[1] + core(norm(m[2])) + m[3];
    cache.set(s, out);
    return out;
  }
  // t('testo italiano con {0} e {1}', a, b): per i testi scritti nel codice (alert, conferme)
  function t(it, ...args) { let s = trLang(it); args.forEach((a, i) => { s = s.split('{' + i + '}').join(a); }); return s; }

  // ---------- traduzione della pagina ----------
  function skip(el) { return !el || el.closest && el.closest('script,style,textarea,[translate="no"],.notr'); }
  function doText(n) {
    if (skip(n.parentElement)) return;
    const v = n.nodeValue; if (!v || !/[A-Za-zÀ-ú]/.test(v)) return;
    let orig = ORIG.get(n);
    if (orig == null || (v !== orig && v !== trEN(orig))) { orig = v; ORIG.set(n, v); } // testo cambiato dall'app: nuovo originale
    if (seen) seen.add(norm(orig));
    const want = lang === 'en' ? trEN(orig) : orig;
    if (v !== want) n.nodeValue = want;
  }
  function doAttrs(el) {
    if (!el || el.closest && el.closest('script,style,[translate="no"],.notr')) return;
    let o = ORIGA.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const v = el.getAttribute(a); if (!v) continue;
      if (!o) { o = {}; ORIGA.set(el, o); }
      if (o[a] == null || (v !== o[a] && v !== trEN(o[a]))) o[a] = v;
      if (seen) seen.add(norm(o[a]));
      const want = lang === 'en' ? trEN(o[a]) : o[a];
      if (v !== want) el.setAttribute(a, want);
    }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) doAttrs(root);
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n; while ((n = tw.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }
  let busy = false;
  const obs = typeof MutationObserver !== 'undefined' ? new MutationObserver(list => {
    if (busy) return; busy = true;
    try {
      for (const m of list) {
        if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doAttrs(m.target);
        else m.addedNodes.forEach(walk);
      }
    } finally { busy = false; }
  }) : null;
  function mountToggle() {
    if (!document.getElementById('i18nCss')) {
      const st = document.createElement('style'); st.id = 'i18nCss';
      st.textContent = '.langsel{display:inline-flex;align-items:center;gap:6px}.langsel .lsl{font-size:12px;font-weight:700;opacity:.75}' +
        '.langsel button{border:1px solid #D9BB8E;background:#fff;color:#5B3A22;border-radius:999px;padding:4px 10px;font-weight:800;font-size:12px;cursor:pointer}' +
        '.langsel button.on{background:linear-gradient(180deg,#F8B04F,#E9822B);border-color:#C96E1C;color:#fff}.langsel.lshome{align-self:flex-end;margin-bottom:-4px}';
      document.head.appendChild(st);
    }
    const hp = document.querySelector('.home-panel');
    if (hp) { if (!hp.querySelector('.langsel')) hp.insertBefore(toggle('lshome'), hp.firstChild); return; }
    const nav = document.querySelector('#top nav'); if (nav && !nav.querySelector('.langsel')) nav.appendChild(toggle('inhead'));
  }
  function start() {
    mountToggle();
    walk(document.body); title();
    if (obs) obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    document.documentElement.lang = lang;
  }
  let titleIt = null;
  function title() { if (titleIt == null) titleIt = document.title; document.title = lang === 'en' ? trEN(titleIt) : titleIt; }
  function setLang(l) {
    lang = l === 'en' ? 'en' : 'it';
    try { localStorage.setItem(KEY, lang); } catch (e) { }
    document.documentElement.lang = lang;
    busy = true; try { walk(document.body); title(); } finally { busy = false; }
    document.querySelectorAll('.langsel button').forEach(b => b.classList.toggle('on', b.dataset.lang === lang));
    document.querySelectorAll('.langsel .lsl').forEach(x => x.textContent = lang === 'en' ? 'Language' : 'Lingua');
    window.dispatchEvent(new CustomEvent('langchange', { detail: lang }));
  }
  // selettore IT / EN
  function toggle(extraClass) {
    const d = document.createElement('div'); d.className = 'langsel' + (extraClass ? ' ' + extraClass : ''); d.setAttribute('translate', 'no');
    d.innerHTML = '<span class="lsl">' + (lang === 'en' ? 'Language' : 'Lingua') + '</span>' + [['it', 'IT'], ['en', 'EN']].map(([v, l]) => '<button type="button" data-lang="' + v + '"' + (v === lang ? ' class="on"' : '') + ' title="' + (v === 'it' ? 'Italiano' : 'English') + '">' + l + '</button>').join('');
    d.querySelectorAll('button').forEach(b => b.onclick = () => { setLang(b.dataset.lang); document.querySelectorAll('.langsel .lsl').forEach(x => x.textContent = lang === 'en' ? 'Language' : 'Lingua'); });
    return d;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  return { add, tr: trLang, t, setLang, toggle, get lang() { return lang; }, missing, seen, _rules: rules, _exact: exact };
})();

