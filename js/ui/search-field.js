'use strict';
// Search field shared by the record search (record-search.js) and the home
// account search (account-search.js): a round magnifier that slides out into
// a field (the magnifier stays on its left), with a clear button. This file
// owns the control and its sizing; the callers own the query, the matching
// and the repaint. Styles: css/record-search.css (.trade-search).

var SEARCH_FIELD_DEBOUNCE_MS = 140;

function searchFieldIcon() {
  var ns = 'http://www.w3.org/2000/svg';
  if (typeof document.createElementNS !== 'function') {
    // Minimal DOMs (test shims) without SVG support: a text glyph instead.
    var glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = '⌕';
    return glyph;
  }
  var svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  var c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', '10.5');
  c.setAttribute('cy', '10.5');
  c.setAttribute('r', '6.5');
  var l = document.createElementNS(ns, 'path');
  l.setAttribute('d', 'M15.5 15.5L20.5 20.5');
  [c, l].forEach(function (el) {
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '2');
    el.setAttribute('stroke-linecap', 'round');
    svg.appendChild(el);
  });
  return svg;
}

// The clear button's cross: an SVG drawn on the 24-unit grid's centre, so
// it sits dead-centre in the round button (a "×" text glyph rides the font
// baseline and lands off-centre).
function searchFieldClearIcon() {
  var ns = 'http://www.w3.org/2000/svg';
  if (typeof document.createElementNS !== 'function') {
    var glyph = document.createElement('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = '×';
    return glyph;
  }
  var svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  var p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M6 6L18 18M18 6L6 18');
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2.2');
  p.setAttribute('stroke-linecap', 'round');
  svg.appendChild(p);
  return svg;
}

function setSearchFieldOpen(wrap, opts, open, animate) {
  if (!wrap) return;
  opts.onOpen(!!open);
  var btn = wrap.querySelector('.trade-search-btn');
  var input = wrap.querySelector('.trade-search-input');
  if (animate) {
    wrap.classList.add('is-anim');
    setTimeout(function () { try { wrap.classList.remove('is-anim'); } catch (e) { /* ignore */ } }, 420);
  }
  if (open) layoutSearchField(wrap);
  wrap.classList.toggle('is-open', !!open);
  if (btn) {
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close search' : (input && input.value !== '' ? opts.label + ' (active)' : opts.label));
  }
  if (input) input.tabIndex = open ? 0 : -1;
}

// opts: wrapAttr / inputAttr ([name, value] hooks), label (button), inputLabel,
// placeholder, query, open, onOpen(open), onQuery(text) stores the query,
// repaint(now) repaints the narrowed list (debounced unless now).
function buildSearchField(opts) {
  var query = opts.query || '';
  // A field that still filters stays open: the search shows what it is.
  var open = !!opts.open || query !== '';
  var wrap = document.createElement('div');
  wrap.className = 'trade-search' + (open ? ' is-open' : '') + (query !== '' ? ' has-query' : '');
  wrap.setAttribute(opts.wrapAttr[0], opts.wrapAttr[1]);
  var box = document.createElement('div');
  box.className = 'trade-search-box';
  box.setAttribute('role', 'search');
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'trade-search-btn';
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  btn.setAttribute('aria-label', open ? 'Close search' : (query !== '' ? opts.label + ' (active)' : opts.label));
  btn.title = opts.label;
  btn.appendChild(searchFieldIcon());
  var input = document.createElement('input');
  input.type = 'search';
  input.className = 'trade-search-input';
  input.setAttribute(opts.inputAttr[0], opts.inputAttr[1]);
  input.setAttribute('aria-label', opts.inputLabel);
  input.setAttribute('placeholder', opts.placeholder);
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('spellcheck', 'false');
  input.setAttribute('enterkeyhint', 'search');
  input.setAttribute('maxlength', '200');
  input.value = query;
  input.tabIndex = open ? 0 : -1;
  var clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'trade-search-clear';
  clear.setAttribute('aria-label', 'Clear search');
  clear.title = 'Clear search';
  clear.appendChild(searchFieldClearIcon());
  clear.hidden = query === '';

  btn.addEventListener('click', function () {
    var isOpen = wrap.classList.contains('is-open');
    if (!isOpen) {
      setSearchFieldOpen(wrap, opts, true, true);
      try { input.focus({ preventScroll: true }); } catch (e) { try { input.focus(); } catch (e2) { /* ignore */ } }
      return;
    }
    // Open: the magnifier closes an empty field, or hands focus back to a
    // field that still filters (closing it would hide an active search).
    if (input.value === '') {
      setSearchFieldOpen(wrap, opts, false, true);
      try { input.blur(); } catch (e) { /* ignore */ }
      return;
    }
    try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  });
  input.addEventListener('input', function () {
    var v = String(input.value || '').slice(0, 200);
    if (v.trim() === '') v = v.trim();
    var before = query;
    query = v;
    opts.onQuery(v);
    clear.hidden = v === '';
    wrap.classList.toggle('has-query', v !== '');
    if (before.trim() !== v.trim()) opts.repaint(false);
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      opts.repaint(true);
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (input.value !== '') {
      input.value = '';
      query = '';
      opts.onQuery('');
      clear.hidden = true;
      wrap.classList.remove('has-query');
      opts.repaint(true);
      return;
    }
    setSearchFieldOpen(wrap, opts, false, true);
    try { btn.focus({ preventScroll: true }); } catch (e3) { /* ignore */ }
  });
  // An empty field folds back into the magnifier once focus leaves the
  // search; a field that still filters stays open.
  wrap.addEventListener('focusout', function () {
    setTimeout(function () {
      try {
        if (!wrap.isConnected) return;
        if (wrap.contains(document.activeElement)) return;
        if (!wrap.classList.contains('is-open')) return;
        if (input.value === '') setSearchFieldOpen(wrap, opts, false, true);
      } catch (e) { /* ignore */ }
    }, 0);
  });
  // Pressing the magnifier or × must not pull focus out of the field first:
  // the blur would fold an empty field (and drop the phone keyboard) before
  // the click lands.
  function keepFieldFocus(e) {
    if (document.activeElement === input && e && typeof e.preventDefault === 'function') e.preventDefault();
  }
  btn.addEventListener('mousedown', keepFieldFocus);
  clear.addEventListener('mousedown', keepFieldFocus);
  clear.addEventListener('click', function () {
    input.value = '';
    query = '';
    opts.onQuery('');
    clear.hidden = true;
    wrap.classList.remove('has-query');
    opts.repaint(true);
    try { input.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  });

  box.appendChild(btn);
  box.appendChild(input);
  box.appendChild(clear);
  wrap.appendChild(box);
  return wrap;
}

// The open field grows leftwards into the free space of its row, up to a
// cap and never over a control on that row (Select, the selection count,
// Action), anchored at the magnifier slot so Filter / + Ledger / + Record
// never move. When the header stacks the search on its own top row
// (.search-top, see layoutTradeHead) the field can use that whole row. With
// too little room on the left it grows rightwards instead, over the tools.
function layoutSearchField(wrap) {
  if (!wrap || !wrap.getBoundingClientRect) return;
  var head = wrap.parentNode;
  if (!head || !head.getBoundingClientRect) return;
  var w = wrap.getBoundingClientRect();
  var h = head.getBoundingClientRect();
  if (!(h.width > 0) || !(w.width > 0)) return;
  var rem = searchFieldRem();
  var stacked = !!(head.classList && head.classList.contains('search-top'));
  // A row of its own can take a wider field: phones fill the whole row.
  var cap = (stacked ? 24 : 20) * rem;
  // Left bound: the nearest visible control before the slot on the same
  // row (plus a gap), else the header's own left edge.
  var bound = h.left;
  for (var prev = wrap.previousElementSibling; prev; prev = prev.previousElementSibling) {
    if (!prev.getBoundingClientRect) continue;
    // The row break is not a control (stacked, it sits between the rows).
    if (prev.classList && prev.classList.contains('trades-head-break')) continue;
    var pr = prev.getBoundingClientRect();
    if (!(pr.width > 0) || !(pr.height > 0)) continue;
    if (pr.bottom <= w.top || pr.top >= w.bottom) continue; // on another row: does not bound this one
    bound = pr.right + 0.6 * rem;
    break;
  }
  var leftRoom = w.right - bound;
  var right = leftRoom < 8 * rem;
  var width = right ? Math.min(h.right - w.left, cap) : Math.min(leftRoom, cap);
  wrap.classList.toggle('opens-right', right);
  wrap.style.setProperty('--trade-search-w', Math.max(w.width, Math.floor(width)) + 'px');
}

function searchFieldRem() {
  var rem = 16;
  try { rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; } catch (e) { rem = 16; }
  return rem;
}

// A rebuild of the page wipes the field: remember a focused one (the caret of
// the input whose `attr` is `value` inside host, else null) and hand focus
// and caret to its replacement after the paint.
function captureSearchFocus(host, attr, value) {
  try {
    var el = document.activeElement;
    if (!el || !host || !host.contains(el) || !el.getAttribute) return null;
    if (el.getAttribute(attr) !== value) return null;
    return { start: el.selectionStart, end: el.selectionEnd };
  } catch (e) { return null; }
}

function restoreSearchFocus(input, at) {
  if (!input || !at || document.activeElement === input) return;
  input.focus({ preventScroll: true });
  if (typeof at.start === 'number' && typeof at.end === 'number') input.setSelectionRange(at.start, at.end);
}
