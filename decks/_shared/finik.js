/*
 * Финик — герой презентаций Финкалендаря (в демо его нет).
 * Капля жидкого стекла в форме листка отрывного календаря: пружинка из двух колечек,
 * глаза-точки, спокойная улыбка, внутри просвечивает цифра дня.
 *
 * Классический скрипт (не ES-модуль), чтобы работать с file://.
 *   В браузере:  window.finikSVG(mood, day[, {idPrefix}]) -> строка <svg>…</svg>
 *   В node:      require('./finik.js') или vm.runInNewContext(код, песочница)
 * mood: 'calm' | 'alert' | 'happy' | 'think'; day: 1–31 (по умолчанию 25).
 * viewBox 0 0 400 440, только векторные фигуры и градиенты палитры
 * (#F4F7FF, #BCC9EF, #7FE3FF, #4CC3FF, #2257E0, #0B2380, #061445, #FFC37A, #FF9AA8, #8EF0C4).
 */
(function (root) {
  'use strict';

  var MOODS = ['calm', 'alert', 'happy', 'think'];
  var seq = 0;

  // Тело: скруглённый листок сверху, мягкая «капля» снизу, слегка выпуклые бока.
  var BODY = 'M130 80H270C318 80 344 106 344 154C347 200 347 250 344 296' +
             'C344 360 284 404 200 404C116 404 56 360 56 296' +
             'C53 250 53 200 56 154C56 106 82 80 130 80Z';

  // Настройки эмоций: наклон, подпрыгивание, тень.
  var POSE = {
    calm:  { rot: 0,  lift: 0,  shadowRx: 118, shadowOp: 1 },
    alert: { rot: 0,  lift: -8, shadowRx: 104, shadowOp: 0.8 },
    happy: { rot: 0,  lift: -3, shadowRx: 112, shadowOp: 0.95 },
    think: { rot: -7, lift: 0,  shadowRx: 116, shadowOp: 1 }
  };

  function sparkle(x, y, s, fill, op) {
    // четырёхлучевая искра (вогнутый ромб)
    var k = s * 0.18;
    return '<path d="M' + x + ' ' + (y - s) + 'Q' + (x + k) + ' ' + (y - k) + ' ' + (x + s) + ' ' + y +
      'Q' + (x + k) + ' ' + (y + k) + ' ' + x + ' ' + (y + s) +
      'Q' + (x - k) + ' ' + (y + k) + ' ' + (x - s) + ' ' + y +
      'Q' + (x - k) + ' ' + (y - k) + ' ' + x + ' ' + (y - s) + 'Z" fill="' + fill + '" opacity="' + op + '"/>';
  }

  function ring(cx, p) {
    // Колечко пружинки: выходит из отверстия, перекидывается через верхний край листка.
    var l = cx - 12, r = cx + 16;
    return {
      back: '<path d="M' + r + ' 64V104" stroke="#0B2380" stroke-opacity=".75" stroke-width="9" stroke-linecap="round" fill="none"/>',
      hole: '<ellipse cx="' + (cx + 1) + '" cy="117" rx="15" ry="8.5" fill="#061445" fill-opacity=".5"/>' +
            '<ellipse cx="' + (cx + 1) + '" cy="119" rx="15" ry="6" fill="none" stroke="#F4F7FF" stroke-opacity=".35" stroke-width="2"/>',
      front: '<path d="M' + l + ' 116V64A14 14 0 0 1 ' + r + ' 64" stroke="url(#' + p + 'ring)" stroke-width="10" stroke-linecap="round" fill="none"/>' +
             '<path d="M' + (l - 1) + ' 96V66A13 13 0 0 1 ' + (cx + 6) + ' 52" stroke="#FFFFFF" stroke-opacity=".85" stroke-width="3" stroke-linecap="round" fill="none"/>'
    };
  }

  function face(mood) {
    var ink = '#061445';
    var eye = function (x, y, r) {
      return '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + ink + '"/>' +
             '<circle cx="' + (x + r * 0.32) + '" cy="' + (y - r * 0.36) + '" r="' + (r * 0.32) + '" fill="#FFFFFF"/>';
    };
    var cheeks = function (op) {
      return '<ellipse cx="134" cy="238" rx="17" ry="9" fill="#FF9AA8" opacity="' + op + '"/>' +
             '<ellipse cx="266" cy="238" rx="17" ry="9" fill="#FF9AA8" opacity="' + op + '"/>';
    };
    if (mood === 'alert') {
      return cheeks(0.3) +
        '<g class="fk-eyes">' + eye(162, 202, 12.5) + eye(238, 202, 12.5) + '</g>' +
        '<path d="M144 176Q160 166 176 173M224 173Q240 166 256 176" stroke="' + ink + '" stroke-width="5" stroke-linecap="round" fill="none" opacity=".85"/>' +
        '<ellipse cx="200" cy="246" rx="9" ry="11" fill="' + ink + '"/>' +
        '<ellipse cx="200" cy="251" rx="5" ry="4" fill="#FF9AA8" opacity=".7"/>';
    }
    if (mood === 'happy') {
      return cheeks(0.55) +
        '<path d="M147 210Q162 192 177 210M223 210Q238 192 253 210" stroke="' + ink + '" stroke-width="7" stroke-linecap="round" fill="none"/>' +
        '<path d="M172 234C176 262 224 262 228 234Z" fill="' + ink + '" stroke="' + ink + '" stroke-width="4" stroke-linejoin="round"/>' +
        '<path d="M186 250Q200 244 214 250Q208 258 200 258Q192 258 186 250Z" fill="#FF9AA8"/>';
    }
    if (mood === 'think') {
      return cheeks(0.3) +
        '<g class="fk-eyes">' + eye(168, 200, 10.5) + eye(244, 198, 10.5) + '</g>' +
        '<path d="M228 174Q243 164 258 171" stroke="' + ink + '" stroke-width="5" stroke-linecap="round" fill="none" opacity=".85"/>' +
        '<path d="M184 246Q198 242 220 236" stroke="' + ink + '" stroke-width="6" stroke-linecap="round" fill="none"/>';
    }
    // calm
    return cheeks(0.35) +
      '<g class="fk-eyes">' + eye(162, 206, 11) + eye(238, 206, 11) + '</g>' +
      '<path d="M180 238Q200 255 220 238" stroke="' + ink + '" stroke-width="6.5" stroke-linecap="round" fill="none"/>';
  }

  function extras(mood) {
    if (mood === 'alert') {
      // короткие «лучики» удивления — цвет предупреждения
      return '<g class="fk-extra" stroke="#FFC37A" stroke-width="7" stroke-linecap="round" fill="none">' +
        '<path d="M350 92L372 74"/><path d="M360 124L388 118"/><path d="M336 66L346 44"/></g>';
    }
    if (mood === 'happy') {
      return '<g class="fk-extra">' +
        sparkle(352, 92, 20, '#8EF0C4', 1) + sparkle(46, 132, 13, '#7FE3FF', 0.95) +
        sparkle(362, 252, 11, '#7FE3FF', 0.9) + '</g>';
    }
    if (mood === 'think') {
      // пузырьки мысли из стекла
      return '<g class="fk-extra" fill="#F4F7FF" fill-opacity=".75" stroke="#4CC3FF" stroke-opacity=".85" stroke-width="2.5">' +
        '<circle cx="318" cy="70" r="8"/><circle cx="346" cy="46" r="12"/><circle cx="376" cy="20" r="15"/></g>';
    }
    return '';
  }

  function finikSVG(mood, day, opts) {
    opts = opts || {};
    mood = MOODS.indexOf(mood) >= 0 ? mood : 'calm';
    var d = String(day == null || day === '' ? 25 : day).replace(/[^0-9]/g, '').slice(0, 2) || '25';
    var p = opts.idPrefix || ('fk' + (++seq) + '-');
    var pose = POSE[mood];
    var tilt = pose.rot ? ' transform="rotate(' + pose.rot + ' 200 404)"' : '';
    var lift = pose.lift ? ' transform="translate(0 ' + pose.lift + ')"' : '';
    var fs = d.length > 1 ? 128 : 150;
    var r1 = ring(140, p), r2 = ring(260, p);
    var font = "Manrope, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

    return '' +
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 440" width="400" height="440" role="img" aria-label="Финик" data-mood="' + mood + '" data-day="' + d + '">' +
      '<defs>' +
        '<linearGradient id="' + p + 'body" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#7FE3FF" stop-opacity=".95"/>' +
          '<stop offset=".45" stop-color="#4CC3FF" stop-opacity=".8"/>' +
          '<stop offset="1" stop-color="#2257E0" stop-opacity=".92"/>' +
        '</linearGradient>' +
        '<radialGradient id="' + p + 'depth" cx=".7" cy=".82" r=".75">' +
          '<stop offset="0" stop-color="#0B2380" stop-opacity=".55"/>' +
          '<stop offset="1" stop-color="#0B2380" stop-opacity="0"/>' +
        '</radialGradient>' +
        '<radialGradient id="' + p + 'shine" cx=".3" cy=".25" r=".55">' +
          '<stop offset="0" stop-color="#F4F7FF" stop-opacity=".6"/>' +
          '<stop offset="1" stop-color="#F4F7FF" stop-opacity="0"/>' +
        '</radialGradient>' +
        '<linearGradient id="' + p + 'band" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#F4F7FF" stop-opacity=".42"/>' +
          '<stop offset="1" stop-color="#F4F7FF" stop-opacity=".12"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + p + 'rim" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="#FFFFFF" stop-opacity=".95"/>' +
          '<stop offset=".4" stop-color="#FFFFFF" stop-opacity=".18"/>' +
          '<stop offset=".62" stop-color="#FFFFFF" stop-opacity=".1"/>' +
          '<stop offset="1" stop-color="#FFFFFF" stop-opacity=".7"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + p + 'digit" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#F4F7FF" stop-opacity=".92"/>' +
          '<stop offset="1" stop-color="#7FE3FF" stop-opacity=".4"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + p + 'streak" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#FFFFFF" stop-opacity=".8"/>' +
          '<stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/>' +
        '</linearGradient>' +
        '<linearGradient id="' + p + 'ring" x1="0" y1="0" x2="1" y2="0">' +
          '<stop offset="0" stop-color="#FFFFFF"/>' +
          '<stop offset=".55" stop-color="#BCC9EF"/>' +
          '<stop offset="1" stop-color="#F4F7FF"/>' +
        '</linearGradient>' +
        '<radialGradient id="' + p + 'shadow" cx=".5" cy=".5" r=".5">' +
          '<stop offset="0" stop-color="#061445" stop-opacity=".42"/>' +
          '<stop offset="1" stop-color="#061445" stop-opacity="0"/>' +
        '</radialGradient>' +
        '<filter id="' + p + 'glow" x="-30%" y="-30%" width="160%" height="160%">' +
          '<feGaussianBlur stdDeviation="14"/>' +
        '</filter>' +
        '<clipPath id="' + p + 'clip"><path d="' + BODY + '"/></clipPath>' +
      '</defs>' +
      '<ellipse class="fk-shadow" cx="' + (pose.rot ? 190 : 200) + '" cy="418" rx="' + pose.shadowRx + '" ry="13" fill="url(#' + p + 'shadow)" opacity="' + pose.shadowOp + '"/>' +
      '<g class="fk-bob">' +
      '<g' + lift + '>' +
      '<g' + tilt + '>' +
        // мягкое свечение стекла позади
        '<path d="' + BODY + '" fill="#4CC3FF" opacity=".45" filter="url(#' + p + 'glow)"/>' +
        // задние половинки колечек (видны только над краем листка)
        r1.back + r2.back +
        // тело
        '<path d="' + BODY + '" fill="url(#' + p + 'body)"/>' +
        '<g clip-path="url(#' + p + 'clip)">' +
          '<rect x="40" y="80" width="320" height="66" fill="url(#' + p + 'band)"/>' +
          '<path d="M66 147H334" stroke="#F4F7FF" stroke-opacity=".6" stroke-width="3" stroke-linecap="round" stroke-dasharray="0 11"/>' +
          // цифра дня просвечивает изнутри
          '<text x="200" y="364" text-anchor="middle" font-family="' + font + '" font-size="' + fs + '" font-weight="800" letter-spacing="-4" fill="url(#' + p + 'digit)" stroke="#FFFFFF" stroke-opacity=".45" stroke-width="1.5">' + d + '</text>' +
          '<rect x="40" y="80" width="320" height="340" fill="url(#' + p + 'depth)"/>' +
          '<rect x="40" y="80" width="320" height="340" fill="url(#' + p + 'shine)"/>' +
          // каустика у дна капли
          '<path d="M128 372Q200 402 272 372" stroke="#FFFFFF" stroke-opacity=".38" stroke-width="5" stroke-linecap="round" fill="none"/>' +
        '</g>' +
        // блики стекла
        '<path d="M80 172C75 220 77 266 93 306" stroke="url(#' + p + 'streak)" stroke-width="11" stroke-linecap="round" fill="none"/>' +
        '<ellipse cx="312" cy="178" rx="7" ry="16" transform="rotate(-18 312 178)" fill="#FFFFFF" opacity=".55"/>' +
        '<circle cx="318" cy="208" r="3.5" fill="#FFFFFF" opacity=".7"/>' +
        // кромка
        '<path d="' + BODY + '" fill="none" stroke="url(#' + p + 'rim)" stroke-width="3"/>' +
        r1.hole + r2.hole + r1.front + r2.front +
        '<g class="fk-face">' + face(mood) + '</g>' +
      '</g>' +
      '</g>' +
      '</g>' +
      extras(mood) +
      '</svg>';
  }

  finikSVG.MOODS = MOODS.slice();
  root.finikSVG = finikSVG;
  if (typeof module === 'object' && module && module.exports) module.exports = finikSVG;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
