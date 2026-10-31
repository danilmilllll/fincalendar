/*
 * Финкалендарь — движок HTML-слайдов (decks/_shared/deck.js). Классический скрипт: работает с file://.
 *
 * Разметка:
 *   <main class="deck">
 *     <section class="slide dark|light" data-section="проблема" [data-orbs="a|b|c|d|none"] [data-foot="none"]>…</section>
 *   </main>
 *   <script src="../_shared/finik.js"></script>   (необязательно, нужен для .finik[data-mood][data-day])
 *   <script src="../_shared/deck.js"></script>
 *
 * API: window.deck = { count, current (с нуля), go(i) (i с нуля), next(), prev(), slides }
 * Хэш #N (с единицы) синхронизирован с текущим слайдом и открывает слайд при загрузке.
 * Навигация: ← → ↑ ↓, PageUp/PageDown, пробел (Shift+пробел — назад), Home/End, F — полный экран,
 *   свайп, клик по правой/левой половине окна (кроме ссылок, кнопок и [data-no-nav]).
 * Анимации отключаются при prefers-reduced-motion, при печати и в автоматическом режиме
 *   (navigator.webdriver или ?static в адресе) — чтобы скриншоты QA видели итоговое состояние.
 */
(function () {
  'use strict';

  var W = 1920, H = 1080;
  var PRESETS = ['a', 'b', 'c', 'd'];
  var doc = document, root = doc.documentElement;

  function svgIcon(d) {
    return '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function init() {
    var deckEl = doc.querySelector('main.deck') || doc.querySelector('.deck');
    if (!deckEl) return;
    var slides = Array.prototype.filter.call(deckEl.children, function (el) {
      return el.tagName === 'SECTION' && el.classList.contains('slide');
    });
    var count = slides.length;
    var current = -1;

    if (navigator.webdriver || /[?&]static\b/.test(location.search)) root.classList.add('deck-static');

    // --- подготовка слайдов -------------------------------------------------
    slides.forEach(function (s, i) {
      s.setAttribute('aria-roledescription', 'слайд');
      s.setAttribute('aria-label', (i + 1) + ' из ' + count);
      s.setAttribute('data-n', String(i + 1));
      if (!s.getAttribute('data-orbs')) s.setAttribute('data-orbs', PRESETS[i % PRESETS.length]);

      if (s.getAttribute('data-orbs') !== 'none' && !hasChild(s, 'orbs')) {
        var orbs = doc.createElement('div');
        orbs.className = 'orbs';
        orbs.setAttribute('aria-hidden', 'true');
        orbs.innerHTML = '<i class="orb o1"></i><i class="orb o2"></i><i class="orb o3"></i>';
        s.insertBefore(orbs, s.firstChild);
      }

      var foot = hasChild(s, 'slide-foot');
      var section = s.getAttribute('data-section');
      if (!foot && section && s.getAttribute('data-foot') !== 'none') {
        foot = doc.createElement('footer');
        foot.className = 'slide-foot';
        foot.innerHTML = '<span class="foot-l"></span><span class="foot-n"></span>';
        foot.querySelector('.foot-l').textContent = 'Финкалендарь · ' + section;
        s.appendChild(foot);
      }
      if (foot) {
        var n = foot.querySelector('.foot-n');
        if (n && !n.textContent.trim()) n.textContent = String(i + 1);
      }

      Array.prototype.forEach.call(s.querySelectorAll('.reveal'), function (el, k) {
        if (!el.style.getPropertyValue('--i')) el.style.setProperty('--i', String(k));
      });
      Array.prototype.forEach.call(s.querySelectorAll('.bars'), function (bars) {
        Array.prototype.forEach.call(bars.querySelectorAll('.bar-col'), function (el, k) {
          if (!el.style.getPropertyValue('--i')) el.style.setProperty('--i', String(k));
        });
      });
    });

    renderFinik(deckEl);

    // --- элементы управления ------------------------------------------------
    var progress = doc.createElement('div');
    progress.className = 'deck-progress';
    progress.setAttribute('aria-hidden', 'true');
    progress.innerHTML = '<i></i>';

    var ui = doc.createElement('nav');
    ui.className = 'deck-ui';
    ui.setAttribute('aria-label', 'Навигация по слайдам');
    ui.innerHTML =
      '<button type="button" class="deck-prev" aria-label="Предыдущий слайд">' + svgIcon('M10 3L5 8l5 5') + '</button>' +
      '<span class="deck-count" aria-live="polite"></span>' +
      '<button type="button" class="deck-next" aria-label="Следующий слайд">' + svgIcon('M6 3l5 5-5 5') + '</button>';
    doc.body.appendChild(progress);
    doc.body.appendChild(ui);
    var counter = ui.querySelector('.deck-count');
    var btnPrev = ui.querySelector('.deck-prev');
    var btnNext = ui.querySelector('.deck-next');
    btnPrev.addEventListener('click', function () { prev(); });
    btnNext.addEventListener('click', function () { next(); });

    var uiTimer = 0;
    function showUI() {
      ui.classList.add('show');
      clearTimeout(uiTimer);
      uiTimer = setTimeout(function () { ui.classList.remove('show'); }, 2600);
    }

    // --- масштабирование под окно (letterbox) -------------------------------
    function fit() {
      var s = Math.min(window.innerWidth / W, window.innerHeight / H);
      if (!(s > 0)) s = 1;
      deckEl.style.setProperty('--deck-scale', String(s));
    }
    window.addEventListener('resize', fit);
    fit();

    // --- переходы ------------------------------------------------------------
    function hashIndex() {
      var m = /^#(\d+)$/.exec(location.hash || '');
      if (!m) return -1;
      var i = parseInt(m[1], 10) - 1;
      return i >= 0 && i < count ? i : (i >= count ? count - 1 : -1);
    }

    function writeHash(i) {
      var h = '#' + (i + 1);
      if (location.hash === h) return;
      try { history.replaceState(null, '', h); }
      catch (e) { try { location.replace(h); } catch (e2) { location.hash = h; } }
    }

    function go(i) {
      if (!count) return;
      i = Math.max(0, Math.min(count - 1, Number(i) || 0));
      if (i !== current) {
        var old = slides[current];
        if (old) {
          old.classList.remove('is-active');
          old.setAttribute('aria-hidden', 'true');
          if ('inert' in old) old.inert = true;
        }
        var cur = slides[i];
        slides.forEach(function (s, k) {
          s.classList.toggle('is-past', k < i);
          if (k !== i) {
            s.setAttribute('aria-hidden', 'true');
            if ('inert' in s) s.inert = true;
          }
        });
        cur.classList.add('is-active');
        cur.removeAttribute('aria-hidden');
        if ('inert' in cur) cur.inert = false;
        current = i;
        root.setAttribute('data-deck-theme', cur.classList.contains('light') ? 'light' : 'dark');
        counter.textContent = (i + 1) + ' / ' + count;
        progress.style.setProperty('--p', String(count > 1 ? (i + 1) / count : 1));
        btnPrev.disabled = i === 0;
        btnNext.disabled = i === count - 1;
        try { doc.dispatchEvent(new CustomEvent('deck:change', { detail: { index: i, slide: cur } })); } catch (e) { /* старые браузеры */ }
      }
      writeHash(i);
    }
    function next() { go(current + 1); }
    function prev() { go(current - 1); }

    window.addEventListener('hashchange', function () {
      var i = hashIndex();
      if (i >= 0 && i !== current) go(i);
    });

    // --- клавиатура ----------------------------------------------------------
    doc.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      var t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      var onControl = t && t.closest && t.closest('a[href], button, summary');
      var k = e.key;
      var handled = true;
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown') next();
      else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') prev();
      else if ((k === ' ' || k === 'Spacebar') && !onControl) { if (e.shiftKey) prev(); else next(); }
      else if (k === 'Home') go(0);
      else if (k === 'End') go(count - 1);
      else if ((k === 'f' || k === 'F' || k === 'а' || k === 'А') && !e.repeat) toggleFullscreen();
      else handled = false;
      if (handled) { e.preventDefault(); showUI(); }
    });

    function toggleFullscreen() {
      try {
        if (doc.fullscreenElement) doc.exitFullscreen();
        else if (root.requestFullscreen) root.requestFullscreen();
      } catch (e) { /* без полноэкранного режима */ }
    }

    // --- клик по половинам окна ---------------------------------------------
    var suppressClick = false;
    doc.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0) return;
      if (suppressClick) { suppressClick = false; return; }
      var t = e.target;
      if (t && t.closest && t.closest('a, button, input, select, textarea, label, summary, [data-no-nav], .deck-ui')) return;
      var sel = window.getSelection ? String(window.getSelection()) : '';
      if (sel) return;
      if (e.clientX < window.innerWidth / 2) prev(); else next();
    });

    // --- свайп ---------------------------------------------------------------
    var tx = null, ty = 0;
    doc.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { tx = null; return; }
      tx = e.touches[0].clientX; ty = e.touches[0].clientY;
      showUI();
    }, { passive: true });
    doc.addEventListener('touchend', function (e) {
      if (tx === null) return;
      var t = e.changedTouches[0];
      var dx = t.clientX - tx, dy = t.clientY - ty;
      tx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        suppressClick = true;
        setTimeout(function () { suppressClick = false; }, 450);
        if (dx < 0) next(); else prev();
      }
    }, { passive: true });

    // --- блик стекла за указателем ------------------------------------------
    var raf = 0, px = 0, py = 0;
    doc.addEventListener('pointermove', function (e) {
      px = e.clientX; py = e.clientY;
      if (e.pointerType === 'mouse') showUI();
      if (!raf) raf = requestAnimationFrame(glow);
    }, { passive: true });
    function glow() {
      raf = 0;
      var s = slides[current];
      if (!s) return;
      var list = s.querySelectorAll('.glass');
      for (var k = 0; k < list.length; k++) {
        var r = list[k].getBoundingClientRect();
        if (!r.width || !r.height) continue;
        list[k].style.setProperty('--mx', ((px - r.left) / r.width * 100).toFixed(1) + '%');
        list[k].style.setProperty('--my', ((py - r.top) / r.height * 100).toFixed(1) + '%');
      }
    }

    // --- API -----------------------------------------------------------------
    var api = { count: count, go: go, next: next, prev: prev, slides: slides, fit: fit, renderFinik: function () { renderFinik(deckEl); } };
    Object.defineProperty(api, 'current', { enumerable: true, get: function () { return current; } });
    window.deck = api;

    var start = hashIndex();
    go(start >= 0 ? start : 0);
    showUI();
  }

  function hasChild(el, cls) {
    for (var k = 0; k < el.children.length; k++) {
      if (el.children[k].classList.contains(cls)) return el.children[k];
    }
    return null;
  }

  // Финик: <div class="finik" data-mood="calm" data-day="25"></div>
  function renderFinik(scope) {
    var make = window.finikSVG;
    var list = (scope || doc).querySelectorAll('.finik[data-mood]');
    Array.prototype.forEach.call(list, function (el) {
      if (el.querySelector('img')) return; // уже есть картинка-заглушка
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', 'Финик');
      if (typeof make === 'function') {
        el.innerHTML = make(el.getAttribute('data-mood'), el.getAttribute('data-day') || 25);
        var svg = el.querySelector('svg');
        if (svg) { svg.removeAttribute('width'); svg.removeAttribute('height'); svg.setAttribute('aria-hidden', 'true'); }
      }
    });
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})();
