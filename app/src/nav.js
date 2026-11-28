// =====================================================================
// История экранов и листов (docs/ux/mvp-v3-spec.md, навигация «назад»).
// Каждый открытый лист и экран, кроме «Календаря», — запись в истории браузера (history.pushState).
// «Назад» браузера, системная «Назад» Android (app.onBack → handleBack), крестик и Esc ведут к одному результату:
// закрывается верхний лист или экран, под ним — прежнее место (месяц, день, вкладка, прокрутка не сбрасываются).
// Модуль не знает о DOM приложения: глубину считает вызывающий (getDepth), шаг назад делает onBack.
// =====================================================================

/**
 * Сколько шагов истории нужно добавить (> 0) или снять (< 0), чтобы глубина истории совпала с интерфейсом.
 * Чистая функция: тесты — app/test/nav.test.mjs.
 */
export function navDelta(pushed, wanted) {
  const a = Math.max(0, Math.floor(Number(pushed) || 0));
  const b = Math.max(0, Math.floor(Number(wanted) || 0));
  return b - a;
}

/**
 * Связать интерфейс с историей.
 *   history  — объект с pushState / go (window.history);
 *   target   — объект с addEventListener('popstate') (window);
 *   getDepth — () => сколько шагов «назад» сейчас есть в интерфейсе (листы + экран не «Календарь»);
 *   onBack   — () => сделать один шаг назад в интерфейсе (тот же handleBack, что у Esc и Android).
 * Возвращает { sync, depth }: sync() вызывается после каждого открытия и закрытия листа или экрана.
 */
export function createNav({ history, target, getDepth, onBack }) {
  const st = { pushed: 0, pending: false, fromPop: false };
  const push = () => { try { history.pushState({ fcNav: st.pushed + 1 }, ''); st.pushed += 1; } catch (e) { /* история недоступна — работают Esc и крестик */ } };
  function sync() {
    if (st.pending || st.fromPop) return;
    const d = navDelta(st.pushed, getDepth());
    if (d > 0) for (let i = 0; i < d; i++) push();
    else if (d < 0) {
      // лист закрыт крестиком, Esc или «Назад» Android: лишние записи истории снимаются без повторного шага назад
      st.pending = true;
      st.pushed += d;
      try { history.go(d); } catch (e) { st.pending = false; }
    }
  }
  target.addEventListener('popstate', () => {
    if (st.pending) { st.pending = false; sync(); return; }
    // «Назад» браузера или жест: одна запись снята — интерфейс делает один шаг назад
    st.pushed = Math.max(0, st.pushed - 1);
    if (getDepth() > 0) {
      st.fromPop = true;
      try { onBack(); } finally { st.fromPop = false; }
    }
    sync();
  });
  return { sync, depth: () => st.pushed };
}
