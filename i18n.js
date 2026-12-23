/* RoomDesk — traductor español ⇄ inglés compartido por el motor, la landing y la demo.
   El texto se escribe en español en el HTML y en el JS; si el idioma es inglés,
   este archivo lo reemplaza usando diccionarios (frases exactas) y patrones
   (frases con números o nombres). Un MutationObserver traduce también lo que
   las páginas agregan después: avisos, fichas, tablas, calendario…
   El idioma se guarda en localStorage (roomdesk_lang) y lo comparten los tres sitios.

   Diccionarios: cada sitio agrega los suyos con RD_I18N.add({ 'Texto': 'Text' }, [[/patrón/, 'reemplazo']]).
   Para no traducir algo (nombres, notas del huésped): data-no-i18n en el elemento. */
(function () {
  const KEY = 'roomdesk_lang';
  const read = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  let lang = read() === 'en' ? 'en' : 'es';

  const titleEs = { v: null };
  let myTitle = null; // último título que puso el traductor
  const DICT = new Map();
  const PATTERNS = [];
  const WORDS = [];   // reemplazos sueltos dentro de frases (noches, personas…), se aplican al final
  const norm = s => s.replace(/\s+/g, ' ').trim();

  function add(dict = {}, patterns = [], words = []) {
    Object.entries(dict).forEach(([es, en]) => DICT.set(norm(es), en));
    patterns.forEach(p => PATTERNS.push(p));
    words.forEach(w => WORDS.push(w));
    if (lang === 'en' && document.body) { apply(document.body); if (titleEs.v !== null) { myTitle = tr(titleEs.v); document.title = myTitle; } }
  }

  // Traduce un texto: exacto primero, después los patrones (el primero que coincide).
  function tr(text) {
    if (lang !== 'en' || text == null) return text;
    const raw = String(text);
    const key = norm(raw);
    if (!key || !/[A-Za-zÁÉÍÓÚÑáéíóúñ¿¡]/.test(key)) return text;
    let out = one(key);
    if (out === undefined) return text;
    // Conserva los espacios de los bordes (importan entre etiquetas en línea).
    const lead = raw.match(/^\s*/)[0], trail = raw.match(/\s*$/)[0];
    return lead + out + trail;
  }

  const upper = s => s.charAt(0).toUpperCase() + s.slice(1);
  const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
  function exact(key) {
    let out = DICT.get(key);
    if (out !== undefined) return out;
    // Misma frase con la primera letra en otra caja ("a 10 km…" / "A 10 km…").
    const first = key.charAt(0);
    if (first !== first.toUpperCase()) { out = DICT.get(upper(key)); if (out !== undefined) return lower(out); }
    for (const [re, rep] of PATTERNS) {
      re.lastIndex = 0;
      if (re.test(key)) { re.lastIndex = 0; return key.replace(re, rep); }
    }
    return undefined;
  }
  function one(key, depth = 0) {
    let out = exact(key);
    if (out !== undefined) return out;
    // Frases armadas con separadores: se traduce cada parte.
    for (const sep of [' · ', ' → ', ' | ', ': ']) {
      if (depth < 3 && key.includes(sep)) {
        const parts = key.split(sep), done = parts.map(p => (p.trim() ? one(p.trim(), depth + 1) : undefined));
        if (done.some(d => d !== undefined)) return parts.map((p, i) => done[i] !== undefined ? done[i] : p).join(sep);
      }
    }
    // Último recurso: palabras sueltas con números (2 noches → 2 nights).
    let w = key, changed = false;
    for (const [re, rep] of WORDS) { const n = w.replace(re, rep); if (n !== w) { w = n; changed = true; } }
    return changed ? w : undefined;
  }

  // ---------- Recorrer el DOM ----------
  const ORIG = new WeakMap();          // nodo de texto → texto original en español
  const MINE = new WeakMap();          // nodo → último texto que puso el traductor (para no confundirlo con un cambio de la página)
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const skip = el => el && el.closest && el.closest('script, style, textarea, code, [data-no-i18n], [contenteditable="true"]');

  function textNode(n) {
    if (skip(n.parentElement)) return;
    const es = ORIG.has(n) ? ORIG.get(n) : n.nodeValue;
    if (!ORIG.has(n)) ORIG.set(n, es);
    const want = lang === 'en' ? tr(es) : es;
    if (n.nodeValue !== want) { MINE.set(n, want); n.nodeValue = want; }
  }
  // Los atributos de un textarea (placeholder, title) sí se traducen; su contenido no.
  const skipAttrs = el => el && el.closest && el.closest('script, style, code, [data-no-i18n], [contenteditable="true"]');
  function element(el) {
    if (skipAttrs(el)) return;
    ATTRS.forEach(a => {
      if (!el.hasAttribute(a)) return;
      const store = 'data-es-' + a;
      if (!el.hasAttribute(store)) el.setAttribute(store, el.getAttribute(a));
      const es = el.getAttribute(store);
      const want = lang === 'en' ? tr(es) : es;
      if (el.getAttribute(a) !== want) { el.setAttribute('data-mine-' + a, want); el.setAttribute(a, want); }
    });
  }
  function apply(root) {
    if (!root) return;
    if (root.nodeType === 3) return textNode(root);
    if (root.nodeType !== 1) return;
    element(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeType === 3 ? textNode(n) : element(n);
  }

  // Cuando la página cambia un texto ya traducido, ese nuevo texto pasa a ser el original.
  const mo = new MutationObserver(list => {
    list.forEach(m => {
      const t = m.target;
      if (m.type === 'characterData') {
        if (t.nodeValue === MINE.get(t)) return; // fue el traductor
        ORIG.set(t, t.nodeValue); textNode(t);
      } else if (m.type === 'attributes') {
        const a = m.attributeName, v = t.getAttribute(a);
        if (!ATTRS.includes(a) || v === t.getAttribute('data-mine-' + a) || v === t.getAttribute('data-es-' + a)) return;
        t.setAttribute('data-es-' + a, v); element(t);
      } else m.addedNodes.forEach(n => { if (n.nodeType === 3) { ORIG.set(n, n.nodeValue); MINE.delete(n); } apply(n); });
    });
  });

  // ---------- Idioma ----------
  function setLang(next, save = true) {
    lang = next === 'en' ? 'en' : 'es';
    if (save) try { localStorage.setItem(KEY, lang); } catch (e) { }
    document.documentElement.lang = lang;
    if (titleEs.v === null) titleEs.v = document.title;
    myTitle = lang === 'en' ? tr(titleEs.v) : titleEs.v;
    document.title = myTitle;
    apply(document.body);
    document.querySelectorAll('[data-lang-toggle]').forEach(paintToggle);
    document.dispatchEvent(new CustomEvent('rd:lang', { detail: lang }));
  }
  function paintToggle(b) {
    b.innerHTML = '<span data-no-i18n class="lg-opt' + (lang === 'es' ? ' on' : '') + '">ES</span><span data-no-i18n class="lg-opt' + (lang === 'en' ? ' on' : '') + '">EN</span>';
    b.setAttribute('aria-label', lang === 'en' ? 'Cambiar a español' : 'Switch to English');
    b.setAttribute('data-es-aria-label', b.getAttribute('aria-label'));
  }
  // Si otro sitio (o pestaña) cambia el idioma, se sigue.
  addEventListener('storage', e => { if (e.key === KEY) setLang(read(), false); });

  function style() {
    if (document.getElementById('rd-i18n-style')) return;
    const st = document.createElement('style');
    st.id = 'rd-i18n-style';
    st.textContent = `[data-lang-toggle]{display:inline-flex;align-items:center;gap:2px;height:36px;padding:3px;border:1px solid rgba(127,140,150,.35);border-radius:99px;background:transparent;color:inherit;font:700 12px/1 Inter,system-ui,sans-serif;letter-spacing:.04em;cursor:pointer}
[data-lang-toggle] .lg-opt{display:grid;place-items:center;min-width:30px;height:28px;border-radius:99px;opacity:.65}
[data-lang-toggle] .lg-opt.on{opacity:1;background:#2b6488;color:#F5EEDD}
[data-lang-toggle]:focus-visible{outline:3px solid #86b3cf;outline-offset:2px}`;
    document.head.append(st);
  }
  function start() {
    style();
    titleEs.v = document.title;
    document.querySelectorAll('[data-lang-toggle]').forEach(b => {
      paintToggle(b);
      b.addEventListener('click', () => setLang(lang === 'en' ? 'es' : 'en'));
    });
    if (lang === 'en') setLang('en', false); else document.documentElement.lang = 'es';
    mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Si la página cambia su título (por ejemplo, con el nombre del hotel), se traduce también.
    myTitle = document.title;
    const te = document.querySelector('title');
    if (te) new MutationObserver(() => {
      if (document.title === myTitle) return;
      titleEs.v = document.title;
      myTitle = lang === 'en' ? tr(titleEs.v) : titleEs.v;
      if (document.title !== myTitle) document.title = myTitle;
    }).observe(te, { childList: true, characterData: true, subtree: true });
    if (lang === 'en' && te) { myTitle = tr(titleEs.v); document.title = myTitle; }
  }
  // Espera a que carguen todos los scripts (también los diccionarios que vienen después).
  if (document.readyState === 'complete') start(); else document.addEventListener('DOMContentLoaded', start);

  // ---------- Diccionario común ----------
  const DAYS_S = { dom: 'Sun', lun: 'Mon', mar: 'Tue', 'mié': 'Wed', jue: 'Thu', vie: 'Fri', 'sáb': 'Sat' };
  const MON_S = { ene: 'Jan', feb: 'Feb', mar: 'Mar', abr: 'Apr', may: 'May', jun: 'Jun', jul: 'Jul', ago: 'Aug', sep: 'Sep', oct: 'Oct', nov: 'Nov', dic: 'Dec' };
  const MON_L = { enero: 'January', febrero: 'February', marzo: 'March', abril: 'April', mayo: 'May', junio: 'June', julio: 'July', agosto: 'August', septiembre: 'September', octubre: 'October', noviembre: 'November', diciembre: 'December' };
  add({
    'Saltar al contenido': 'Skip to content',
    'Cambiar entre modo claro y oscuro': 'Switch between light and dark mode',
    'Entrar a la demo': 'Try the demo',
    'Hoy': 'Today', 'Dom': 'Sun', 'Lun': 'Mon', 'Mar': 'Tue', 'Mié': 'Wed', 'Jue': 'Thu', 'Vie': 'Fri', 'Sáb': 'Sat',
    'Do': 'Su', 'Lu': 'Mo', 'Ma': 'Tu', 'Mi': 'We', 'Ju': 'Th', 'Vi': 'Fr', 'Sá': 'Sa',
    'Doble': 'Double', 'Triple': 'Triple', 'Cuádruple': 'Quadruple', 'Quíntuple': 'Quintuple', 'Suite': 'Suite', 'Semi': 'Semi-private', 'Dorm': 'Dorm',
    'Confirmada': 'Confirmed', 'Pendiente': 'Pending', 'Cancelada': 'Cancelled', 'Pendiente de confirmar': 'Awaiting confirmation',
    'Guatemala': 'Guatemala', 'Limpia': 'Clean', 'Sucia': 'Dirty', 'Disponible': 'Available', 'Ocupada': 'Occupied', 'Mantenimiento': 'Maintenance', 'En mantenimiento': 'Under maintenance',
    'Habitación': 'Room', 'Habitaciones': 'Rooms', 'Huésped': 'Guest', 'Huéspedes': 'Guests', 'Reservas': 'Bookings', 'Consumos': 'Charges', 'Historial': 'History', 'Reportes': 'Reports',
  }, [
    [/^(dom|lun|mar|mié|jue|vie|sáb) (\d{1,2}) (ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)$/, (m, d, n, mo) => `${DAYS_S[d]} ${MON_S[mo]} ${n}`],
    [/^(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre) de (\d{4})$/, (m, d, mo, y) => `${MON_L[mo]} ${d}, ${y}`],
    [/^(\d{1,2}) (ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)$/, (m, d, mo) => `${MON_S[mo]} ${d}`],
  ]);

  window.RD_I18N = { add, tr, setLang, get lang() { return lang; }, apply };
})();
