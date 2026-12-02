// The visible blocks of a page and a compare of two block lists. Pure: no
// network, no package. The tokenizer is small on purpose and reads text the way
// a browser's textContent does, so the review overlay can find the same blocks.

export type BlockKind = 'heading' | 'paragraph' | 'list item' | 'button' | 'link' | 'image';
export interface Block { what: BlockKind; text: string; level?: number }
export interface Bullet { change: 'changed' | 'added' | 'removed'; what: BlockKind; text: string; was?: string }

export const MAX_BLOCKS = 3000;
export const MAX_CELLS = 4_000_000;
export const TEXT_MAX = 1000;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const SKIPPED = new Set(['head', 'noscript', 'template', 'svg']);
const RAW_TEXT = new Set(['script', 'style']);
const SCOPE = new Set(['ul', 'ol', 'dl', 'table']);
const CLOSES_SAME = new Set(['li', 'dt', 'dd', 'td', 'th', 'tr']);
const TEXT_BLOCKS: Record<string, BlockKind> = {
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  p: 'paragraph', blockquote: 'paragraph', figcaption: 'paragraph', td: 'paragraph', th: 'paragraph', dt: 'paragraph', dd: 'paragraph',
  li: 'list item'
};

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '\u2014', ndash: '\u2013',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™'
};

function decode(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex as string, 16);
    if (!(code > 0 && code <= 0x10ffff)) return whole;
    return String.fromCodePoint(code);
  });
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const name = (m[1] ?? '').toLowerCase();
    if (!(name in out)) out[name] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

function fileName(src: string): string {
  const path = src.split(/[?#]/)[0] ?? '';
  const last = path.slice(path.lastIndexOf('/') + 1).trim();
  try { return decodeURIComponent(last); } catch { return last; }
}

interface Open { name: string; slot?: Slot }
interface Slot { what: BlockKind; level?: number; text: string; isText: boolean; wrapsText: boolean }

// Tag with attributes that may hold a ">" inside quotes; a plain fallback keeps
// a stray quote from swallowing the page.
const TAG_QUOTED = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
const TAG_PLAIN = /<(\/?)([a-zA-Z][\w:-]*)([^>]*)>/y;

export function blocksOf(html: string): Block[] | null {
  const slots: Slot[] = [];
  const stack: Open[] = [];
  const len = html.length;
  let pos = 0;

  const inTextBlock = () => stack.some(o => o.slot?.isText);

  const addText = (raw: string) => {
    if (!raw) return;
    for (let i = stack.length - 1; i >= 0; i--) {
      const slot = stack[i]?.slot;
      if (slot) { slot.text += decode(raw); return; }
    }
  };

  const closeNearest = (name: string, stopAtScope: boolean): boolean => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const at = stack[i]?.name ?? '';
      if (at === name) { stack.length = i; return true; }
      if (stopAtScope && SCOPE.has(at)) return false;
    }
    return false;
  };

  const skipContainer = (name: string, from: number): number => {
    if (name === 'head') {
      // An omitted </head> ends at the body.
      const headEnd = /<\/head\s*>|<body\b/gi;
      headEnd.lastIndex = from;
      const hit = headEnd.exec(html);
      if (!hit) return len;
      return hit[0].startsWith('</') ? hit.index + hit[0].length : hit.index;
    }
    const re = new RegExp(`<(/?)${name}\\b[^>]*>`, 'gi');
    re.lastIndex = from;
    let depth = 1;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      if (m[1]) { depth--; if (depth === 0) return m.index + m[0].length; }
      else if (!m[0].endsWith('/>')) depth++;
    }
    return len;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) { addText(html.slice(pos)); break; }
    addText(html.slice(pos, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      pos = end === -1 ? len : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      pos = end === -1 ? len : end + 1;
      continue;
    }
    TAG_QUOTED.lastIndex = lt;
    let m = TAG_QUOTED.exec(html);
    if (!m) { TAG_PLAIN.lastIndex = lt; m = TAG_PLAIN.exec(html); }
    if (!m) { addText('<'); pos = lt + 1; continue; }
    pos = lt + m[0].length;
    const closing = m[1] === '/';
    const name = (m[2] ?? '').toLowerCase();
    const rawAttrs = m[3] ?? '';

    if (closing) { closeNearest(name, false); continue; }

    // A slash closes the tag only alone, after whitespace or after a closing quote, never inside an unquoted value like href=/about/.
    const selfClosed = /(?:^|[\s"'])\/\s*$/.test(rawAttrs);
    if (SKIPPED.has(name)) {
      if (!selfClosed) pos = skipContainer(name, pos);
      continue;
    }
    if (RAW_TEXT.has(name)) {
      if (selfClosed) continue;
      const end = html.slice(pos).search(new RegExp(`</${name}`, 'i'));
      if (end === -1) { pos = len; continue; }
      const close = html.indexOf('>', pos + end);
      pos = close === -1 ? len : close + 1;
      continue;
    }

    if (name === 'p') closeNearest('p', true);
    else if (CLOSES_SAME.has(name)) closeNearest(name, true);

    if (name === 'img') {
      const a = attrsOf(rawAttrs);
      const text = collapse(a.alt ?? '') || collapse(fileName(a.src ?? ''));
      slots.push({ what: 'image', text, isText: false, wrapsText: false });
      continue;
    }
    if (VOID.has(name) || selfClosed) continue;

    const open: Open = { name };
    const textKind = TEXT_BLOCKS[name];
    if (textKind) {
      for (const o of stack) if (o.slot && !o.slot.isText) o.slot.wrapsText = true;
      const slot: Slot = { what: textKind, text: '', isText: true, wrapsText: false };
      if (name.length === 2 && name[0] === 'h') slot.level = Number(name[1]);
      slots.push(slot);
      open.slot = slot;
    } else if ((name === 'button' || name === 'a') && !inTextBlock()) {
      const role = (attrsOf(rawAttrs).role ?? '').trim().toLowerCase();
      const what: BlockKind = name === 'button' || role === 'button' ? 'button' : 'link';
      const slot: Slot = { what, text: '', isText: false, wrapsText: false };
      slots.push(slot);
      open.slot = slot;
    }
    stack.push(open);
  }

  const out: Block[] = [];
  for (const s of slots) {
    if (s.wrapsText) continue;
    const text = collapse(s.text);
    if (!text) continue;
    out.push(s.level ? { what: s.what, text, level: s.level } : { what: s.what, text });
  }
  return out.length > MAX_BLOCKS ? null : out;
}

function cut(s: string): string {
  if (s.length <= TEXT_MAX) return s;
  let end = TEXT_MAX;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return s.slice(0, end);
}

export function compareBlocks(live: Block[], review: Block[]): Bullet[] | null {
  const key = (b: Block) => `${b.what}\0${b.text}`;
  const a = live.map(key);
  const b = review.map(key);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) return null;

  // L[i][j] is the longest common run of a[start+i..] and b[start+j..].
  const w = m + 1;
  const L = new Uint32Array((n + 1) * w);
  const at = (i: number, j: number): number => L[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = a[start + i] === b[start + j]
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const bullets: Bullet[] = [];
  let removed: Block[] = [];
  let added: Block[] = [];
  const flush = () => {
    const used = new Array<boolean>(removed.length).fill(false);
    const adds: Bullet[] = [];
    for (const x of added) {
      const k = removed.findIndex((r, idx) => !used[idx] && r.what === x.what);
      const r = removed[k];
      if (r) {
        used[k] = true;
        adds.push({ change: 'changed', what: x.what, text: cut(x.text), was: cut(r.text) });
      } else adds.push({ change: 'added', what: x.what, text: cut(x.text) });
    }
    removed.forEach((r, k) => { if (!used[k]) bullets.push({ change: 'removed', what: r.what, text: cut(r.text) }); });
    bullets.push(...adds);
    removed = [];
    added = [];
  };

  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const x = live[start + i];
    const y = review[start + j];
    if (x && y && i < n && j < m && a[start + i] === b[start + j]) { flush(); i++; j++; }
    else if (x && i < n && (j >= m || at(i + 1, j) >= at(i, j + 1))) { removed.push(x); i++; }
    else if (y) { added.push(y); j++; }
    else break;
  }
  flush();
  return bullets;
}
