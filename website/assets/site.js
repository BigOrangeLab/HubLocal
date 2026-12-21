// SPDX-License-Identifier: GPL-3.0-or-later
// HubLocal docs: search, copy buttons, mobile navigation, table-of-contents highlighting.
(function () {
  'use strict';

  // ---------- search ----------
  var input = document.getElementById('search');
  var list = document.getElementById('search-results');
  var index = window.SEARCH_INDEX || [];
  var active = -1;

  function escapeHtml(s) {
    return s.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }

  function search(q) {
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    var scored = [];
    for (var i = 0; i < index.length; i++) {
      var e = index[i];
      var title = e.t.toLowerCase();
      var head = title + ' ' + e.p.toLowerCase();
      var body = e.lx || (e.lx = (e.x || '').toLowerCase());
      var ok = true, score = 0;
      for (var j = 0; j < terms.length; j++) {
        var t = terms[j];
        if (title.indexOf(t) === 0) score += 6;
        else if (title.indexOf(t) > -1) score += 4;
        else if (head.indexOf(t) > -1) score += 2;
        else if (body.indexOf(t) > -1) score += 1;
        else { ok = false; break; }
      }
      if (ok) scored.push({ e: e, s: score + (e.p ? 0 : 1) - title.length / 200 });
    }
    scored.sort(function (a, b) { return b.s - a.s; });
    return scored.slice(0, 12).map(function (x) { return x.e; });
  }

  function render() {
    var results = search(input.value);
    active = -1;
    if (!input.value.trim()) { list.hidden = true; return; }
    list.innerHTML = results.length
      ? results.map(function (e) {
          return '<li><a href="' + e.u + '">' + escapeHtml(e.t) + (e.p ? '<small>' + escapeHtml(e.p) + '</small>' : '') + '</a></li>';
        }).join('')
      : '<li class="empty">No matches</li>';
    list.hidden = false;
  }

  function move(d) {
    var links = list.querySelectorAll('a');
    if (!links.length) return;
    if (active > -1) links[active].classList.remove('active');
    active = (active + d + links.length) % links.length;
    links[active].classList.add('active');
    links[active].scrollIntoView({ block: 'nearest' });
  }

  if (input) {
    input.addEventListener('input', render);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); move(1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); move(-1); }
      else if (ev.key === 'Enter') {
        var links = list.querySelectorAll('a');
        var target = links[active > -1 ? active : 0];
        if (target) location.href = target.getAttribute('href');
      } else if (ev.key === 'Escape') { input.value = ''; list.hidden = true; input.blur(); }
    });
    document.addEventListener('click', function (ev) {
      if (!ev.target.closest('.search')) list.hidden = true;
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === '/' && document.activeElement !== input && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        ev.preventDefault();
        input.focus();
      }
    });
  }

  // ---------- copy buttons ----------
  document.querySelectorAll('.code').forEach(function (block) {
    var btn = document.createElement('button');
    btn.className = 'copy';
    btn.type = 'button';
    btn.textContent = 'Copy';
    btn.addEventListener('click', function () {
      var code = block.querySelector('code');
      var text = code.innerText;
      if (code.classList.contains('language-console')) {
        // Copy only the commands, without prompts or output.
        var cmds = text.split('\n').filter(function (l) { return l.indexOf('$ ') === 0; }).map(function (l) { return l.slice(2); });
        if (cmds.length) text = cmds.join('\n');
      }
      navigator.clipboard.writeText(text).then(function () {
        btn.textContent = 'Copied';
        btn.classList.add('done');
        setTimeout(function () { btn.textContent = 'Copy'; btn.classList.remove('done'); }, 1500);
      });
    });
    block.appendChild(btn);
  });

  // ---------- mobile navigation ----------
  var toggle = document.querySelector('.menu-toggle');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var open = document.body.classList.toggle('nav-open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    document.querySelectorAll('.sidebar a').forEach(function (a) {
      a.addEventListener('click', function () { document.body.classList.remove('nav-open'); });
    });
    var current = document.querySelector('.sidebar a[aria-current="page"]');
    if (current) current.scrollIntoView({ block: 'center' });
  }

  // ---------- table of contents ----------
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.toc a'));
  if (tocLinks.length) {
    var targets = tocLinks.map(function (a) { return document.getElementById(decodeURIComponent(a.hash.slice(1))); });
    var ticking = false;
    function update() {
      ticking = false;
      var current = 0;
      var atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      for (var i = 0; i < targets.length; i++) {
        if (targets[i] && targets[i].getBoundingClientRect().top < 110) current = i;
      }
      if (atBottom) current = targets.length - 1;
      tocLinks.forEach(function (a, i) { a.classList.toggle('active', i === current); });
    }
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }
})();
