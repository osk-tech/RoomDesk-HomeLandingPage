// Pantalla de tarifas del panel: una tabla con el precio de cada tipo por noche.
// Usa la sesión, las fechas y los avisos de panel.js (window.RDPanel).
//
// Cada tipo tiene un precio base y algunas noches especiales. Los precios se guardan en quetzales;
// los dólares son solo para mostrar, con el tipo de cambio que pone el hotel.
'use strict';

(() => {
  const P = window.RDPanel;
  const { $, el, S, llamar, avisar, aNum, aIso, hoy, fecha, corta, SEM } = P;
  const vista = $('[data-tarifas]'), marco = $('[data-tarifas-scroll]'), tabla = $('table', vista), cambioTexto = $('[data-cambio]');
  const dlgNoches = $('[data-dlg-noches]'), dlgBase = $('[data-dlg-base]'), dlgCambio = $('[data-dlg-cambio]');

  const numero = n => n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
  const quetzales = n => `Q${numero(n)}`;
  const dolares = n => `US$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const unidad = p => p.clase === 'Dormitorio' ? 'por cama' : 'por habitación';
  // El nombre de la tarifa solo hace falta cuando un tipo tiene más de una.
  const nombre = p => datos.planes.filter(x => x.tipoHabitacionId === p.tipoHabitacionId).length > 1 ? `${p.tipo} · ${p.nombre}` : p.tipo;

  let datos = null, pedido = 0, dias = 14;

  async function cargar() {
    const turno = ++pedido;
    const px = v => parseFloat(getComputedStyle(vista).getPropertyValue(v));
    dias = Math.max(14, Math.floor((marco.clientWidth - px('--t-label')) / px('--t-col')));
    const inicio = S.inicio;
    try {
      const r = await llamar(`/tarifas?desde=${aIso(inicio)}&hasta=${aIso(inicio + dias)}`);
      if (turno !== pedido || S.vista !== 'tarifas') return;
      datos = r;
      dibujar();
      P.mostrarRango(inicio, inicio + dias - 1);
    } catch (e) {
      if (turno === pedido && e.status !== 401) avisar(e.message, true);
    }
  }

  // ---------- Tabla ----------
  function dibujar() {
    const h = hoy(), foco = document.activeElement?.closest?.('[data-tarifas] [data-clave]')?.dataset.clave;
    const cabeza = el('tr');
    const esquina = el('th', '', 'Tipo');
    esquina.scope = 'col';
    cabeza.append(esquina);
    for (let n = S.inicio; n < S.inicio + dias; n++) {
      const d = fecha(n), th = el('th', n === h ? 'is-today' : '');
      th.scope = 'col';
      th.append(el('small', '', n === h ? 'Hoy' : SEM[d.getUTCDay()]), String(d.getUTCDate()));
      cabeza.append(th);
    }
    $('thead', tabla).replaceChildren(cabeza);
    $('tbody', tabla).replaceChildren(...datos.planes.map(p => {
      const tr = el('tr'), th = el('th');
      th.scope = 'row';
      const base = el('button', 't-base', nombre(p));
      base.type = 'button';
      base.dataset.clave = `base:${p.id}`;
      base.append(el('small', '', p.precioBase == null ? 'Poné el precio' : `Base ${quetzales(p.precioBase)}`), el('small', '', unidad(p)));
      base.setAttribute('aria-label', `${nombre(p)}, ${p.precioBase == null ? 'sin precio base' : `precio base ${quetzales(p.precioBase)}`} ${unidad(p)}. Cambiar.`);
      base.addEventListener('click', () => abrirBase(p));
      th.append(base);
      tr.append(th, ...p.noches.map(n => celda(p, n, h)));
      return tr;
    }));
    vista.classList.toggle('is-empty', !datos.planes.length);
    cambioTexto.textContent = datos.quetzalesPorDolar ? `US$1 = Q${datos.quetzalesPorDolar}` : 'Poné el tipo de cambio';
    if (foco) tabla.querySelector(`[data-clave="${foco}"]`)?.focus({ preventScroll: true });
  }

  function celda(p, n, h) {
    const td = el('td'), b = el('button', 't-noche'), dia = aNum(n.fecha);
    b.type = 'button';
    b.dataset.clave = `${p.id}:${n.fecha}`;
    b.disabled = dia < h; // las noches que ya pasaron no se cambian
    b.classList.toggle('is-own', n.propia);
    b.classList.toggle('is-closed', n.cerrada);
    b.append(el('b', '', n.precio == null ? '—' : quetzales(n.precio)));
    if (n.precioUsd != null) b.append(el('small', '', dolares(n.precioUsd)));
    if (n.cerrada) b.append(el('small', 't-flag', 'Cerrada'));
    if (n.estadiaMinima > 1) b.append(el('small', 't-flag', `Mín. ${n.estadiaMinima} n`));
    b.setAttribute('aria-label', [nombre(p), corta(dia), n.precio == null ? 'sin precio' : quetzales(n.precio), n.precioUsd != null && dolares(n.precioUsd),
      n.estadiaMinima > 1 && `mínimo ${n.estadiaMinima} noches`, n.cerrada && 'ventas cerradas', n.propia && 'noche especial'].filter(Boolean).join(', '));
    b.addEventListener('click', () => abrirNoches(p, dia));
    td.append(b);
    return td;
  }

  // ---------- Ventanas ----------
  /** Lee un campo numérico: null si está vacío, NaN si lo escrito no es un número. */
  const leer = campo => campo.validity.badInput ? NaN : campo.value === '' ? null : campo.valueAsNumber;

  /** Muestra en dólares lo que se está escribiendo. El valor que queda lo calcula la API. */
  function conversion(campo, salida) {
    const pintar = () => {
      const q = leer(campo), tc = datos?.quetzalesPorDolar;
      salida.textContent = q > 0 && tc ? `≈ ${dolares(q / tc)}` : '';
    };
    campo.addEventListener('input', pintar);
    return pintar;
  }

  /** Guarda desde una ventana: bloquea los botones, muestra el error adentro y recarga si salió bien. */
  async function guardar(dlg, accion, listo) {
    const botones = [...dlg.querySelectorAll('[type="submit"], [data-volver-base]')], error = $('.d-error', dlg);
    if (botones.some(b => b.disabled)) return;
    botones.forEach(b => { b.disabled = true; });
    error.textContent = '';
    try {
      await accion();
      dlg.close();
      avisar(listo);
      await cargar();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      botones.forEach(b => { b.disabled = false; });
    }
  }
  const fallo = (dlg, texto, campo) => { $('.d-error', dlg).textContent = texto; campo.focus(); };

  function abrir(dlg, campo) {
    $('.d-error', dlg).textContent = '';
    dlg.showModal();
    campo.focus();
  }

  // Noches especiales
  const fn = $('form', dlgNoches), convNoches = conversion(fn.precio, $('[data-usd]', dlgNoches));

  function abrirNoches(p, dia) {
    if (!datos?.planes.length) return;
    fn.reset();
    fn.plan.replaceChildren(...datos.planes.map(x => new Option(`${nombre(x)} (${unidad(x)})`, x.id)));
    fn.plan.value = p.id;
    fn.desde.min = fn.hasta.min = aIso(hoy());
    fn.desde.value = fn.hasta.value = aIso(dia);
    convNoches();
    abrir(dlgNoches, fn.hasta);
  }

  fn.desde.addEventListener('change', () => { if (fn.desde.value && fn.hasta.value < fn.desde.value) fn.hasta.value = fn.desde.value; });

  /** El tipo y las fechas elegidas. En pantalla "hasta" es la última noche; en la API no se incluye, por eso el + 1. */
  function rango() {
    const { desde, hasta } = fn;
    if (!desde.value) { fallo(dlgNoches, 'Elegí la primera noche.', desde); return null; }
    if (!hasta.value || hasta.value < desde.value) { fallo(dlgNoches, 'La última noche no puede ser antes de la primera.', hasta); return null; }
    const a = aNum(desde.value), b = aNum(hasta.value), plan = datos.planes.find(x => x.id === fn.plan.value);
    return { plan, desde: aIso(a), hasta: aIso(b + 1), texto: a === b ? `la noche del ${corta(a)}` : `del ${corta(a)} al ${corta(b)}` };
  }

  fn.addEventListener('submit', e => {
    e.preventDefault();
    const r = rango();
    if (!r) return;
    const precio = leer(fn.precio), estadiaMinima = leer(fn.estadia), cerrada = fn.ventas.value === '' ? null : fn.ventas.value === 'cerrada';
    if (precio !== null && !(precio > 0)) return fallo(dlgNoches, 'El precio tiene que ser un número mayor que cero.', fn.precio);
    if (estadiaMinima !== null && !(Number.isInteger(estadiaMinima) && estadiaMinima > 0)) return fallo(dlgNoches, 'La estadía mínima tiene que ser un número entero de noches.', fn.estadia);
    if (precio === null && estadiaMinima === null && cerrada === null) return fallo(dlgNoches, 'Elegí qué querés cambiar: precio, estadía mínima o ventas.', fn.precio);
    guardar(dlgNoches, () => llamar(`/tarifas/${r.plan.id}/noches`, { method: 'PUT', body: { desde: r.desde, hasta: r.hasta, precio, estadiaMinima, cerrada } }),
      `Listo: cambiaste ${nombre(r.plan)}, ${r.texto}.`);
  });

  $('[data-volver-base]', dlgNoches).addEventListener('click', () => {
    const r = rango();
    if (r) guardar(dlgNoches, () => llamar(`/tarifas/${r.plan.id}/noches?desde=${r.desde}&hasta=${r.hasta}`, { method: 'DELETE' }),
      `Listo: ${nombre(r.plan)} volvió a la base, ${r.texto}.`);
  });

  // Precio base
  const fb = $('form', dlgBase), convBase = conversion(fb.precio, $('[data-usd]', dlgBase));
  let planBase = null;

  function abrirBase(p) {
    planBase = p;
    $('h2', dlgBase).textContent = `Precio base: ${nombre(p)}`;
    $('[data-unidad]', dlgBase).textContent = `Por noche, ${unidad(p)}. Vale para todas las noches que no tengan un precio especial.`;
    fb.precio.value = p.precioBase ?? '';
    fb.estadia.value = p.estadiaMinimaBase;
    convBase();
    abrir(dlgBase, fb.precio);
  }

  fb.addEventListener('submit', e => {
    e.preventDefault();
    const precioBase = leer(fb.precio), estadiaMinimaBase = leer(fb.estadia);
    if (!(precioBase > 0)) return fallo(dlgBase, 'Escribí un precio mayor que cero.', fb.precio);
    if (!(Number.isInteger(estadiaMinimaBase) && estadiaMinimaBase > 0)) return fallo(dlgBase, 'La estadía mínima tiene que ser un número entero de noches.', fb.estadia);
    guardar(dlgBase, () => llamar(`/tarifas/${planBase.id}/base`, { method: 'PUT', body: { precioBase, estadiaMinimaBase } }),
      `Listo: ${nombre(planBase)} quedó en ${quetzales(precioBase)} por noche.`);
  });

  // Tipo de cambio
  const fc = $('form', dlgCambio);
  $('[data-cambiar-tc]').addEventListener('click', () => {
    if (!datos) return;
    fc.tc.value = datos.quetzalesPorDolar ?? '';
    abrir(dlgCambio, fc.tc);
  });
  fc.addEventListener('submit', e => {
    e.preventDefault();
    const tc = leer(fc.tc);
    if (Number.isNaN(tc)) return fallo(dlgCambio, 'Escribí un número, por ejemplo 7.75.', fc.tc);
    guardar(dlgCambio, () => llamar('/tarifas/tipo-cambio', { method: 'PUT', body: { quetzalesPorDolar: tc } }),
      tc === null ? 'Listo: ya no se muestran dólares.' : `Listo: US$1 = Q${tc}.`);
  });

  $('[data-tarifa-nueva]').addEventListener('click', () => { if (datos?.planes.length) abrirNoches(datos.planes[0], hoy()); });
  for (const d of [dlgNoches, dlgBase, dlgCambio]) $('[data-cerrar]', d).addEventListener('click', () => d.close());

  P.tarifas = { cargar };
})();
