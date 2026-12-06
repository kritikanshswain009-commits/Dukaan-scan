/*
 * Minimal Code 128 encoder + SVG renderer. No dependencies.
 * - Uses Code Set C for even-length all-digit strings (short, easy to scan)
 * - Uses Code Set B for any other printable ASCII (32..126)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Code128 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Bar/space widths for symbols 0..106 (106 = stop, 7 elements; others 6).
  const PATTERNS = (
    '212222,222122,222221,121223,121322,131222,122213,122312,132212,221213,' +
    '221312,231212,112232,122132,122231,113222,123122,123221,223211,221132,' +
    '221231,213212,223112,312131,311222,321122,321221,312212,322112,322211,' +
    '212123,212321,232121,111323,131123,131321,112313,132113,132311,211313,' +
    '231113,231311,112133,112331,132131,113123,113321,133121,313121,211331,' +
    '231131,213113,213311,213131,311123,311321,331121,312113,312311,332111,' +
    '314111,221411,431111,111224,111422,121124,121421,141122,141221,112214,' +
    '112412,122114,122411,142112,142211,241211,221114,413111,241112,134111,' +
    '111242,121142,121241,114212,124112,124211,411212,421112,421211,212141,' +
    '214121,412121,111143,111341,131141,114113,114311,411113,411311,113141,' +
    '114131,311141,411131,211412,211214,211232,2331112'
  ).split(',');

  const START_B = 104;
  const START_C = 105;
  const STOP = 106;

  /** Returns the list of symbol values (including start, checksum and stop). */
  function encodeSymbols(text) {
    text = String(text);
    if (text.length === 0) throw new Error('Barcode text is empty');
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c < 32 || c > 126) throw new Error('Unsupported character in barcode: ' + JSON.stringify(text[i]));
    }
    const symbols = [];
    if (/^\d+$/.test(text) && text.length % 2 === 0) {
      symbols.push(START_C);
      for (let i = 0; i < text.length; i += 2) symbols.push(parseInt(text.slice(i, i + 2), 10));
    } else {
      symbols.push(START_B);
      for (let i = 0; i < text.length; i++) symbols.push(text.charCodeAt(i) - 32);
    }
    let sum = symbols[0];
    for (let i = 1; i < symbols.length; i++) sum += symbols[i] * i;
    symbols.push(sum % 103);
    symbols.push(STOP);
    return symbols;
  }

  /** Returns the barcode as a flat array of bar/space widths, starting with a bar. */
  function encodeWidths(text) {
    const widths = [];
    for (const s of encodeSymbols(text)) {
      for (const ch of PATTERNS[s]) widths.push(Number(ch));
    }
    return widths;
  }

  function escapeXml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  }

  /**
   * Renders an SVG string. The SVG scales to whatever width its container gives it,
   * so size it with CSS (e.g. width: 45mm) when printing.
   */
  function toSvg(text, opts) {
    opts = opts || {};
    const quiet = opts.quietZone == null ? 10 : opts.quietZone; // modules
    const barHeight = opts.height || 60;
    const showText = opts.showText !== false;
    const widths = encodeWidths(text);
    const total = widths.reduce((a, b) => a + b, 0) + quiet * 2;
    const textH = showText ? 14 : 0;
    let x = quiet;
    let bars = '';
    widths.forEach((w, i) => {
      if (i % 2 === 0) bars += '<rect x="' + x + '" y="0" width="' + w + '" height="' + barHeight + '"/>';
      x += w;
    });
    const label = showText
      ? '<text x="' + total / 2 + '" y="' + (barHeight + 11) + '" text-anchor="middle" font-family="monospace" font-size="11">' + escapeXml(text) + '</text>'
      : '';
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + (barHeight + textH) + '" ' +
      'preserveAspectRatio="xMidYMid meet" role="img" aria-label="Barcode ' + escapeXml(text) + '" shape-rendering="crispEdges">' +
      '<rect width="100%" height="100%" fill="#fff"/><g fill="#000">' + bars + '</g>' + label + '</svg>'
    );
  }

  return { PATTERNS, encodeSymbols, encodeWidths, toSvg };
});
