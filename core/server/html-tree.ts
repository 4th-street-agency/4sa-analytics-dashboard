// A page's HTML as a small tree, and the tracker's click paths matched against it. Pure: no network, no package.
//   treeOf(html)            the body, with its elements and text, or null for a page that cannot be read for sure
//   parsePath(s)            a path as the tracker's path() writes it (core/tracker/tracker.js), read into its parts
//   findAll(body, segs, a)  every element the path matches; anchored means the first part is a child of body
//   pathOfNode(n)           the path the tracker would store for a click on this element
// The tree has to have the browser's shape, not the source's: a path counts siblings, so one element in the wrong place
// gives a click another element's name. So this reads tags as the HTML standard's tokenizer does, and follows its rules
// for the markup people write on purpose: a block ends an open p, a stray </p> makes an empty one, li, dt, dd and table
// cells end the one before, and a slash closes only svg tags. It does not imitate how a browser repairs broken markup. Where
// a browser would move, copy or reopen an element, the whole page is null, as it is over MAX_NODES elements, MAX_DEPTH
// levels or WORK_MAX steps: a page with no names is better than one with a wrong name. Such markup is:
//   a formatting element (b, strong, a and so on) closed by anything but its own end tag, or whose end tag comes while a
//   block inside it is still open; a link in a link; text or an element straight inside a table; a table part in the
//   wrong place; a form ended early or never; an HTML tag inside an svg; anything but options in a select.
// No tbody is added, so a page whose table rows have none answers nothing to a path through a tbody. Scripts, styles,
// templates, frames and form fields keep no content: what a field holds never enters the tree.
// Text is kept with its runs of spaces as one. An entity this server does not know becomes UNREADABLE, so a name that
// holds one is never taken as exact.
// Every step here costs a fixed amount of work for each character or element, and walks up the page are counted, so a page
// built to be slow is given up on instead of holding up the server.
import { decode, VOID } from './review-blocks.ts';

export interface PageNode { tag: string; attrs: Record<string, string>; parent: PageNode | null; kids: Array<PageNode | string> }
/** One part of a path. attr.value null means any value. */
export interface Seg { tag: string | null; id: string | null; attr: { name: string; value: string | null } | null; nth: number | null }

export const MAX_NODES = 20_000;
/** The levels a browser nests before it flattens the rest. */
export const MAX_DEPTH = 512;
/** The steps one page may cost: reading it, then matching and naming one set of rows on it (heat-elements.ts). */
export const WORK_MAX = 30_000_000;
/** What stands for a character that could not be read. */
export const UNREADABLE = '�';
/** The levels and the characters the tracker keeps of a path. */
export const PATH_LEVELS = 6;
const PATH_CHARS = 200;

/** Steps left. spend throws OutOfWork when there are none. */
export interface Work { left: number }
export class OutOfWork extends Error {}
export function spend(work: Work, steps: number): void {
  work.left -= steps;
  if (work.left < 0) throw new OutOfWork('This page takes too long to read.');
}
/** Markup a browser repairs in a way this does not follow. */
class Broken extends Error {}

const words = (s: string) => new Set(s.split(' '));
export const HEADINGS = words('h1 h2 h3 h4 h5 h6');
/** Blocks: they end an open p, and their text stands apart from its neighbours'. */
export const BLOCKS = words('address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre search section summary table ul');
// The end tags that close down to their own element, whatever is open inside it.
const CLOSES_DOWN = new Set([...BLOCKS, ...words('applet button listing marquee object')]);
// What an end tag of any other element does not reach past.
const SPECIAL = new Set([...CLOSES_DOWN, ...words('body caption col colgroup tbody td tfoot th thead tr')]);
SPECIAL.delete('dialog');
const SCOPE = words('applet body caption marquee object table td th');
const TABLE = words('caption col colgroup tbody td tfoot th thead tr');
const IN_TABLE = words('colgroup table tbody tfoot thead tr');
const FORMATTING = words('a b big code em font i nobr s small strike strong tt u');
const NO_END = new Set([...VOID, ...words('basefont bgsound keygen param')]);
const IN_HEAD = words('base basefont bgsound link meta noscript script style title');
/** Their content is text to a browser, up to their own end tag. */
const RAW = words('iframe noembed noframes noscript script style textarea title xmp');
/** Their end tag may be left out, so </form> closes them. */
const IMPLIED = words('dd dt li optgroup option p rb rp rt rtc');
const RUBY = words('rb rp rt rtc');
// A browser ends an svg at any of these.
const ENDS_SVG = words('b big blockquote body br center code dd div dl dt em embed font h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var');
/** What holds HTML inside each. */
const HTML_IN: Record<'svg' | 'math', Set<string>> = { svg: words('desc foreignobject title'), math: words('mi mn mo ms mtext') };
// Read by rules of their own inside math.
const ODD_IN_MATH = words('annotation-xml malignmark mglyph');
const IN_SELECT = words('hr optgroup option');
const NEVER = words('frame frameset image plaintext');

// Entities a browser reads without their semicolon, at the start of a longer word too: what they come to depends on what
// follows, so they are not read here.
const LEGACY = new RegExp('^(?:amp|lt|gt|quot|AMP|LT|GT|QUOT|COPY|REG|nbsp|iexcl|cent|pound|curren|yen|brvbar|sect|uml|copy|ord[fm]|laquo|raquo|not|shy|reg|macr|deg|plusmn|sup[123]|acute|micro|para|middot|cedil|frac1[24]|frac34|iquest|times|divide|szlig|ETH|eth|THORN|thorn'
  + '|[AEIOUaeiou](?:grave|acute|circ|uml)|[ANOano]tilde|[Yy]acute|yuml|[Aa]ring|AElig|aelig|[Cc]cedil|[Oo]slash)');
/** Text with its entities read, and UNREADABLE for any that are not known. */
export function readText(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(?:#[0-9a-zA-Z]*;?|[a-zA-Z][a-zA-Z0-9]*;?)/g, whole => {
    if (whole[1] !== '#' && !whole.endsWith(';')) return LEGACY.test(whole.slice(1)) ? UNREADABLE : whole;
    const text = decode(whole), code = text.codePointAt(0) ?? 0;
    // Numbers 128 to 159 are read by another table, and half a character is none.
    return text === whole || (whole[1] === '#' && ((code >= 0x80 && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff))) ? UNREADABLE : text;
  });
}

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13 && c !== 11);
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const GT = 62, SLASH = 47, EQUALS = 61;

interface Tag { attrs: Record<string, string>; selfClosed: boolean; end: number }
/** A tag's attributes, from just after its name, as the HTML standard reads them. Null when the page ends inside the tag. */
function readTag(html: string, from: number): Tag | null {
  const attrs = Object.create(null) as Record<string, string>, len = html.length;
  let i = from;
  for (;;) {
    while (i < len && isSpace(html.charCodeAt(i))) i++;
    if (i >= len) return null;
    const c = html.charCodeAt(i);
    if (c === GT) return { attrs, selfClosed: false, end: i + 1 };
    if (c === SLASH) {
      if (html.charCodeAt(i + 1) === GT) return { attrs, selfClosed: true, end: i + 2 };
      i++;
      continue;
    }
    const start = i++;
    for (; i < len; i++) { const d = html.charCodeAt(i); if (isSpace(d) || d === SLASH || d === GT || d === EQUALS) break; }
    const name = html.slice(start, i).toLowerCase();
    while (i < len && isSpace(html.charCodeAt(i))) i++;
    let value = '';
    if (html.charCodeAt(i) === EQUALS) {
      i++;
      while (i < len && isSpace(html.charCodeAt(i))) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        if (close === -1) return null;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        const at = i;
        for (; i < len; i++) { const d = html.charCodeAt(i); if (isSpace(d) || d === GT) break; }
        value = html.slice(at, i);
      }
    }
    if (!(name in attrs)) attrs[name] = readText(value);
  }
}

/** Where the end tag of a text-only element starts, or the end of the page. */
function rawEnd(html: string, name: string, from: number): number {
  for (let at = html.indexOf('</', from); at !== -1; at = html.indexOf('</', at + 2)) {
    const after = at + 2 + name.length, c = html.charCodeAt(after);
    if ((isSpace(c) || c === SLASH || c === GT) && html.slice(at + 2, after).toLowerCase() === name) return at;
  }
  return html.length;
}

/** The work reading each page took, so naming it is held to what is left. */
const readCost = new WeakMap<PageNode, number>();
export const workLeft = (body: PageNode): Work => ({ left: WORK_MAX - (readCost.get(body) ?? 0) });

export function treeOf(html: string): PageNode | null {
  const work: Work = { left: WORK_MAX };
  try {
    const body = read(html, work);
    if (body) readCost.set(body, WORK_MAX - work.left);
    return body;
  } catch (err) {
    if (err instanceof Broken || err instanceof OutOfWork) return null;
    throw err;
  }
}

/** An open element. svg: it is an svg's or a math's own element, so their rules hold inside it, unless it holds HTML. */
interface Open { node: PageNode; svg: 'svg' | 'math' | null }
const holdsHtml = (o: Open): boolean => !o.svg || HTML_IN[o.svg].has(o.node.tag);

function read(html: string, work: Work): PageNode | null {
  const body: PageNode = { tag: 'body', attrs: {}, parent: null, kids: [] };
  const stack: Open[] = [{ node: body, svg: null }];
  const len = html.length;
  let pos = 0, count = 0, head = true, inForm = false, lateEnd = 0;
  // Without this doctype a browser may keep an old page's rule, where a table does not end an open p.
  const modern = /^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<!doctype\s+html\s*>/i.test(html.slice(0, 2000));
  spend(work, len);
  if (html.includes('\0')) return null;

  const top = () => stack[stack.length - 1] as Open;
  const inSvg = () => !holdsHtml(top());
  const attach = (n: PageNode | string) => top().node.kids.push(n);
  const newNode = (tag: string, attrs: Record<string, string>): PageNode => {
    if (++count > MAX_NODES) throw new Broken();
    const node: PageNode = { tag, attrs, parent: top().node, kids: [] };
    attach(node);
    return node;
  };
  const addText = (raw: string) => {
    if (!raw) return;
    const blank = !/[^ \t\n\f\r]/.test(raw), at = top();
    if (blank && head) return;
    head = false;
    if (!at.svg && IN_TABLE.has(at.node.tag) && !blank) throw new Broken();
    // An svg's own script or style is markup to the tokenizer, and still no text to read.
    if (at.svg && (at.node.tag === 'script' || at.node.tag === 'style')) return;
    attach(readText(raw).replace(/\s+/g, ' '));
  };

  /** Closes down to stack[i]. A formatting element closed on the way is one a browser opens again further on. */
  const closeTo = (i: number, own = false) => {
    for (let j = own ? i + 1 : i; j < stack.length; j++) {
      const o = stack[j] as Open;
      if (!o.svg && FORMATTING.has(o.node.tag)) throw new Broken();
    }
    stack.length = i;
  };
  /** The nearest open element that is one of these, or -1 when one in stop comes first. */
  const nearest = (is: (tag: string) => boolean, stop: (tag: string) => boolean): number => {
    for (let i = stack.length - 1; i > 0; i--) {
      spend(work, 1);
      const o = stack[i] as Open;
      if (o.svg) { if (holdsHtml(o)) return -1; continue; }
      if (is(o.node.tag)) return i;
      if (stop(o.node.tag)) return -1;
    }
    return -1;
  };
  const close = (is: (tag: string) => boolean, stop: (tag: string) => boolean): boolean => {
    const i = nearest(is, stop);
    if (i !== -1) closeTo(i);
    return i !== -1;
  };
  const scope = (tag: string) => SCOPE.has(tag);
  const buttonScope = (tag: string) => tag === 'button' || SCOPE.has(tag);
  const aTable = (tag: string) => tag === 'table';

  const endTag = (name: string) => {
    if (top().svg) {
      // Only the svg's own elements: an HTML end tag here is a sign of an svg that was never closed.
      for (let i = stack.length - 1; i > 0 && (stack[i] as Open).svg; i--) {
        spend(work, 1);
        if ((stack[i] as Open).node.tag === name) { stack.length = i; return; }
      }
      throw new Broken();
    }
    if (name === 'body' || name === 'html') return;
    if (name === 'br') throw new Broken();
    if (name === 'p') {
      if (close(t => t === 'p', buttonScope)) return;
      if (IN_TABLE.has(top().node.tag)) throw new Broken();
      newNode('p', {});
    } else if (name === 'form') {
      // A browser takes the form alone out of what is open, and lets no other form start until this one has ended.
      while (inForm && IMPLIED.has(top().node.tag)) stack.pop();
      if (inForm && top().node.tag !== 'form') throw new Broken();
      if (inForm) stack.pop();
      inForm = false;
    } else if (HEADINGS.has(name)) close(t => HEADINGS.has(t), scope);
    else if (name === 'li') close(t => t === 'li', t => t === 'ul' || t === 'ol' || SCOPE.has(t));
    else if (TABLE.has(name)) close(t => t === name, aTable);
    else if (name === 'table') close(aTable, () => false);
    else if (CLOSES_DOWN.has(name)) close(t => t === name, scope);
    else {
      const i = nearest(t => t === name, t => SPECIAL.has(t));
      if (i !== -1) closeTo(i, true);
      else if (FORMATTING.has(name) && nearest(t => t === name, scope) !== -1) throw new Broken();
    }
  };

  /** Closes what this start tag closes in a browser. */
  const makeRoom = (name: string, attrs: Record<string, string>) => {
    if (NEVER.has(name)) throw new Broken();
    if (TABLE.has(name)) {
      if (name === 'td' || name === 'th') close(t => t === 'td' || t === 'th', t => t === 'tr' || aTable(t));
      else if (name === 'tr') close(t => t === 'tr' || t === 'caption' || t === 'colgroup', aTable);
      else if (name !== 'col') close(t => t === 'tbody' || t === 'thead' || t === 'tfoot' || t === 'caption' || t === 'colgroup', aTable);
      const at = top().node.tag, fits = name === 'td' || name === 'th' ? at === 'tr' : name === 'tr' ? at === 'table' || at === 'tbody' || at === 'thead' || at === 'tfoot' : name === 'col' ? at === 'colgroup' || at === 'table' : at === 'table';
      if (!fits) throw new Broken();
      return;
    }
    if (IN_TABLE.has(top().node.tag)) {
      if (name !== 'script' && name !== 'style' && !(name === 'input' && attrs.type?.toLowerCase() === 'hidden')) throw new Broken();
      return;
    }
    if (name === 'form') { if (inForm) throw new Broken(); inForm = true; }
    if (name === 'li' || name === 'dt' || name === 'dd') {
      const same = name === 'li' ? (t: string) => t === 'li' : (t: string) => t === 'dt' || t === 'dd';
      close(same, t => SPECIAL.has(t) && t !== 'address' && t !== 'div' && t !== 'p');
    }
    if (BLOCKS.has(name) || name === 'listing' || name === 'xmp') {
      const p = nearest(t => t === 'p', buttonScope);
      if (p !== -1 && name === 'table' && !modern) throw new Broken();
      if (p !== -1) closeTo(p);
    }
    if (HEADINGS.has(name) && HEADINGS.has(top().node.tag)) stack.pop();
    if (name === 'button') close(t => t === 'button', scope);
    if (name === 'a' || name === 'nobr') {
      for (let i = stack.length - 1; i > 0; i--) {
        spend(work, 1);
        const o = stack[i] as Open;
        if (!o.svg && o.node.tag === name) throw new Broken();
        if (!o.svg && SCOPE.has(o.node.tag) && o.node.tag !== 'table') break;
      }
    }
    if ((name === 'option' || name === 'optgroup') && top().node.tag === 'option') stack.pop();
    if (RUBY.has(name) && RUBY.has(top().node.tag)) throw new Broken();
  };

  /** Past a comment, a doctype or the like. */
  const pastComment = (at: number): number => {
    if (html.startsWith('<!--', at)) {
      if (html.startsWith('>', at + 4)) return at + 5;
      if (html.startsWith('->', at + 4)) return at + 6;
      const end = html.indexOf('-->', at + 4);
      // Looked for once for the whole page, so many comments do not each read to its end.
      if (lateEnd !== -1 && lateEnd < at + 4) lateEnd = html.indexOf('--!>', at + 4);
      if (lateEnd !== -1 && (end === -1 || lateEnd < end)) return lateEnd + 4;
      return end === -1 ? len : end + 3;
    }
    if (top().svg && html.startsWith('<![CDATA[', at)) {
      const end = html.indexOf(']]>', at + 9);
      if (end !== -1 && html.slice(at + 9, end).trim() && top().node.tag !== 'style' && top().node.tag !== 'script') attach(UNREADABLE);
      return end === -1 ? len : end + 3;
    }
    const end = html.indexOf('>', at);
    return end === -1 ? len : end + 1;
  };

  /** Past a template or a select, which keep nothing. What a template leaves open can still reach past its end, so its
   * formatting elements, svgs and own templates have to close in order. */
  const pastOpaque = (name: string, from: number): number => {
    const open = [name];
    for (let at = html.indexOf('<', from); at !== -1; at = html.indexOf('<', at)) {
      const closing = html.charCodeAt(at + 1) === SLASH, c = html.charCodeAt(closing ? at + 2 : at + 1);
      if (!isLetter(c)) {
        at = closing || c === 33 || c === 63 ? pastComment(at) : at + 1;
        continue;
      }
      let i = closing ? at + 2 : at + 1;
      const start = i;
      while (i < len && !isSpace(html.charCodeAt(i)) && html.charCodeAt(i) !== SLASH && html.charCodeAt(i) !== GT) i++;
      const tag = html.slice(start, i).toLowerCase(), got = readTag(html, i);
      if (!got) return len;
      at = got.end;
      const svg = tag === 'svg' || tag === 'math';
      if (closing) {
        if (tag !== name && !svg && !FORMATTING.has(tag)) continue;
        if (open.pop() !== tag) throw new Broken();
        if (!open.length) return at;
        continue;
      }
      if (NEVER.has(tag) || (name === 'select' && !IN_SELECT.has(tag))) throw new Broken();
      if (tag === name && (open.includes('svg') || open.includes('math'))) throw new Broken();
      if (tag === name || FORMATTING.has(tag) || (svg && !got.selfClosed)) open.push(tag);
      else if (RAW.has(tag)) at = pastRaw(tag, at);
      if (open.length > MAX_DEPTH) throw new Broken();
    }
    return len;
  };
  const pastRaw = (name: string, from: number): number => {
    const end = rawEnd(html, name, from);
    if (name === 'script') {
      // Inside <!-- a second <script> takes the next </script> for its own.
      const text = html.slice(from, end), hidden = text.indexOf('<!--');
      if (hidden !== -1 && /<script[\s/>]/i.test(text.slice(hidden))) throw new Broken();
    }
    return end === len ? len : readTag(html, end + 2 + name.length)?.end ?? len;
  };

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) { addText(html.slice(pos)); break; }
    addText(html.slice(pos, lt));
    const closing = html.charCodeAt(lt + 1) === SLASH, first = html.charCodeAt(closing ? lt + 2 : lt + 1);
    if (!isLetter(first)) {
      if (closing && first === GT) pos = lt + 3;
      else if (closing && lt + 2 < len) pos = pastComment(lt);
      else if (first === 33 || first === 63) pos = pastComment(lt);
      else { addText('<'); pos = lt + 1; }
      continue;
    }
    let i = closing ? lt + 2 : lt + 1;
    const start = i;
    while (i < len && !isSpace(html.charCodeAt(i)) && html.charCodeAt(i) !== SLASH && html.charCodeAt(i) !== GT) i++;
    const name = html.slice(start, i).toLowerCase(), got = readTag(html, i);
    if (!got) break;
    pos = got.end;
    if (closing) {
      if (name === 'head') head = false;
      else if (!head) endTag(name);
      continue;
    }
    if (inSvg()) {
      if (ENDS_SVG.has(name) || ODD_IN_MATH.has(name)) throw new Broken();
      const node = newNode(name, got.attrs);
      if (!got.selfClosed) stack.push({ node, svg: top().svg });
    } else {
      if (name === 'html' || name === 'head') continue;
      if (name === 'body') { head = false; continue; }
      if (head && IN_HEAD.has(name)) { if (RAW.has(name)) pos = pastRaw(name, pos); continue; }
      if (name === 'template') { if (!head) newNode(name, got.attrs); pos = pastOpaque(name, pos); continue; }
      head = false;
      makeRoom(name, got.attrs);
      const node = newNode(name, got.attrs);
      if (name === 'select') pos = pastOpaque(name, pos);
      else if (RAW.has(name)) pos = pastRaw(name, pos);
      else if (name === 'svg' || name === 'math') { if (!got.selfClosed) stack.push({ node, svg: name }); }
      else if (!NO_END.has(name)) stack.push({ node, svg: null });
    }
    if (stack.length > MAX_DEPTH) return null;
  }
  return body;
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

/** nth: its place among siblings of the same tag. at: its place on the page. seg: its part of a path. */
interface Place { nth: number; at: number; seg: string }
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
      const data = ID.test(n.attrs.id ?? '') ? null : Object.entries(n.attrs).find(([name, value]) => DATA_NAME.test(name) && DATA_VALUE.test(value));
      const seg = data === null ? `#${n.attrs.id}` : data ? `${n.tag}[${data[0]}="${data[1]}"]` : `${n.tag}:nth-of-type(${nth})`;
      ix.place.set(n, { nth, at: ix.place.size, seg });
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

/** work is spent on every element looked at, when given. */
export function findAll(body: PageNode, segs: Seg[], anchored: boolean, work?: Work): PageNode[] {
  const ix = indexOf(body);
  const last = segs[segs.length - 1];
  if (!last || (ix.bareRows && segs.some(s => s.tag === 'tbody'))) return [];
  const key = last.id !== null ? `#${last.id}` : last.nth !== null ? `${last.tag}:${last.nth}` : last.tag as string;
  const able = ix.by.get(key) ?? [];
  if (work) spend(work, able.length * segs.length);
  return able.filter(hit => {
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
    const seg = ix.place.get(e)?.seg ?? e.tag;
    out.unshift(seg);
    if (seg.startsWith('#')) break;
  }
  while (out.join(' > ').length > PATH_CHARS) out.shift();
  return out.join(' > ');
}
