/**
 * phone-grid.js — сетка главного экрана.
 *
 * Иконки стоят по ячейкам 4 колонки, без дыр (как на iPhone). Перетаскивание:
 * иконка едет за пальцем, остальные расступаются; после отпускания она встаёт
 * в ячейку, а порядок сохраняется в настройках (переживает перезаход).
 * Скрытые иконки (Админ, Даркнет без VPN) ячейку не занимают, но своё место в
 * порядке помнят — появятся там же, где были.
 */
(function () {
  'use strict';
  if (document.body.getAttribute('data-page') !== 'index') return;
  const PS = window.PhoneSettings;
  const grid = document.getElementById('appGrid');
  if (!grid || !PS) return;

  const COLS = 4, X0 = 22, STEP_X = 84, STEP_Y = 104;
  const slots = Array.from(grid.querySelectorAll('.app-slot'));
  const byId = Object.fromEntries(slots.map((s) => [s.id, s]));
  const defaultOrder = slots.map((s) => s.id);

  function isVisible(slot) { return slot.style.display !== 'none'; }

  function fullOrder() {
    const saved = (PS.load().layout || []).filter((id) => byId[id]);
    const rest = defaultOrder.filter((id) => !saved.includes(id));
    // Новые приложения (которых не было в сохранённой раскладке) — на их «родное» место
    const out = saved.slice();
    rest.forEach((id) => out.splice(Math.min(defaultOrder.indexOf(id), out.length), 0, id));
    return out;
  }
  let order = fullOrder();

  function cellXY(i) { return { x: X0 + (i % COLS) * STEP_X, y: Math.floor(i / COLS) * STEP_Y }; }
  function place(slot, i, animate) {
    const p = cellXY(i);
    slot.classList.toggle('grid-anim', !!animate);
    slot.style.transform = `translate(${p.x}px, ${p.y}px)`;
  }
  function visibleOrder() { return order.filter((id) => isVisible(byId[id])); }

  let lastSig = '';
  function relayout(animate) {
    const vis = visibleOrder();
    lastSig = vis.join(',');
    vis.forEach((id, i) => { if (!byId[id].classList.contains('dragging')) place(byId[id], i, animate); });
  }

  function save() {
    PS.commit(PS.merge(PS.load(), { layout: order.slice() }));
  }

  // Появление/скрытие иконок (Админ, Даркнет) → пересобрать сетку
  new MutationObserver(() => {
    const sig = visibleOrder().join(',');
    if (sig !== lastSig) relayout(true);
  }).observe(grid, { subtree: true, attributes: true, attributeFilter: ['style'] });

  // ── Перетаскивание ──
  function phoneScale() {
    const m = (document.getElementById('phoneWrap').style.transform || '').match(/scale\(([\d.]+)\)/);
    return m ? parseFloat(m[1]) : 1;
  }

  slots.forEach((slot) => {
    let pid = null, sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
    let vis = [], curIdx = 0;

    function begin() {
      dragging = true;
      vis = visibleOrder();
      curIdx = vis.indexOf(slot.id);
      const p = cellXY(curIdx);
      ox = p.x; oy = p.y;
      slot.classList.add('dragging');
      try { const h = window.Telegram.WebApp.HapticFeedback; h && h.impactOccurred('light'); } catch (e) { /* noop */ }
    }
    function move(cx, cy) {
      const k = phoneScale();
      const x = ox + (cx - sx) / k, y = oy + (cy - sy) / k;
      slot.style.transform = `translate(${x}px, ${y}px)`;
      const rows = Math.ceil(vis.length / COLS);
      const col = Math.max(0, Math.min(COLS - 1, Math.round((x - X0) / STEP_X)));
      const row = Math.max(0, Math.min(rows, Math.round(y / STEP_Y)));
      const idx = Math.min(row * COLS + col, vis.length - 1);
      if (idx !== curIdx) {
        vis.splice(curIdx, 1);
        vis.splice(idx, 0, slot.id);
        curIdx = idx;
        vis.forEach((id, i) => { if (id !== slot.id) place(byId[id], i, true); });
      }
    }
    function end() {
      if (pid === null) return;
      pid = null;
      if (!dragging) return;
      dragging = false;
      slot.classList.remove('dragging');
      // Новый порядок видимых + скрытые остаются на своих индексах
      const hidden = order.map((id, i) => ({ id, i })).filter((h) => !isVisible(byId[h.id]));
      const next = vis.slice();
      hidden.forEach((h) => next.splice(Math.min(h.i, next.length), 0, h.id));
      order = next;
      relayout(true);
      save();
    }

    slot.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || pid !== null) return;
      pid = e.pointerId; sx = e.clientX; sy = e.clientY; moved = false; dragging = false;
      // Захват указателя — только когда начнётся перетаскивание: иначе клик
      // ушёл бы на слот, а не на иконку, и приложение не открылось бы.
      const reset = () => { if (!dragging) pid = null; };
      window.addEventListener('pointerup', reset, { once: true });
      window.addEventListener('pointercancel', reset, { once: true });
    });
    slot.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pid) return;
      if (!dragging) {
        if (Math.hypot(e.clientX - sx, e.clientY - sy) < 7) return;
        moved = true;
        begin();
        try { slot.setPointerCapture(pid); } catch (err) { /* noop */ }
      }
      move(e.clientX, e.clientY);
    });
    slot.addEventListener('pointerup', end);
    slot.addEventListener('pointercancel', end);
    slot.addEventListener('lostpointercapture', end);
    // После перетаскивания клик не должен открывать приложение
    slot.querySelector('.app-icon').addEventListener('click', (e) => {
      if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
    }, true);
    slot._forceEndDrag = end;
  });

  // Настройки поменяли раскладку в другом окне — подхватить
  PS.onChange(() => {
    const next = fullOrder();
    if (next.join(',') !== order.join(',')) { order = next; relayout(true); }
  });

  relayout(false);
  window.PhoneGrid = { relayout: () => relayout(true), get order() { return order.slice(); } };
})();
