// Panel de recepción de RoomDesk: login contra la API en C# y calendario (Gantt) con drag & drop.
//
// Cómo funciona el arrastre:
//   1. El recepcionista agarra una barra (mouse: click y arrastrar; celular: mantener presionado; teclado: Enter).
//   2. Mientras se mueve, la barra muestra dónde caería y avisa en rojo si choca con otra reserva.
//   3. Al soltar, la barra se queda donde cayó (optimista) y se manda PATCH /reservas/{id} con la versión que tenía.
//   4. El servidor decide: si acepta, guardamos la versión nueva; si responde 409 (ocupada o desactualizada),
//      la barra vuelve a su lugar y mostramos el "title" que mandó la API.
'use strict';

(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  const API = ($('meta[name="roomdesk-api"]')?.content || '').replace(/\/+$/, '');
  const login = $('[data-login]'), form = $('form', login), loginError = $('.login-error', login);
  const app = $('[data-app]'), scroll = $('[data-scroll]'), gantt = $('[data-gantt]');
  const info = $('[data-info]'), announce = $('[data-announce]'), toastBox = $('[data-toast]'), rango = $('[data-range]');
  const dlgReservar = $('[data-reservar]'), dlgConfirmar = $('[data-confirmar]'), botonCancelar = $('[data-cancel]');

  // ---------- Sesión (tokens de ASP.NET Core Identity) ----------
  const CLAVE = 'roomdesk_sesion';
  const sesion = {
    get() { try { return JSON.parse(localStorage.getItem(CLAVE)); } catch (e) { return null; } },
    set(t) { try { t ? localStorage.setItem(CLAVE, JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken })) : localStorage.removeItem(CLAVE); } catch (e) { } },
  };

  class ApiError extends Error {
    constructor(status, mensaje, motivo) { super(mensaje); this.status = status; this.motivo = motivo; }
  }

  async function llamar(ruta, { method = 'GET', body, reintentar = true } = {}) {
    const s = sesion.get();
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (s?.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
    let res;
    try {
      res = await fetch(API + ruta, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new ApiError(0, 'No hay conexión con RoomDesk. Revisá el internet e intentá de nuevo.');
    }
    // El access token dura 1 hora: si venció, pedimos otro con el refresh token y repetimos una vez.
    if (res.status === 401 && reintentar && s?.refreshToken && await refrescar(s.refreshToken)) return llamar(ruta, { method, body, reintentar: false });
    if (res.status === 401) { salir('Tu sesión venció. Entrá de nuevo.'); throw new ApiError(401, 'Tu sesión venció.'); }
    if (!res.ok) {
      // Los errores de la API son ProblemDetails: "title" es el mensaje para el recepcionista.
      let p = {};
      try { p = await res.json(); } catch (e) { }
      throw new ApiError(res.status, p.title || `La API respondió ${res.status}.`, p.motivo);
    }
    return res.status === 204 ? null : res.json();
  }

  async function refrescar(refreshToken) {
    try {
      const r = await fetch(API + '/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) });
      if (!r.ok) return false;
      sesion.set(await r.json());
      return true;
    } catch (e) { return false; }
  }

  function mostrarLogin(mensaje = '') {
    app.hidden = true;
    login.hidden = false;
    loginError.textContent = mensaje;
    form.email.focus();
  }

  function salir(mensaje) {
    sesion.set(null);
    S.reservas = [];
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    limpiarSeleccion();
    mostrarLogin(mensaje);
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const email = form.email.value.trim(), password = form.password.value;
    if (!email || !password) { loginError.textContent = 'Escribí tu correo y tu contraseña.'; return; }
    const boton = $('button', form);
    boton.disabled = true;
    loginError.textContent = '';
    try {
      const r = await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      if (!r.ok) {
        let p = {};
        try { p = await r.json(); } catch (er) { }
        loginError.textContent = p.detail === 'LockedOut' ? 'Demasiados intentos. Esperá unos minutos e intentá de nuevo.' : 'Correo o contraseña incorrectos.';
        return;
      }
      sesion.set(await r.json());
      form.password.value = '';
      await abrir();
    } catch (er) {
      loginError.textContent = 'No hay conexión con RoomDesk. Revisá el internet e intentá de nuevo.';
    } finally {
      boton.disabled = false;
    }
  });

  // ---------- Fechas ----------
  // Las fechas de la API son "YYYY-MM-DD" (DateOnly). Adentro trabajamos con números de día (días desde 1970, en UTC):
  // sumar o restar días es aritmética simple y no hay sorpresas con zonas horarias.
  const DIA = 864e5;
  const aNum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / DIA; };
  const aIso = n => new Date(n * DIA).toISOString().slice(0, 10);
  const hoy = () => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DIA; };
  const fecha = n => new Date(n * DIA);
  const SEM = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const corta = n => { const d = fecha(n); return `${SEM[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  const noches = (a, b) => `${b - a} noche${b - a === 1 ? '' : 's'}`;
  const quetzales = n => `Q${n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
  const dolares = n => `US$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  /** "Q1,050 (US$135.48)"; sin dólares si el hotel no puso el tipo de cambio. */
  const monto = (total, usd) => quetzales(total) + (usd == null ? '' : ` (${dolares(usd)})`);
  const ORIGEN = { Directa: 'Directa', Booking: 'Booking.com', Airbnb: 'Airbnb' };

  // ---------- Estado ----------
  const MIN_DIAS = 14;
  let DIAS = MIN_DIAS; // se agranda para llenar pantallas anchas
  const MARGEN = 31; // días extra que pedimos a cada lado para detectar choques fuera de pantalla
  const S = {
    inicio: hoy() - 2, tipos: new Map(), habitaciones: [], reservas: [],
    filas: [], filaDe: new Map(), filaLibre: null, m: null, capa: null,
    seleccion: null, presion: null, arrastre: null, guardando: 0, recargarLuego: false, pedido: 0,
    vista: 'calendario', // o 'tarifas' (tarifas.js); las dos comparten S.inicio
  };

  async function abrir() {
    if (!sesion.get()) { mostrarLogin(); return; }
    login.hidden = true;
    app.hidden = false;
    await recargar();
  }

  /** Recarga la pantalla que se está viendo. */
  const recargar = () => S.vista === 'tarifas' ? window.RDPanel.tarifas.cargar() : cargar();

  async function cargar() {
    if (S.vista !== 'calendario') return;
    // Nunca recargamos en medio de un arrastre o de un guardado: cambiaría la reserva debajo del dedo.
    if (S.arrastre || S.presion || S.guardando) { S.recargarLuego = true; return; }
    const pedido = ++S.pedido; // si llegan dos respuestas cruzadas, vale solo la del último pedido
    const desde = aIso(S.inicio - MARGEN), hasta = aIso(S.inicio + DIAS + MARGEN);
    try {
      const [tipos, habitaciones, reservas] = await Promise.all([
        llamar('/tipos'), llamar('/habitaciones'), llamar(`/reservas?desde=${desde}&hasta=${hasta}`),
      ]);
      if (pedido !== S.pedido || S.vista !== 'calendario') return;
      if (S.arrastre || S.presion || S.guardando) { S.recargarLuego = true; return; }
      S.tipos = new Map(tipos.map(t => [t.id, t]));
      const esDorm = h => S.tipos.get(h.tipoHabitacionId)?.clase === 'Dormitorio' ? 1 : 0;
      S.habitaciones = habitaciones.sort((a, b) => esDorm(a) - esDorm(b) || a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
      S.reservas = reservas;
      dibujar();
      if (S.seleccion) {
        // La reserva elegida pudo cambiar, o pudo cancelarla otra persona.
        const r = S.reservas.find(x => x.id === S.seleccion);
        r ? seleccionar(r) : limpiarSeleccion();
      }
    } catch (e) {
      if (pedido === S.pedido && e.status !== 401) avisar(e.message, true);
    }
  }

  // ---------- Medidas y filas ----------
  function medidas() {
    const cs = getComputedStyle(gantt), px = v => parseFloat(cs.getPropertyValue(v));
    return { col: px('--col'), label: px('--label'), row: px('--row'), group: px('--group') };
  }

  /** Reparte las reservas sin asignar en carriles para que no se encimen. */
  function carriles(reservas) {
    const fines = [], mapa = new Map();
    [...reservas].sort((a, b) => aNum(a.entrada) - aNum(b.entrada)).forEach(r => {
      let i = fines.findIndex(f => f <= aNum(r.entrada));
      if (i < 0) { i = fines.length; fines.push(0); }
      fines[i] = aNum(r.salida);
      mapa.set(r.id, i);
    });
    return { mapa, total: Math.max(1, fines.length) };
  }

  /** Filas del Gantt: "Sin asignar" (si hay), cada habitación privada, y cada dorm con una fila por cama. */
  function armarFilas() {
    const M = S.m, filas = [];
    let top = 0;
    const libres = S.reservas.filter(r => !r.unidadId);
    if (libres.length) {
      const c = carriles(libres);
      filas.push({ tipo: 'libre', unidadId: null, top, alto: M.row * c.total, carril: c.mapa, nombre: 'Sin asignar', sub: `${libres.length} reserva${libres.length === 1 ? '' : 's'}`, activa: true });
      top += M.row * c.total;
    }
    for (const h of S.habitaciones) {
      const t = S.tipos.get(h.tipoHabitacionId);
      if (t?.clase === 'Dormitorio') {
        filas.push({ tipo: 'grupo', top, alto: M.group, nombre: h.nombre, sub: t.nombre });
        top += M.group;
        for (const u of h.unidades) {
          filas.push({ tipo: 'unidad', unidadId: u.id, activa: u.activa, top, alto: M.row, nombre: u.nombre, sub: h.nombre, lugar: `${h.nombre} · ${u.nombre}`, tipoHab: t });
          top += M.row;
        }
      } else if (h.unidades[0]) {
        const u = h.unidades[0];
        filas.push({ tipo: 'unidad', unidadId: u.id, activa: u.activa, top, alto: M.row, nombre: h.nombre, sub: t?.nombre || '', lugar: `la ${h.nombre}`, tipoHab: t });
        top += M.row;
      }
    }
    return filas;
  }

  const filaDe = unidadId => unidadId ? S.filaDe.get(unidadId) : S.filaLibre;
  const lugar = unidadId => filaDe(unidadId)?.lugar || (unidadId ? 'otra habitación' : 'sin asignar');

  /** Dónde va la barra de una reserva (con la unidad y fechas dadas) en píxeles, recortada al rango visible. */
  function posicion(r, unidadId, a, b) {
    const fila = filaDe(unidadId);
    if (!fila) return null;
    const fin = S.inicio + DIAS, desde = Math.max(a, S.inicio), hasta = Math.min(b, fin);
    const carril = fila.tipo === 'libre' ? (fila.carril.get(r.id) ?? 0) : 0;
    return {
      fila, visible: hasta > desde, corteIzq: a < S.inicio, corteDer: b > fin,
      left: (desde - S.inicio) * S.m.col + 2, width: Math.max(0, (hasta - desde) * S.m.col - 4), top: fila.top + carril * S.m.row,
    };
  }

  // ---------- Dibujo ----------
  function dibujar() {
    S.m = medidas();
    DIAS = Math.max(MIN_DIAS, Math.floor((scroll.clientWidth - S.m.label) / S.m.col));
    gantt.style.setProperty('--days', DIAS);
    S.filas = armarFilas();
    S.filaDe = new Map(S.filas.filter(f => f.tipo === 'unidad').map(f => [f.unidadId, f]));
    S.filaLibre = S.filas.find(f => f.tipo === 'libre') || null;
    const h = hoy(), frag = document.createDocumentFragment();

    const cabeza = el('div', 'p-head');
    cabeza.append(el('div', 'p-corner', 'Habitación'));
    for (let i = 0; i < DIAS; i++) {
      const n = S.inicio + i, d = fecha(n), c = el('div');
      if (n === h) c.classList.add('is-today');
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6) c.classList.add('is-weekend');
      c.append(el('small', '', n === h ? 'Hoy' : SEM[d.getUTCDay()]), String(d.getUTCDate()));
      cabeza.append(c);
    }
    frag.append(cabeza);

    if (!S.filas.length) frag.append(el('p', 'p-empty', 'Este hotel todavía no tiene habitaciones cargadas.'));
    for (const f of S.filas) {
      const fila = el('div', 'p-row' + (f.tipo === 'grupo' ? ' is-group' : f.tipo === 'libre' ? ' is-free' : f.activa ? ' is-unit' : ' is-off'));
      fila.style.height = `${f.alto}px`;
      const etiqueta = el('div', 'p-label', f.nombre);
      etiqueta.append(el('small', '', f.tipo === 'unidad' && !f.activa ? 'Fuera de servicio' : f.sub));
      fila.append(etiqueta);
      f.el = fila;
      frag.append(fila);
    }

    const t = h - S.inicio;
    if (t >= 0 && t < DIAS && S.filas.length) {
      const col = el('div', 'p-today-col');
      col.style.left = `${S.m.label + t * S.m.col}px`;
      frag.append(col);
    }

    S.capa = el('div', 'p-bars');
    for (const r of S.reservas) { const b = barra(r); if (b) S.capa.append(b); }
    frag.append(S.capa);
    gantt.replaceChildren(frag);

    if (S.vista === 'calendario') mostrarRango(S.inicio, S.inicio + DIAS - 1);
  }

  function mostrarRango(desde, hasta) {
    const a = fecha(desde), z = fecha(hasta);
    rango.textContent = `${a.getUTCDate()} ${MES[a.getUTCMonth()]} – ${z.getUTCDate()} ${MES[z.getUTCMonth()]} ${z.getUTCFullYear()}`;
  }

  function barra(r) {
    const p = posicion(r, r.unidadId, aNum(r.entrada), aNum(r.salida));
    if (!p || !p.visible) return null;
    const b = el('button', 'bar');
    b.type = 'button';
    b.dataset.id = r.id;
    b.dataset.o = r.origen;
    const a = aNum(r.entrada), z = aNum(r.salida), h = hoy();
    b.classList.toggle('is-now', a <= h && h < z);
    b.classList.toggle('is-past', z <= h);
    b.classList.toggle('is-free', !r.unidadId);
    b.classList.toggle('is-saving', !!r._guardando);
    b.classList.toggle('is-selected', S.seleccion === r.id);
    const izq = el('i', 'h-l'), der = el('i', 'h-r');
    izq.setAttribute('aria-hidden', 'true');
    der.setAttribute('aria-hidden', 'true');
    b.append(izq, el('span', '', r.huesped), el('small', '', r.origen === 'Directa' ? `${z - a}n` : `${z - a}n · ${r.origen}`), der);
    b.setAttribute('aria-label', `${descripcion(r)} Enter para moverla.`);
    colocar(b, p);
    b.classList.toggle('is-short', p.width < 150); // en barras cortas, el nombre va primero
    return b;
  }

  function colocar(b, p) {
    b.style.left = `${p.left}px`;
    b.style.top = `${p.top}px`;
    b.style.width = `${p.width}px`;
    b.classList.toggle('cut-l', p.corteIzq);
    b.classList.toggle('cut-r', p.corteDer);
  }

  function descripcion(r) {
    const a = aNum(r.entrada), z = aNum(r.salida);
    return `${r.huesped}, ${lugar(r.unidadId)}: entra el ${corta(a)} y sale el ${corta(z)}, ${noches(a, z)}. ${ORIGEN[r.origen] || r.origen}.`;
  }

  function seleccionar(r) {
    S.seleccion = r.id;
    gantt.querySelectorAll('.bar.is-selected').forEach(b => b.classList.remove('is-selected'));
    gantt.querySelector(`.bar[data-id="${r.id}"]`)?.classList.add('is-selected');
    const a = aNum(r.entrada), z = aNum(r.salida), h = hoy();
    const estado = z <= h ? 'Ya salió.' : a <= h ? 'Está en casa.' : a === h + 1 ? 'Llega mañana.' : 'Por llegar.';
    info.replaceChildren(el('b', '', r.huesped), ` · ${lugar(r.unidadId)} · entra el ${corta(a)}, sale el ${corta(z)} · ${noches(a, z)} · ${ORIGEN[r.origen] || r.origen} · ${r.total == null ? 'sin precio' : `total ${monto(r.total, r.totalUsd)}`}. ${estado}`);
    botonCancelar.hidden = z <= h; // una estadía que ya terminó es historial
  }

  function limpiarSeleccion() {
    S.seleccion = null;
    gantt.querySelectorAll('.bar.is-selected').forEach(b => b.classList.remove('is-selected'));
    info.textContent = 'Tocá una reserva para ver sus datos.';
    botonCancelar.hidden = true;
  }

  // ---------- Choques (chequeo rápido en el navegador; el que decide es el servidor) ----------
  function choque(r, c) {
    if (!c.unidadId) return null; // "Sin asignar" nunca choca
    const fila = S.filaDe.get(c.unidadId);
    if (fila && !fila.activa) return `${fila.lugar} está fuera de servicio`;
    const otra = S.reservas.find(x => x.id !== r.id && x.unidadId === c.unidadId && aNum(x.entrada) < c.b && c.a < aNum(x.salida));
    return otra ? `Ocupada por ${otra.huesped}` : null;
  }

  // ---------- Arrastre (compartido por mouse, dedo y teclado) ----------
  let globo = null, autoScroll = 0;

  function empezar(r, b, modo, extra = {}) {
    const orig = { unidadId: r.unidadId, a: aNum(r.entrada), b: aNum(r.salida) };
    S.arrastre = { r, b, modo, orig, act: { ...orig }, filaMarcada: null, ...extra };
    b.classList.add('is-dragging');
    scroll.classList.add('is-dragging');
    globo = el('div', 'p-tip');
    document.body.append(globo);
    seleccionar(r);
    pintar();
  }

  function pintar() {
    const d = S.arrastre;
    const p = posicion(d.r, d.act.unidadId, d.act.a, d.act.b);
    if (!p) return;
    colocar(d.b, p);
    d.b.style.visibility = p.visible ? '' : 'hidden';
    const c = choque(d.r, d.act);
    d.b.classList.toggle('is-bad', !!c);
    if (d.filaMarcada !== p.fila) {
      d.filaMarcada?.el.classList.remove('is-target', 'is-bad');
      d.filaMarcada = p.fila;
    }
    p.fila.el.classList.add('is-target');
    p.fila.el.classList.toggle('is-bad', !!c);

    const cambiaTipo = p.fila.tipoHab && p.fila.tipoHab.id !== d.r.tipoHabitacionId ? ` · pasa a ${p.fila.tipoHab.nombre}` : '';
    const texto = c || `${p.fila.tipo === 'libre' ? 'Sin asignar' : p.fila.lugar.replace(/^la /, '')} · ${corta(d.act.a)} → ${corta(d.act.b)} · ${noches(d.act.a, d.act.b)}${cambiaTipo}`;
    globo.textContent = texto;
    globo.classList.toggle('is-bad', !!c);
    // El globito va arriba de la barra, centrado en el puntero, sin salirse de la pantalla.
    const caja = d.b.getBoundingClientRect(), ancho = globo.offsetWidth;
    const x = (d.teclado ? caja.left + caja.width / 2 : d.x) - ancho / 2;
    globo.style.left = `${Math.min(window.innerWidth - ancho - 8, Math.max(8, x))}px`;
    globo.style.top = `${Math.max(caja.top, 40)}px`;
    return texto;
  }

  function terminar() {
    const d = S.arrastre;
    if (!d) return null;
    cancelAnimationFrame(autoScroll);
    d.b.classList.remove('is-dragging', 'is-bad');
    d.b.style.visibility = '';
    d.filaMarcada?.el.classList.remove('is-target', 'is-bad');
    scroll.classList.remove('is-dragging');
    globo?.remove();
    globo = null;
    S.arrastre = null;
    return d;
  }

  function cancelar(mensaje) {
    const d = terminar();
    if (!d) return;
    colocar(d.b, posicion(d.r, d.orig.unidadId, d.orig.a, d.orig.b));
    if (mensaje) decir(mensaje);
    despues();
  }

  /** Si llegó un pedido de recarga mientras se arrastraba o guardaba, lo hacemos ahora. */
  function despues() {
    if (S.recargarLuego && !S.guardando && !S.arrastre && !S.presion) { S.recargarLuego = false; cargar(); }
  }

  function soltar() {
    const d = terminar();
    if (!d) return;
    const { r, orig, act } = d;
    if (act.a === orig.a && act.b === orig.b && act.unidadId === orig.unidadId) {
      colocar(d.b, posicion(r, orig.unidadId, orig.a, orig.b));
      if (d.teclado) decir('Sin cambios.');
      despues();
      return;
    }
    const c = choque(r, act);
    if (c) {
      colocar(d.b, posicion(r, orig.unidadId, orig.a, orig.b));
      avisar(`${c}. La reserva volvió a su lugar.`, true);
      despues();
      return;
    }
    guardar(r, act, d.teclado);
  }

  async function guardar(r, act, enfocar) {
    const antes = { unidadId: r.unidadId, entrada: r.entrada, salida: r.salida, version: r.version, total: r.total };
    const pedido = { unidadId: act.unidadId, entrada: aIso(act.a), salida: aIso(act.b), version: r.version };
    // Optimista: la barra se queda donde la soltaron mientras el servidor responde.
    Object.assign(r, { unidadId: act.unidadId, entrada: pedido.entrada, salida: pedido.salida, _guardando: true });
    S.guardando++;
    dibujar();
    try {
      const nueva = await llamar(`/reservas/${r.id}`, { method: 'PATCH', body: pedido });
      Object.assign(r, nueva);
      avisar(`Listo: ${r.huesped} quedó en ${lugar(r.unidadId)}, del ${corta(act.a)} al ${corta(act.b)}.${r.total != null && r.total !== antes.total ? ` Nuevo total: ${monto(r.total, r.totalUsd)}.` : ''}`);
    } catch (e) {
      Object.assign(r, antes);
      if (e.motivo === 'Desactualizada') {
        // Otro recepcionista la cambió mientras tanto: traemos la versión nueva en vez de pisarla.
        avisar('Otra persona cambió esta reserva hace un momento. Ya te mostramos cómo quedó; probá de nuevo si hace falta.', true);
        S.recargarLuego = true;
      } else {
        avisar(`${e.message} La reserva volvió a su lugar.`, true);
      }
    } finally {
      delete r._guardando;
      S.guardando--;
      dibujar();
      seleccionar(r);
      if (enfocar) gantt.querySelector(`.bar[data-id="${r.id}"]`)?.focus();
      despues();
    }
  }

  // ---------- Mouse y dedo (Pointer Events) ----------
  const reservaDe = b => S.reservas.find(r => r.id === b?.dataset.id);

  gantt.addEventListener('pointerdown', e => {
    const b = e.target.closest('.bar');
    // Mientras se guarda un cambio no dejamos agarrar otra: el dibujo se va a rehacer con la respuesta.
    if (!b || S.arrastre || S.presion || S.guardando) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const r = reservaDe(b);
    if (!r) return;
    const modo = e.target.classList.contains('h-l') ? 'entrada' : e.target.classList.contains('h-r') ? 'salida' : 'mover';
    const p = { r, b, modo, id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, sx0: scroll.scrollLeft, sy0: scroll.scrollTop, tactil: e.pointerType === 'touch', listo: false };
    S.presion = p;
    if (p.tactil) {
      // En el celular, un toque normal hace scroll; mantener presionado un momento agarra la reserva.
      p.timer = setTimeout(() => arrancar(p), 300);
    } else {
      e.preventDefault(); // que no seleccione texto
    }
  });

  function arrancar(p) {
    if (S.presion !== p) return;
    p.listo = true;
    try { p.b.setPointerCapture(p.id); } catch (e) { }
    if (p.tactil) navigator.vibrate?.(12);
    empezar(p.r, p.b, p.modo, { x: p.x, y: p.y, x0: p.x0, sx0: p.sx0, sy0: p.sy0 });
    bucleAutoScroll();
  }

  window.addEventListener('pointermove', e => {
    const p = S.presion;
    if (!p || e.pointerId !== p.id) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (!p.listo) {
      const lejos = Math.hypot(p.x - p.x0, p.y - p.y0);
      if (p.tactil) { if (lejos > 8) { clearTimeout(p.timer); S.presion = null; despues(); } return; }
      if (lejos < 4) return;
      arrancar(p);
    }
    seguirPuntero();
  });

  window.addEventListener('pointerup', e => {
    const p = S.presion;
    if (!p || e.pointerId !== p.id) return;
    clearTimeout(p.timer);
    S.presion = null;
    if (p.listo) {
      recienSoltada = true; // el click que llega al soltar no es para reservar
      setTimeout(() => { recienSoltada = false; }, 0);
      soltar();
    }
    else { seleccionar(p.r); despues(); }
  });

  window.addEventListener('pointercancel', e => {
    const p = S.presion;
    if (!p || e.pointerId !== p.id) return;
    clearTimeout(p.timer);
    S.presion = null;
    if (p.listo) cancelar();
    else despues();
  });

  // Mientras se arrastra con el dedo, la pantalla no debe hacer scroll ni mostrar el menú de copiar.
  scroll.addEventListener('touchmove', e => { if (S.arrastre) e.preventDefault(); }, { passive: false });
  gantt.addEventListener('contextmenu', e => { if (e.target.closest('.bar')) e.preventDefault(); });

  /** Traduce la posición del puntero a días y fila. */
  function seguirPuntero() {
    const d = S.arrastre;
    if (!d || d.teclado) return;
    d.x = S.presion?.x ?? d.x;
    d.y = S.presion?.y ?? d.y;
    const dx = (d.x - d.x0) + (scroll.scrollLeft - d.sx0);
    const dias = Math.round(dx / S.m.col);
    const o = d.orig;
    if (d.modo === 'mover') {
      const f = filaBajo(d.y);
      d.act = { unidadId: f ? f.unidadId : d.act.unidadId, a: o.a + dias, b: o.b + dias };
    } else if (d.modo === 'entrada') {
      d.act = { ...d.act, a: Math.min(o.a + dias, o.b - 1) };
    } else {
      d.act = { ...d.act, b: Math.max(o.b + dias, o.a + 1) };
    }
    pintar();
  }

  /** La fila (habitación, cama o "sin asignar") que está bajo la coordenada Y de la pantalla. */
  function filaBajo(y) {
    const top = S.capa.getBoundingClientRect().top, rel = y - top;
    return S.filas.find(f => f.tipo !== 'grupo' && rel >= f.top && rel < f.top + f.alto) || null;
  }

  // Si el puntero llega al borde, el calendario se desplaza solo.
  function bucleAutoScroll() {
    const paso = () => {
      const d = S.arrastre;
      if (!d || d.teclado) return;
      const caja = scroll.getBoundingClientRect(), borde = 48, vel = 14;
      const vx = d.x < caja.left + S.m.label + borde ? -vel : d.x > caja.right - borde ? vel : 0;
      const vy = d.y < caja.top + 52 + borde * .6 ? -vel : d.y > caja.bottom - borde * .6 ? vel : 0;
      if (vx || vy) {
        const antes = [scroll.scrollLeft, scroll.scrollTop];
        scroll.scrollBy(vx, vy);
        if (antes[0] !== scroll.scrollLeft || antes[1] !== scroll.scrollTop) seguirPuntero();
      }
      autoScroll = requestAnimationFrame(paso);
    };
    autoScroll = requestAnimationFrame(paso);
  }

  // ---------- Teclado ----------
  // Enter o Espacio agarra la reserva; flechas la mueven; Shift + ←/→ cambia la salida; Enter suelta; Escape cancela.
  gantt.addEventListener('keydown', e => {
    const b = e.target.closest?.('.bar');
    if (!b) return;
    const d = S.arrastre;
    if (!d) {
      if ((e.key === 'Enter' || e.key === ' ') && !S.guardando) {
        e.preventDefault();
        const r = reservaDe(b);
        if (!r) return;
        empezar(r, b, 'mover', { teclado: true });
        b.classList.add('is-picked');
        decir(`Moviendo a ${r.huesped}. Flechas para mover, Shift más flechas para cambiar la salida, Enter para soltar, Escape para cancelar.`);
      }
      return;
    }
    if (!d.teclado) return;
    const a = { ...d.act };
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const paso = e.key === 'ArrowLeft' ? -1 : 1;
      if (e.shiftKey) a.b = Math.max(a.a + 1, a.b + paso);
      else { a.a += paso; a.b += paso; }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const lista = S.filas.filter(f => f.tipo !== 'grupo');
      const i = lista.indexOf(filaDe(a.unidadId)) + (e.key === 'ArrowUp' ? -1 : 1);
      if (i < 0 || i >= lista.length) { e.preventDefault(); return; }
      a.unidadId = lista[i].unidadId;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      b.classList.remove('is-picked');
      soltar();
      return;
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      b.classList.remove('is-picked');
      cancelar('Movimiento cancelado. La reserva quedó donde estaba.');
      return;
    } else return;
    e.preventDefault();
    // Con teclado no salimos del rango visible: primero se cambia de semana.
    if (a.b <= S.inicio || a.a >= S.inicio + DIAS) return;
    d.act = a;
    decir(pintar());
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  gantt.addEventListener('focusout', e => {
    if (S.arrastre?.teclado && e.target === S.arrastre.b && !S.guardando) { e.target.classList.remove('is-picked'); cancelar(); }
  });

  // ---------- Reserva nueva ----------
  const formReserva = $('form', dlgReservar), errorReserva = $('.d-error', dlgReservar);
  const resultados = $('[data-resultados]'), notaHuesped = $('[data-huesped]'), camposNuevo = $('[data-nuevo]');
  let huesped = null; // el huésped elegido de la lista; null = se crea uno con lo que está escrito
  let recienSoltada = false, timerBuscar = 0, busqueda = 0;

  function abrirReserva({ unidadId = null, dia = hoy() } = {}) {
    if (!S.habitaciones.length) { avisar('Todavía no hay habitaciones para reservar.', true); return; }
    formReserva.reset();
    errorReserva.textContent = '';
    elegirHuesped(null);
    formReserva.entrada.value = aIso(dia);
    formReserva.salida.value = aIso(dia + 1);
    formReserva.salida.min = aIso(dia + 1);
    llenarLugares(unidadId ? `u:${unidadId}` : '');
    dlgReservar.showModal();
    formReserva.nombre.focus();
  }

  /** Lista de lugares por tipo, con los ocupados deshabilitados para las fechas elegidas. */
  function llenarLugares(elegido) {
    const f = formReserva, a = f.entrada.value && aNum(f.entrada.value), b = f.salida.value && aNum(f.salida.value);
    const grupos = [...S.tipos.values()].map(t => {
      const g = el('optgroup');
      g.label = t.nombre;
      for (const fila of S.filas) {
        if (fila.tipo !== 'unidad' || fila.tipoHab?.id !== t.id || !fila.activa) continue;
        const ocupada = a && b && choque({}, { unidadId: fila.unidadId, a, b });
        const o = new Option(fila.lugar.replace(/^la /, '') + (ocupada ? ' · ocupada' : ''), `u:${fila.unidadId}`);
        o.dataset.tipo = t.id;
        o.disabled = !!ocupada;
        g.append(o);
      }
      if (!g.children.length) return null;
      const sin = new Option(`${t.nombre}, sin asignar todavía`, `t:${t.id}`);
      sin.dataset.tipo = t.id;
      g.append(sin);
      return g;
    }).filter(Boolean);
    const vacia = new Option('Elegí dónde se queda', '');
    f.lugar.replaceChildren(vacia, ...grupos);
    f.lugar.value = elegido;
    if (f.lugar.selectedIndex < 0) f.lugar.value = '';
    cotizar();
  }

  // Cuánto va a costar, con las tarifas de hoy. El total que vale es el que guarda el servidor.
  const totalReserva = $('[data-total]');
  let cotizacion = 0;
  async function cotizar() {
    const f = formReserva, turno = ++cotizacion, tipo = f.lugar.selectedOptions[0]?.dataset.tipo, entrada = f.entrada.value, salida = f.salida.value;
    totalReserva.replaceChildren();
    if (!tipo || !entrada || !salida || salida <= entrada) return;
    try {
      const c = await llamar(`/cotizacion?tipoHabitacionId=${tipo}&entrada=${entrada}&salida=${salida}`);
      if (turno !== cotizacion) return;
      if (c.total == null) { totalReserva.textContent = 'Sin total: falta cargar el precio de alguna de esas noches en Tarifas.'; return; }
      // Noches del mismo precio juntas: "2 noches a Q350 + 1 noche a Q500".
      const porPrecio = new Map();
      c.noches.forEach(n => porPrecio.set(n.precio, (porPrecio.get(n.precio) || 0) + 1));
      totalReserva.append(el('b', '', `Total ${monto(c.total, c.totalUsd)}`), el('br'), [...porPrecio].map(([p, n]) => `${noches(0, n)} a ${quetzales(p)}`).join(' + '));
    } catch (e) {
      if (turno === cotizacion && e.status !== 401) totalReserva.textContent = 'No se pudo calcular el total.';
    }
  }

  function elegirHuesped(h) {
    huesped = h;
    clearTimeout(timerBuscar);
    busqueda++; // descarta búsquedas que sigan en camino
    resultados.hidden = true;
    camposNuevo.hidden = !!h;
    if (h) formReserva.nombre.value = h.nombre;
    notaHuesped.textContent = h ? `Huésped registrado${h.telefono ? ` · ${h.telefono}` : ''}${h.documento ? ` · ${h.documento}` : ''}.` : 'Si no está en la lista, se registra como huésped nuevo.';
  }

  formReserva.nombre.addEventListener('input', () => {
    elegirHuesped(null);
    const texto = formReserva.nombre.value.trim(), turno = busqueda;
    if (texto.length < 2) return;
    timerBuscar = setTimeout(async () => {
      try {
        const lista = await llamar(`/huespedes?buscar=${encodeURIComponent(texto)}`);
        if (turno !== busqueda) return;
        resultados.replaceChildren(...lista.map(h => {
          const li = el('li'), b = el('button', '', h.nombre);
          b.type = 'button';
          b.append(el('small', '', h.telefono || h.documento || h.pais || ''));
          b.addEventListener('click', () => { elegirHuesped(h); formReserva.entrada.focus(); });
          li.append(b);
          return li;
        }));
        resultados.hidden = !lista.length;
      } catch (e) {
        if (turno === busqueda && e.status !== 401) errorReserva.textContent = e.message;
      }
    }, 250);
  });

  formReserva.entrada.addEventListener('change', () => {
    const f = formReserva;
    if (f.entrada.value) {
      const minimo = aIso(aNum(f.entrada.value) + 1);
      f.salida.min = minimo;
      if (!f.salida.value || f.salida.value < minimo) f.salida.value = minimo;
    }
    llenarLugares(f.lugar.value);
  });
  formReserva.lugar.addEventListener('change', cotizar);
  formReserva.salida.addEventListener('change', () => llenarLugares(formReserva.lugar.value));

  formReserva.addEventListener('submit', async e => {
    e.preventDefault();
    const f = formReserva, boton = $('[type="submit"]', f);
    if (boton.disabled) return;
    const nombre = f.nombre.value.trim(), entrada = f.entrada.value, salida = f.salida.value, opcion = f.lugar.selectedOptions[0];
    const unidadId = f.lugar.value.startsWith('u:') ? f.lugar.value.slice(2) : null;
    const falta = !nombre ? ['Escribí el nombre del huésped.', f.nombre]
      : !entrada ? ['Elegí la fecha de entrada.', f.entrada]
      : !salida || salida <= entrada ? ['La salida tiene que ser después de la entrada.', f.salida]
      : !f.lugar.value ? ['Elegí una habitación o cama.', f.lugar] : null;
    const ocupada = !falta && choque({}, { unidadId, a: aNum(entrada), b: aNum(salida) });
    if (falta || ocupada) {
      errorReserva.textContent = falta ? falta[0] : `${ocupada}. Elegí otra habitación u otras fechas.`;
      (falta ? falta[1] : f.lugar).focus();
      return;
    }
    const tipoHabitacionId = opcion.dataset.tipo;
    boton.disabled = true;
    errorReserva.textContent = '';
    try {
      // Si la reserva falla después de registrar al huésped, queda elegido: reintentar no lo duplica.
      if (!huesped) elegirHuesped(await llamar('/huespedes', { method: 'POST', body: { nombre, telefono: f.telefono.value, documento: f.documento.value } }));
      const r = await llamar('/reservas', { method: 'POST', body: { tipoHabitacionId, unidadId, huespedId: huesped.id, entrada, salida } });
      dlgReservar.close();
      const a = aNum(r.entrada);
      if (a < S.inicio || a >= S.inicio + DIAS) S.inicio = a - 2; // que se vea en pantalla
      S.seleccion = r.id;
      avisar(`Listo: reservaste ${unidadId ? lugar(unidadId) : `${S.tipos.get(tipoHabitacionId).nombre}, sin asignar,`} para ${r.huesped}, del ${corta(a)} al ${corta(aNum(r.salida))}.${r.total == null ? '' : ` Total: ${monto(r.total, r.totalUsd)}.`}`);
      await cargar();
    } catch (er) {
      errorReserva.textContent = er.message;
      if (er.status === 409) cargar(); // alguien ocupó el lugar: mostramos cómo quedó
    } finally {
      boton.disabled = false;
    }
  });

  // Tocar un día libre de una fila abre la reserva con esa habitación y esa fecha.
  gantt.addEventListener('click', e => {
    if (recienSoltada || S.arrastre || S.guardando) return;
    const fila = S.filas.find(f => f.tipo === 'unidad' && f.el === e.target);
    if (!fila) return; // una barra, la etiqueta, un dorm o "sin asignar"
    if (!fila.activa) { avisar(`${fila.lugar} está fuera de servicio.`, true); return; }
    const dia = S.inicio + Math.floor((e.clientX - S.capa.getBoundingClientRect().left) / S.m.col);
    abrirReserva({ unidadId: fila.unidadId, dia });
  });
  $('[data-new]').addEventListener('click', () => abrirReserva());

  // ---------- Cancelar una reserva ----------
  const formCancelar = $('form', dlgConfirmar), errorCancelar = $('.d-error', dlgConfirmar);
  let porCancelar = null; // copia de lo que el recepcionista vio al abrir la ventana, con su versión

  botonCancelar.addEventListener('click', () => {
    const r = S.reservas.find(x => x.id === S.seleccion);
    if (!r || S.guardando) return;
    porCancelar = { ...r };
    errorCancelar.textContent = '';
    $('[data-detalle]').textContent = descripcion(r);
    // Todavía no hay conexión con los canales: cancelar acá no cancela allá.
    const canal = $('[data-canal]');
    canal.hidden = r.origen === 'Directa';
    canal.textContent = canal.hidden ? '' : `Esta reserva entró por ${ORIGEN[r.origen] || r.origen}. Cancelala también allá: RoomDesk todavía no les avisa.`;
    dlgConfirmar.showModal();
  });

  formCancelar.addEventListener('submit', async e => {
    e.preventDefault();
    const r = porCancelar, boton = $('[type="submit"]', formCancelar);
    if (boton.disabled) return;
    boton.disabled = true;
    errorCancelar.textContent = '';
    try {
      await llamar(`/reservas/${r.id}/cancelar`, { method: 'POST', body: { version: r.version } });
      dlgConfirmar.close();
      limpiarSeleccion();
      avisar(`Cancelaste la reserva de ${r.huesped}.`);
      await cargar();
    } catch (er) {
      if (er.motivo === 'Desactualizada') {
        dlgConfirmar.close();
        avisar('Otra persona cambió esta reserva hace un momento. Revisá cómo quedó antes de cancelarla.', true);
        cargar();
      } else errorCancelar.textContent = er.message;
    } finally {
      boton.disabled = false;
    }
  });

  for (const d of [dlgReservar, dlgConfirmar]) $('[data-cerrar]', d).addEventListener('click', () => d.close());

  // ---------- Avisos ----------
  let timerAviso = 0;
  function avisar(texto, malo = false) {
    toastBox.textContent = texto;
    toastBox.classList.toggle('is-bad', malo);
    toastBox.hidden = false;
    clearTimeout(timerAviso);
    timerAviso = setTimeout(() => { toastBox.hidden = true; }, malo ? 6000 : 4000);
  }
  const decir = texto => { announce.textContent = texto; };

  // ---------- Barra superior ----------
  const mover = dias => { S.inicio += dias; recargar(); };
  $('[data-prev]').addEventListener('click', () => mover(-7));
  $('[data-next]').addEventListener('click', () => mover(7));
  $('[data-today]').addEventListener('click', () => { S.inicio = hoy() - 2; recargar(); document.querySelectorAll('.p-scroll').forEach(s => s.scrollTo({ left: 0 })); });
  $('[data-reload]').addEventListener('click', () => recargar());
  $('[data-logout]').addEventListener('click', () => salir());
  $('[data-theme-toggle]').addEventListener('click', () => {
    const root = document.documentElement, next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('roomdesk_theme', next); } catch (e) { }
  });

  // ---------- Pantallas: calendario y tarifas ----------
  document.querySelectorAll('[data-ir]').forEach(b => b.addEventListener('click', () => {
    if (S.vista === b.dataset.ir) return;
    S.vista = b.dataset.ir;
    const enTarifas = S.vista === 'tarifas';
    document.querySelectorAll('[data-ir]').forEach(x => x === b ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current'));
    $('[data-calendario]').hidden = $('[data-hint]').hidden = $('[data-new]').hidden = enTarifas;
    $('[data-tarifas]').hidden = $('[data-tarifa-nueva]').hidden = !enTarifas;
    document.title = `RoomDesk — ${enTarifas ? 'Tarifas' : 'Calendario'}`;
    recargar();
  }));

  // Otro recepcionista pudo haber cambiado algo: recargamos al volver a la pestaña y cada minuto.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !app.hidden) recargar(); });
  setInterval(() => { if (!document.hidden && !app.hidden) recargar(); }, 60000);
  let ancho = 0;
  window.addEventListener('resize', () => {
    const m = medidas();
    if (S.vista === 'calendario' && S.m && !S.arrastre && (m.col !== S.m.col || m.row !== S.m.row || m.label !== S.m.label) && ancho !== window.innerWidth) { ancho = window.innerWidth; dibujar(); }
  });

  // Lo que usa tarifas.js, que se carga después.
  window.RDPanel = { $, el, S, llamar, avisar, mostrarRango, aNum, aIso, hoy, fecha, corta, SEM, quetzales, dolares };

  abrir();
})();
