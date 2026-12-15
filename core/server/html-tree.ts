// A page's HTML as a small tree, and the tracker's click paths matched against it. Pure: no network, no package.
//   treeOf(html)            the body, with its elements and text. Null for a page over MAX_NODES elements or MAX_DEPTH levels.
//   parsePath(s)            a path as the tracker's path() writes it (core/tracker/tracker.js), read into its parts
//   findAll(body, segs, a)  every element the path matches; anchored means the first part is a child of body
//   pathOfNode(n)           the path the tracker would store for a click on this element
//   settled(n)              false where a browser rearranges the markup, so a match there proves nothing
// The tree has to have the browser's shape, not the source's: a path counts siblings, so one element in the wrong place
// gives a click another element's name. That is why a block ends an open p, a stray </p> makes an empty one, and a slash
// closes only svg tags. Where a browser moves elements about (a link inside a link, a div straight inside a table) the
// parent they move within is marked instead. No tbody is added, so a page whose table rows have none answers nothing to a
// path through a tbody. Scripts, styles, frames and form fields keep no content: what a field holds never enters the tree.
import { attrsOf, decode, TAG_PLAIN, TAG_QUOTED, VOID } from './review-blocks.ts';

export interface PageNode { tag: string; attrs: Record<string, string>; parent: PageNode | null; kids: Array<PageNode | string> }
/** One part of a path. attr.value null means any value. */
export interface Seg { tag: string | null; id: string | null; attr: { name: string; value: string | null } | null; nth: number | null }

export const MAX_NODES = 20_000;
/** The levels a browser nests before it flattens the rest. */
export const MAX_DEPTH = 512;
/** The levels and the characters the tracker keeps of a path. */
export const PATH_LEVELS = 6;
const PATH_CHARS = 200;

const words = (s: string) => new Set(s.split(' '));
export const HEADINGS = words('h1 h2 h3 h4 h5 h6');
/** Blocks: they end an open p, and their text stands apart from its neighbours'. */
export const BLOCKS = words('address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre search section summary table ul');
// What ends a search up the stack for an end tag of an inline element, and for one of a block.
const SPECIAL = new Set([...BLOCKS, ...words('body button caption col colgroup foreignobject iframe marquee object select tbody td template textarea tfoot th thead tr')]);
const SCOPE = words('body caption foreignobject marquee object table td template th');
const TABLE = words('caption col colgroup tbody td tfoot th thead tr');
const IN_TABLE = words('table tbody tfoot thead tr');
const FORMATTING = words('a b big code em font i nobr s small strike strong tt u');
const IN_HEAD = words('base link meta noscript script style template title');
const NO_CONTENT = words('iframe noembed noframes noscript script select style textarea title xmp');

const moved = new WeakSet<PageNode>();

export function treeOf(html: string): PageNode | null {
  const body: PageNode = { tag: 'body', attrs: {}, parent: null, kids: [] };
  const stack: PageNode[] = [body];
  const len = html.length;
  let pos = 0, count = 0, head = true;

  const top = () => stack[stack.length - 1] as PageNode;
  // A template's content is not on the page, so nothing is attached to it.
  const attach = (n: PageNode | string) => { if (top().tag !== 'template') top().kids.push(n); };
  const addText = (raw: string) => {
    if (!raw || (head && !raw.trim())) return;
    head = false;
    attach(decode(raw));
  };
  /** Closes the nearest open element that is one of these, unless one in stop comes first. */
  const close = (is: (tag: string) => boolean, stop: (tag: string) => boolean): boolean => {
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = (stack[i] as PageNode).tag;
      if (is(tag)) { stack.length = i; return true; }
      if (stop(tag)) return false;
    }
    return false;
  };
  const scope = (tag: string) => SCOPE.has(tag);
  const buttonScope = (tag: string) => tag === 'button' || SCOPE.has(tag);
  const inSvg = (): boolean => {
    for (let i = stack.length - 1; i > 0; i--) {
      const tag = (stack[i] as PageNode).tag;
      if (tag === 'svg' || tag === 'math') return true;
      if (SPECIAL.has(tag)) return false;
    }
    return false;
  };
  /** The open inline element of this name, and whether a block was opened inside it since. */
  const inline = (name: string): { node: PageNode; crossed: boolean } | null => {
    let crossed = false;
    for (let i = stack.length - 1; i > 0; i--) {
      const node = stack[i] as PageNode;
      if (node.tag === name) return { node, crossed };
      if (SCOPE.has(node.tag)) return null;
      if (SPECIAL.has(node.tag)) crossed = true;
    }
    return null;
  };

  const endTag = (name: string) => {
    if (name === 'body' || name === 'html') return;
    if (name === 'p') {
      if (!close(t => t === 'p', buttonScope)) { attach({ tag: 'p', attrs: {}, parent: top(), kids: [] }); count++; }
    } else if (HEADINGS.has(name)) close(t => HEADINGS.has(t), scope);
    else if (name === 'li') close(t => t === 'li', t => t === 'ul' || t === 'ol' || SCOPE.has(t));
    else if (TABLE.has(name)) close(t => t === name, t => t === 'table' || t === 'template');
    else if (name === 'table') close(t => t === 'table', t => t === 'template');
    else if (SPECIAL.has(name)) close(t => t === name, scope);
    else {
      const open = FORMATTING.has(name) && !inSvg() ? inline(name) : null;
      if (open?.crossed) { if (open.node.parent) moved.add(open.node.parent); return; }
      close(t => t === name, t => SPECIAL.has(t));
    }
  };

  /** Closes what this start tag closes in a browser. False when the browser drops the tag. */
  const makeRoom = (name: string): boolean => {
    if (name === 'form' && stack.some(n => n.tag === 'form')) return false;
    if (name === 'li' || name === 'dt' || name === 'dd') {
      const same = name === 'li' ? (t: string) => t === 'li' : (t: string) => t === 'dt' || t === 'dd';
      close(same, t => SPECIAL.has(t) && t !== 'address' && t !== 'div' && t !== 'p');
    }
    if (BLOCKS.has(name)) close(t => t === 'p', buttonScope);
    if (HEADINGS.has(name) && HEADINGS.has(top().tag)) stack.pop();
    const table = (t: string) => t === 'table' || t === 'template';
    if (name === 'td' || name === 'th') close(t => t === 'td' || t === 'th', t => t === 'tr' || table(t));
    else if (name === 'tr') close(t => t === 'tr', table);
    else if (name === 'tbody' || name === 'thead' || name === 'tfoot') close(t => t === 'tbody' || t === 'thead' || t === 'tfoot', table);
    else if (IN_TABLE.has(top().tag) && !TABLE.has(name) && !IN_HEAD.has(name) && name !== 'form') {
      // A browser takes this out of the table and puts it before it.
      const t = stack.map(n => n.tag).lastIndexOf('table');
      if (t > 0) moved.add(stack[t - 1] as PageNode);
    }
    if (name === 'button') close(t => t === 'button', scope);
    if (name === 'a') {
      const open = inline('a');
      if (open?.crossed) { if (open.node.parent) moved.add(open.node.parent); }
      else if (open) close(t => t === 'a', scope);
    }
    return true;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) { addText(html.slice(pos)); break; }
    addText(html.slice(pos, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 2);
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
    const name = (m[2] ?? '').toLowerCase();
    if (m[1] === '/') {
      if (name === 'head') head = false;
      else if (!head) endTag(name);
      continue;
    }
    if (name === 'html' || name === 'head') continue;
    if (name === 'body') { head = false; continue; }

    const svg = inSvg();
    if (NO_CONTENT.has(name) && !(svg && name === 'title')) {
      const end = new RegExp(`</${name}\\b[^>]*>`, 'gi');
      end.lastIndex = pos;
      const hit = end.exec(html);
      pos = hit ? hit.index + hit[0].length : len;
      if (head && IN_HEAD.has(name)) continue;
    } else if (head && VOID.has(name) && IN_HEAD.has(name)) continue;
    head = false;

    if (!svg && !makeRoom(name)) continue;
    if (++count > MAX_NODES) return null;
    const node: PageNode = { tag: name, attrs: attrsOf(m[3] ?? ''), parent: top(), kids: [] };
    attach(node);
    const closed = svg || name === 'svg' || name === 'math' ? /(?:^|[\s"'])\/\s*$/.test(m[3] ?? '') : VOID.has(name);
    if (closed || (NO_CONTENT.has(name) && !(svg && name === 'title'))) continue;
    stack.push(node);
    if (stack.length > MAX_DEPTH) return null;
  }
  return body;
}

/** False when the element sits where a browser rearranges the markup: its place in this tree is not its place on the page. */
export function settled(n: PageNode): boolean {
  for (let p = n.parent; p; p = p.parent) if (moved.has(p)) return false;
  return true;
}

// ---------- Paths ----------

const ID = /^[A-Za-z][\w-]{0,59}$/;
const DATA_NAME = /^data-[a-z0-9-]{1,30}$/;
const DATA_VALUE = /^[\w-]{1,30}$/;
const SEG = /^([a-z][a-z0-9-]*)(?:\[(data-[a-z0-9-]{1,30})(?:="([\w-]{1,30})")?\]|:nth-of-type\(([1-9]\d{0,5})\))?$/;

/** The parts of a path in the tracker's forms: #id (first only), tag[data-x="v"], tag:nth-of-type(n), and also tag[data-x]
 * (any value) and a bare tag. Null for anything else. */
export function parsePath(s: string): Seg[] | null {
  const out: Seg[] = [];
  for (const [i, part] of s.split(' > ').entries()) {
    if (i === 0 && part.startsWith('#') && ID.test(part.slice(1))) { out.push({ tag: null, id: part.slice(1), attr: null, nth: null }); continue; }
    const m = SEG.exec(part);
    if (!m) return null;
    out.push({ tag: m[1] as string, id: null, attr: m[2] ? { name: m[2], value: m[3] ?? null } : null, nth: m[4] ? Number(m[4]) : null });
  }
  return out;
}

interface Place { nth: number; at: number }
interface Index { place: Map<PageNode, Place>; by: Map<string, PageNode[]>; bareRows: boolean }
const indexes = new WeakMap<PageNode, Index>();

/** Every element's place, and the elements by id, by tag and by tag and place. Made once per page. */
function indexOf(body: PageNode): Index {
  const have = indexes.get(body);
  if (have) return have;
  const ix: Index = { place: new Map(), by: new Map(), bareRows: false };
  const add = (key: string, n: PageNode) => { const l = ix.by.get(key); if (l) l.push(n); else ix.by.set(key, [n]); };
  const walk = (parent: PageNode) => {
    const seen = new Map<string, number>();
    for (const n of parent.kids) {
      if (typeof n === 'string') continue;
      const nth = (seen.get(n.tag) ?? 0) + 1;
      seen.set(n.tag, nth);
      ix.place.set(n, { nth, at: ix.place.size });
      add(n.tag, n);
      add(`${n.tag}:${nth}`, n);
      if (n.attrs.id) add(`#${n.attrs.id}`, n);
      if (n.tag === 'tr' && parent.tag === 'table') ix.bareRows = true;
      walk(n);
    }
  };
  walk(body);
  indexes.set(body, ix);
  return ix;
}

/** Elements by tag ("nav") or id ("#cta"), in page order. */
export const byName = (body: PageNode, name: string): PageNode[] => indexOf(body).by.get(name) ?? [];

/** The element's place in page order, a number no other element of the page has. */
export const orderOf = (body: PageNode, n: PageNode): number => indexOf(body).place.get(n)?.at ?? -1;

function fits(n: PageNode, seg: Seg, ix: Index): boolean {
  if (seg.id !== null) return n.attrs.id === seg.id;
  if (n.tag !== seg.tag) return false;
  if (seg.attr && !(Object.hasOwn(n.attrs, seg.attr.name) && (seg.attr.value === null || n.attrs[seg.attr.name] === seg.attr.value))) return false;
  return seg.nth === null || ix.place.get(n)?.nth === seg.nth;
}

export function findAll(body: PageNode, segs: Seg[], anchored: boolean): PageNode[] {
  const ix = indexOf(body);
  const last = segs[segs.length - 1];
  if (!last || (ix.bareRows && segs.some(s => s.tag === 'tbody'))) return [];
  const key = last.id !== null ? `#${last.id}` : last.nth !== null ? `${last.tag}:${last.nth}` : last.tag as string;
  return (ix.by.get(key) ?? []).filter(hit => {
    let n: PageNode | null = hit;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (!n || !n.parent || !fits(n, segs[i] as Seg, ix)) return false;
      n = n.parent;
    }
    return !anchored || n?.parent === null;
  });
}

/** The path the tracker stores for a click on this element (path() in core/tracker/tracker.js): at most 6 levels and 200
 * characters, ending early at an id. */
export function pathOfNode(n: PageNode): string {
  let body = n;
  while (body.parent) body = body.parent;
  const ix = indexOf(body), out: string[] = [];
  for (let e: PageNode | null = n, i = 0; e?.parent && i < PATH_LEVELS; i++, e = e.parent) {
    if (ID.test(e.attrs.id ?? '')) { out.unshift(`#${e.attrs.id}`); break; }
    const data = Object.entries(e.attrs).find(([name, value]) => DATA_NAME.test(name) && DATA_VALUE.test(value));
    out.unshift(data ? `${e.tag}[${data[0]}="${data[1]}"]` : `${e.tag}:nth-of-type(${ix.place.get(e)?.nth ?? 1})`);
  }
  while (out.join(' > ').length > PATH_CHARS) out.shift();
  return out.join(' > ');
}
