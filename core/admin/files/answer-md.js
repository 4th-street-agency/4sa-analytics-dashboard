/* An AI answer's markdown as HTML that is safe to insert: Proto.answerMd(md, { level, sources }).
   The text is untrusted (an engine wrote it, from pages anyone can edit), so it is escaped before anything else is read.
   From there on every tag in the result is one written in this file, and any slice of the text is safe in an element or a
   quoted attribute. It reads a fixed subset and shows the rest as text: headings, paragraphs, bold, italic, ordered and
   unordered lists (two levels), tables, links, inline and block code, quotes and rules.
     level     the heading level the answer starts at, one below the engine's own heading. Deeper ones never skip a level.
     sources   [{ url, title, domain }], the answer's sources. Engines write a citation as a link whose text is the page's
               whole title, so a link whose text is one of these titles shows as a chip with the domain.
   Only http and https links become links. Images show as their alt text and are never fetched.
   Every step is one pass: no pattern here can back up over a line, and nesting is capped, so a hostile answer costs the
   same as a plain one of its length. */
(function (G) {
  const P = G.Proto = G.Proto || {};
  const LISTS = 2, QUOTES = 3, LINKS = 4; // how deep each may nest; anything deeper is text
  const ADDRESS_MAX = 4096; // how far a link's address is looked for
  const TITLE_MAX = 200; // the server keeps this much of a source's title (monid.ts)

  const unesc = s => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k]));
  const plain = s => unesc(s).replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+/g, ' ').trim();
  const isSpace = ch => ch === ' ' || ch === '\n' || ch === '\t' || ch === '\u00a0';
  const isWord = ch => /[\p{L}\p{N}]/u.test(ch);

  // ---- Inline marks ----
  // Where each code span ends and which brackets belong together, in one pass, so no mark is ever searched for twice.
  function scan(s) {
    const code = new Map(), pair = new Map(), ahead = new Map(), next = new Map(), open = [], runs = [], re = /`+/g;
    for (let m = re.exec(s); m; m = re.exec(s)) runs.push(m);
    for (let k = runs.length - 1; k >= 0; k--) {
      const at = runs[k].index, n = runs[k][0].length;
      if (ahead.has(n)) next.set(at, ahead.get(n));
      ahead.set(n, at);
    }
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') i++;
      else if (ch === '`') {
        let n = 1; while (s[i + n] === '`') n++;
        const to = next.get(i);
        if (to === undefined) i += n - 1; else { code.set(i, { n, to }); i = to + n - 1; }
      } else if (ch === '[') open.push(i);
      else if (ch === ']' && open.length) pair.set(open.pop(), i);
    }
    return { code, pair };
  }

  // The address in the brackets that open at `at`: { url, to } with to just past the closing one, or null. It may hold
  // balanced brackets, or one that is never closed. A title after it is read over and left out.
  function address(s, at) {
    const end = Math.min(s.length, at + ADDRESS_MAX);
    let i = at + 1, depth = 0, last = -1;
    while (i < end && s[i] === ' ') i++;
    const from = i;
    for (; i < end; i++) {
      const ch = s[i];
      if (isSpace(ch)) break;
      if (ch === '\\') i++;
      else if (ch === ']' && s[i + 1] === '(') return null;
      else if (ch === '(') depth++;
      else if (ch === ')') { if (!depth) return { url: s.slice(from, i), to: i + 1 }; depth--; last = i; }
    }
    if (i < end && i > from) {
      let k = i; while (k < end && isSpace(s[k])) k++;
      const q = s.startsWith('&quot;', k) ? '&quot;' : s.startsWith('&#39;', k) ? '&#39;' : '';
      if (q) {
        const close = s.slice(k + q.length, end).indexOf(q);
        if (close >= 0) { let z = k + close + 2 * q.length; while (z < end && isSpace(s[z])) z++; if (s[z] === ')') return { url: s.slice(from, i), to: z + 1 }; }
      }
    }
    return last < 0 ? null : { url: s.slice(from, last), to: last + 1 };
  }
  function webUrl(escaped) {
    const u = unesc(escaped).replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/^<|>$/g, '');
    return /^https?:\/\/[^\s/?#\\]/i.test(u) && !/\s/.test(u) ? u : '';
  }
  // The site a link really leads to: what a browser takes as the host, without www.
  const hostOf = u => u.replace(/^https?:\/\//i, '').split(/[/?#\\]/)[0].split('@').pop().replace(/:\d*$/, '').replace(/^www\./i, '').toLowerCase();

  function inline(X, s) { return span(X, s, scan(s), 0, s.length, 0); }
  // depth is how many links this text is inside of. A link inside a link shows as its text.
  function span(X, s, S, lo, hi, depth) {
    const out = [], open = [-1, -1, -1, -1]; // where an open *, **, _ and __ sits in out, -1 for none
    let from = lo, i = lo;
    const flush = to => { if (to > from) out.push(s.slice(from, to)); };
    while (i < hi) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < hi && /[!-/:-@[-`{-~]/.test(s[i + 1])) { flush(i); from = i + 1; i += 2; }
      else if (ch === '\n') { flush(i); out.push('<br>'); from = ++i; }
      else if (ch === '`') {
        const at = S.code.get(i);
        if (at && at.to + at.n <= hi) {
          flush(i);
          const t = s.slice(i + at.n, at.to).replace(/\n/g, ' ');
          out.push(`<code>${t.length > 2 && t[0] === ' ' && t[t.length - 1] === ' ' ? t.slice(1, -1) : t}</code>`);
          from = i = at.to + at.n;
        } else while (i < hi && s[i] === '`') i++;
      } else if (ch === '[') {
        const to = S.pair.get(i), a = depth < LINKS && to !== undefined && to < hi && s[to + 1] === '(' ? address(s, to + 1) : null;
        if (!a || a.to > hi) { i++; continue; }
        const image = i > from && s[i - 1] === '!', text = span(X, s, S, i + 1, to, depth + 1);
        flush(image ? i - 1 : i);
        out.push(image || depth ? text : link(X, text, plain(s.slice(i + 1, to)), webUrl(a.url)));
        from = i = a.to;
      } else if (ch === '*' || ch === '_') {
        let n = 1; while (i + n < hi && s[i + n] === ch) n++;
        const before = i > lo ? s[i - 1] : ' ', after = i + n < hi ? s[i + n] : ' ', base = ch === '*' ? 0 : 2;
        let opens = !isSpace(after), closes = !isSpace(before);
        if (ch === '_') { if (isWord(before)) opens = false; if (isWord(after)) closes = false; }
        if (n > 3 || (!opens && !closes)) { i += n; continue; }
        flush(i);
        let left = n;
        while (closes && left) {
          // A ** closes a ** when one is open; otherwise the mark opened last closes first. Whatever was opened inside it
          // and never closed stays as typed.
          const one = open[base], two = left > 1 ? open[base + 1] : -1, at = left === 2 && two >= 0 ? two : Math.max(one, two);
          if (at < 0) break;
          const tag = at === two ? 'strong' : 'em';
          out[at] = `<${tag}>`; out.push(`</${tag}>`);
          for (let k = 0; k < 4; k++) if (open[k] >= at) open[k] = -1;
          left -= at === two ? 2 : 1;
        }
        if (opens && left) {
          if (left !== 2) { open[base] = out.length; out.push(ch); }
          if (left > 1) { open[base + 1] = out.length; out.push(ch + ch); }
        } else if (left) out.push(ch.repeat(left));
        i += n; from = i;
      } else i++;
    }
    flush(hi);
    return out.join('');
  }
  function link(X, text, words, url) {
    if (!url) return text;
    const esc = P.c.esc, attrs = `href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow"`;
    const host = hostOf(url);
    if (words && host && X.titles.has(words.slice(0, TITLE_MAX).trim())) return `<a class="amd-cite" ${attrs} title="${esc(words)}">${esc(host)}<span class="sr-only">: ${esc(words)}</span></a>`;
    return `<a ${attrs}>${text.trim() ? text : esc(host || url)}</a>`;
  }

  // ---- Blocks ----
  const indent = l => { let n = 0; for (let i = 0; i < l.length; i++) { if (l[i] === ' ') n++; else if (l[i] === '\t') n += 4; else break; } return n; };
  const dedent = (l, by) => { let n = 0, i = 0; while (i < l.length && n < by) { if (l[i] === ' ') n++; else if (l[i] === '\t') n += 4; else break; i++; } return l.slice(i); };
  const isRule = l => {
    const t = l.trim(), ch = t[0]; let n = 0;
    if (ch !== '-' && ch !== '*' && ch !== '_') return false;
    for (let i = 0; i < t.length; i++) { if (t[i] === ch) n++; else if (!isSpace(t[i])) return false; }
    return n > 2;
  };
  // info is what follows the marks: one word is the code's language, which is left out.
  const fenceOf = l => { const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(l); return m && !(m[1][0] === '`' && m[2].includes('`')) ? { ch: m[1][0], n: m[1].length, info: m[2].trim() } : null; };
  // The line after a fenced block's last one. A fence that is never closed runs to the end.
  const fenceEnd = (lines, i, f) => {
    for (let j = i + 1; j < lines.length; j++) { const t = lines[j].trim(); if (t.length >= f.n && t === f.ch.repeat(t.length)) return j + 1; }
    return lines.length;
  };
  const headingOf = l => {
    const m = /^[ \t]*(#{1,6})[ \t]+(\S.*)$/.exec(l); if (!m) return null;
    const t = m[2].trimEnd(); let e = t.length;
    while (e && t[e - 1] === '#') e--;
    return { n: m[1].length, text: e < t.length && (!e || isSpace(t[e - 1])) ? t.slice(0, e).trimEnd() : t };
  };
  const quoteOf = l => { const m = /^[ \t]*&gt; ?(.*)$/.exec(l); return m ? m[1] : null; };
  const markerOf = l => { const m = /^[ \t]*(?:[-*+]|(\d{1,9})[.)])[ \t]+(\S.*)$/.exec(l); return m && !isRule(l) ? { ordered: m[1] !== undefined, n: Number(m[1]), text: m[2] } : null; };
  const isDivider = l => { const t = l.trim(); return t.includes('|') && t.includes('-') && /^[|:\- \t]+$/.test(t) && t.replace(/^\||\|$/g, '').split('|').every(x => /^:?-+:?$/.test(x.trim())); };
  const isTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && isDivider(lines[i + 1]);
  // A line that ends the paragraph or the list item before it. A number over 99 is more likely a year than a list.
  const starts = (lines, i, ld, qd) => {
    const l = lines[i], m = ld < LISTS && markerOf(l);
    return !!(fenceOf(l) || headingOf(l) || isRule(l) || isTable(lines, i) || (qd < QUOTES && quoteOf(l) !== null) || (m && (!m.ordered || m.n < 100)));
  };
  // A row's cells. A | inside a link (page titles are full of them) or after a \ is part of the text.
  function cellsOf(l) {
    const s = l.trim(), S = scan(s), out = [];
    let from = s[0] === '|' ? 1 : 0, i = from;
    while (i < s.length) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '|') { out.push(s.slice(from, i)); from = ++i; }
      else if (s[i] === '[' && S.pair.has(i) && s[S.pair.get(i) + 1] === '(') { const a = address(s, S.pair.get(i) + 1); i = a ? a.to : i + 1; }
      else i++;
    }
    if (from < s.length) out.push(s.slice(from));
    return out.map(x => x.replace(/\\\|/g, '|').trim());
  }

  // ld and qd are how many lists and quotes these lines sit in. Returns the blocks, each a string.
  function blocks(X, lines, ld, qd) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      const f = fenceOf(l), h = f ? null : headingOf(l);
      if (f) {
        const to = fenceEnd(lines, i, f), last = lines[to - 1].trim(), closed = to - 1 > i && last === f.ch.repeat(last.length) && last.length >= f.n, by = indent(l);
        const body = lines.slice(i + 1, closed ? to - 1 : to).map(x => dedent(x, by));
        if (/\s/.test(f.info)) body.unshift(f.info);
        out.push(`<pre tabindex="0"><code>${body.join('\n')}</code></pre>`);
        i = to;
      } else if (h) {
        while (X.heads.length && X.heads[X.heads.length - 1] >= h.n) X.heads.pop();
        X.heads.push(h.n);
        const n = Math.min(6, X.level + X.heads.length - 1);
        if (h.text) out.push(`<h${n}>${inline(X, h.text)}</h${n}>`);
        i++;
      } else if (isRule(l)) { out.push('<hr>'); i++; }
      else if (isTable(lines, i)) {
        // Rows may be uneven: each one shows the cells it has.
        const head = cellsOf(l).map(t => t ? `<th scope="col">${inline(X, t)}</th>` : '<td></td>').join('');
        const rows = [];
        for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(`<tr>${cellsOf(lines[i]).map(t => `<td>${inline(X, t)}</td>`).join('')}</tr>`);
        out.push(`<div class="tblwrap"><table class="amd-t"><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      } else if (qd < QUOTES && quoteOf(l) !== null) {
        const inner = [];
        for (; i < lines.length && quoteOf(lines[i]) !== null; i++) inner.push(quoteOf(lines[i]));
        out.push(`<blockquote>${blocks(X, inner, ld, qd + 1).join('')}</blockquote>`);
      } else if (ld < LISTS && markerOf(l)) i = list(X, lines, i, ld + 1, qd, out);
      else {
        const text = [l.trim()];
        for (i++; i < lines.length && lines[i].trim() && !starts(lines, i, ld, qd); i++) text.push(lines[i].trim());
        out.push(`<p>${inline(X, text.join('\n'))}</p>`);
      }
    }
    return out;
  }
  // One list from line i: adds it to out and returns the line after it. A marker is nested only when it is indented at
  // least two spaces more than its parent, because engines indent unevenly; in the second list every marker is an item.
  function list(X, lines, i, ld, qd, out) {
    const first = markerOf(lines[i]), items = [];
    for (let m = first; m && m.ordered === first.ordered; m = i < lines.length ? markerOf(lines[i]) : null) {
      const at = indent(lines[i]) + 2, own = [m.text];
      let gap = false;
      for (i++; i < lines.length;) {
        const l = lines[i];
        if (!l.trim()) { own.push(''); gap = true; i++; continue; }
        const deep = indent(l) >= at, f = deep ? fenceOf(l) : null;
        if (f) { for (const to = fenceEnd(lines, i, f); i < to; i++) own.push(dedent(lines[i], at)); gap = false; continue; }
        if (markerOf(l) ? !(deep && ld < LISTS) : !deep && (gap || starts(lines, i, ld, qd))) break;
        own.push(dedent(l, at)); gap = false; i++;
      }
      const body = blocks(X, own, ld, qd);
      if (body.length && body[0].startsWith('<p>')) body[0] = body[0].slice(3, -4);
      items.push(`<li>${body.join('')}</li>`);
    }
    const tag = first.ordered ? 'ol' : 'ul';
    out.push(`<${tag}${first.ordered && first.n !== 1 ? ` start="${first.n}"` : ''}>${items.join('')}</${tag}>`);
    return i;
  }

  P.answerMd = (md, { level = 4, sources = [] } = {}) => {
    if (typeof md !== 'string' || !md.trim()) return '';
    const titles = new Set((Array.isArray(sources) ? sources : []).map(x => (x && typeof x.title === 'string' ? x.title.replace(/\s+/g, ' ').trim() : '')).filter(Boolean));
    const X = { level: Math.min(6, Math.max(2, level)), heads: [], titles };
    return blocks(X, P.c.esc(md).split(/\r\n|[\n\r\u2028\u2029]/), 0, 0).join('');
  };
})(typeof window !== 'undefined' ? window : globalThis);
