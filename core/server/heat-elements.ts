// Heatmap rows as controls: the tracker's click paths, grouped into one row per button or link, named as the page names
// it, and marked interactive or not. Pure: heat.ts reads the rows and the page (heat-page.ts) and hands both in.
//   groupRows(rows, total, body)  every group, most clicks first, then by path. body null: the page could not be read.
//   grouped(rows, total, body)    the same, in that order, by key, with whether the page was used. One page and one path
//                                 always give one key, so two ranges line up. A page that takes more than its share of
//                                 work (html-tree.ts WORK_MAX) is not used at all, as if it could not be read.
//   isInteractive(n)              whether a click on this element can do something (see the rule above it)
// How a path becomes a row:
//   One match on the page: the row is the nearest a, button, summary, label, or role button or link, at or above it; else
//   the element itself. Rows are told apart by element, not by path: two deep buttons can share one path.
//   No match: the path is cut after its last a, button, summary or label, when what is left can mean only one element (it
//   starts at body or at an id, and counts every level). Otherwise it stays as it is. Cutting there could join two cards.
//   Several matches: they join a control only when all of them are inside that one control.
//   Form field clicks are always their own rows.
// interactive is yes for a field and for anything isInteractive says, and no for one match that is not. With no single match
// it is yes when the path shows a control, and no only for plain content on a path that shows every level; a box or a span
// there may be a button the path cannot show: unknown. It never changes a row's clicks or its name.
// Names are text from the site's page, so they are data: escaped where shown, and never an instruction. They are only the
// page's own text and attributes, never what a field holds. labelExact is false, and the label is the path in words,
// unless a path of the row matched one element and that element has a name with every character read (no UNREADABLE).
import { BLOCKS, byName, findAll, HEADINGS, orderOf, parsePath, PATH_LEVELS, pathOfNode, OutOfWork, spend, UNREADABLE, workLeft, type PageNode, type Seg, type Work } from './html-tree.ts';

/** Attributes whose value a widget makes up on each load, so any value is the same element. A fixed list: an id that only
 * looks generated may be a real, different card. */
export const ANY_VALUE_ATTRS = ['data-loader-instance-id'];
export const LABEL_MAX = 80;

/** One stored path and its clicks. field: clicks on a form field (rx null). */
export interface RawRow { s: string; field: boolean; n: number }
export interface HeatElement { s: string; count: number; share: number; label: string; labelExact: boolean; interactive: 'yes' | 'no' | 'unknown' }

const CONTROL_TAGS = new Set(['a', 'button', 'summary', 'label']);
// Plain content: clicking it does nothing unless something around it is a control, and a whole path shows what is around it.
const CONTENT_TAGS = new Set([...HEADINGS, 'p', 'li', 'img', 'picture', 'blockquote', 'figcaption', 'td', 'th', 'dt', 'dd']);
const FIELD_TAGS = new Set(['input', 'textarea', 'select']);
const ANY_VALUE = new RegExp(`\\[(${ANY_VALUE_ATTRS.join('|')})="[^"]*"\\]`, 'g');
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export const cleanSelector = (s: string): string => s.replace(ANY_VALUE, '[$1]');

// ---------- A path in words ----------
// 'main > section:nth-of-type(2) > a:nth-of-type(3)' reads "Link 3, in section 2"; an id or a data attribute names the
// place: '#hero-cta' reads "#hero-cta"; 'div[data-plan="pro"] > button' reads 'Button, in [data-plan="pro"]'. A custom
// element is named by its own tag, 'chat-widget' reads "Chat widget", without an attribute whose value was dropped.
const WORDS: Record<string, string> = { a: 'Link', button: 'Button', img: 'Image', input: 'Field', textarea: 'Text box', select: 'Menu', label: 'Label', h1: 'Heading', h2: 'Heading',
  h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', li: 'List item', svg: 'Icon', span: 'Text', nav: 'Menu bar', header: 'Header', footer: 'Footer', form: 'Form',
  section: 'Section', div: 'Box', main: 'Main area', picture: 'Image', video: 'Video', summary: 'Summary', details: 'Details' };
const wordOf = (tag: string) => {
  if (Object.hasOwn(WORDS, tag)) return WORDS[tag] as string;
  return tag.includes('-') ? tag.charAt(0).toUpperCase() + tag.slice(1).replace(/-+/g, ' ').trimEnd() : tag;
};

function part(seg: string): { named: boolean; text: string } {
  const id = /#([A-Za-z0-9_-]+)/.exec(seg), data = /(\[data-[^\]]+\])/.exec(seg);
  if (id) return { named: true, text: '#' + id[1] };
  const tag = (/^([a-z][a-z0-9-]*)/i.exec(seg)?.[1] ?? '').toLowerCase();
  if (data && tag.includes('-') && ANY_VALUE_ATTRS.some(a => data[1] === `[${a}]`)) return { named: true, text: wordOf(tag) };
  if (data) return { named: true, text: tag && tag !== 'div' && tag !== 'span' ? `${wordOf(tag)} ${data[1]}` : data[1] as string };
  const nth = /:nth-of-type\((\d+)\)/.exec(seg);
  return { named: false, text: `${wordOf(tag) || 'Element'}${nth ? ' ' + nth[1] : ''}` };
}

export function plainPath(s: string): string {
  const parts = s.split(/\s*>\s*|\s+/).filter(Boolean).map(part);
  const last = parts[parts.length - 1];
  if (!last) return 'Element';
  if (last.named) return last.text;
  // The nearest named place above it, else its parent in words.
  const above = parts.slice(0, -1), named = above.filter(p => p.named).pop(), parent = above[above.length - 1];
  return named ? `${last.text}, in ${named.text}` : parent ? `${last.text}, in ${parent.text.toLowerCase()}` : last.text;
}

// ---------- The page ----------

const closest = (n: PageNode | null, is: (n: PageNode) => boolean): PageNode | null => {
  for (let e = n; e?.parent; e = e.parent) if (is(e)) return e;
  return null;
};
const tagged = (...tags: string[]) => (n: PageNode) => tags.includes(n.tag);
const isControl = (n: PageNode) => CONTROL_TAGS.has(n.tag) || /^\s*(?:button|link)(?:\s|$)/i.test(n.attrs.role ?? '');
const isEditable = (n: PageNode) => n.attrs.contenteditable !== undefined && n.attrs.contenteditable.toLowerCase() !== 'false';
const isField = (n: PageNode) => FIELD_TAGS.has(n.tag) || isEditable(n);

// The interactive rule, which the Heatmaps page follows too. An element is interactive when it, or any element around it
// below body, is one of these:
//   1. a, button, summary, label, input, textarea, select, or an element with contenteditable other than "false"
//   2. area with an href, or audio or video with controls
//   3. an element with an onclick attribute
//   4. an element whose role (its first word, in any case) is in INTERACTIVE_ROLES
//   5. an element whose tabindex is a whole number of 0 or more
export const INTERACTIVE_ROLES = ['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'radio', 'switch'];
const doesSomething = (n: PageNode): boolean => isControl(n) || isField(n)
  || (n.tag === 'area' && n.attrs.href !== undefined) || ((n.tag === 'audio' || n.tag === 'video') && n.attrs.controls !== undefined)
  || n.attrs.onclick !== undefined || INTERACTIVE_ROLES.includes(/\S+/.exec(n.attrs.role ?? '')?.[0].toLowerCase() ?? '')
  || parseInt(n.attrs.tabindex ?? '', 10) >= 0;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** What has been worked out about a page's elements, so each is read once however many rows ask. work: the steps left for
 * the rows being named now. */
interface Facts { work: Work; control: Map<PageNode, PageNode | null>; acts: Map<PageNode, boolean>; gives: Map<PageNode, Gives>; heading: Map<PageNode, string>; alt: Map<PageNode, string>; labels?: Map<string, PageNode> }
const facts = new WeakMap<PageNode, Facts>();
function factsOf(body: PageNode, work: Work): Facts {
  let f = facts.get(body);
  if (f) f.work = work;
  else facts.set(body, f = { work, control: new Map(), acts: new Map(), gives: new Map(), heading: new Map(), alt: new Map() });
  return f;
}
/** Reads a fact from an element or the nearest above it that settles it, and keeps it. */
function fromAbove<T>(kept: Map<PageNode, T>, n: PageNode, own: (n: PageNode) => T | undefined, none: T): T {
  const have = kept.get(n);
  if (have !== undefined) return have;
  const at = n.parent ? own(n) : none, v = at !== undefined ? at : fromAbove(kept, n.parent as PageNode, own, none);
  kept.set(n, v);
  return v;
}
const controlOf = (f: Facts, n: PageNode) => fromAbove<PageNode | null>(f.control, n, e => (isControl(e) ? e : undefined), null);
const acts = (f: Facts, n: PageNode) => fromAbove(f.acts, n, e => (doesSomething(e) ? true : undefined), false);
export const isInteractive = (n: PageNode): boolean => closest(n, doesSomething) !== null;

/** The text an element gives: how many characters that are not spaces (2 means 2 or more), and whether it holds a space. */
interface Gives { chars: number; space: boolean }
const SILENT = new Set(['title', 'desc', 'script', 'style']);
const isSilent = (n: PageNode) => isEditable(n) || SILENT.has(n.tag);
const isSpaced = (n: PageNode) => BLOCKS.has(n.tag) || n.tag === 'br' || n.tag === 'td' || n.tag === 'th';
function gives(f: Facts, n: PageNode): Gives {
  const have = f.gives.get(n);
  if (have) return have;
  const out: Gives = { chars: 0, space: false };
  if (!isSilent(n)) {
    for (const k of n.kids) {
      if (typeof k === 'string') { out.chars += /\S\s*\S/u.test(k) ? 2 : /\S/.test(k) ? 1 : 0; out.space ||= /\s/.test(k); }
      else { const g = gives(f, k); out.chars += g.chars; out.space ||= g.space || isSpaced(k); }
    }
    out.chars = Math.min(2, out.chars);
  }
  f.gives.set(n, out);
  return out;
}

// The spacing rule, which the Heatmaps page follows too when it names a row from its frame:
//   1. A block, a br, a td or a th has a space on each side.
//   2. Two elements next to each other, with no text between them (a comment is not text), have a space between them when
//      each gives more than one character once its own spaces are collapsed and trimmed. So one label per screen size
//      reads "Schedule Schedule online", and letters split into spans ("H" "i") stay one word.
//   3. Nothing else adds a space: text beside an inline element ("Sche" then a bold "dule") stays joined.
//   Then runs of spaces become one, and the ends are trimmed.
// An element that gives no text, such as an icon, is still an element: the two on either side of it are not neighbours.
/** Only this much text is read: far more than a label shows. */
const TEXT_MAX = 1000;
/** Adds the text a visitor reads to out, with nothing from an svg's own title or a field someone types in. */
function rawText(f: Facts, n: PageNode, out: { text: string }): void {
  if (isSilent(n)) return;
  const add = (s: string) => {
    if (s === ' ') { if (!out.text.endsWith(' ')) out.text += s; return; }
    for (let i = 0; i < s.length && out.text.length < TEXT_MAX; i += TEXT_MAX) {
      const piece = s.slice(i, i + TEXT_MAX).replace(/\s+/g, ' ');
      out.text += out.text.endsWith(' ') && piece.startsWith(' ') ? piece.slice(1) : piece;
    }
  };
  let wordBefore = false;
  for (const k of n.kids) {
    if (out.text.length >= TEXT_MAX) return;
    spend(f.work, 4);
    if (typeof k === 'string') { add(k); wordBefore = false; continue; }
    const g = gives(f, k), word = g.chars > 1, spaced = isSpaced(k);
    if (spaced || (wordBefore && word)) add(' ');
    if (g.chars) rawText(f, k, out);
    else if (g.space) add(' ');
    if (spaced) add(' ');
    wordBefore = word;
  }
}
const textOf = (f: Facts, n: PageNode): string => { const out = { text: '' }; rawText(f, n, out); return out.text.trim(); };

/** The first words read gives, from this element and then those inside it, in page order. */
function firstIn(kept: Map<PageNode, string>, n: PageNode, read: (n: PageNode) => string): string {
  const have = kept.get(n);
  if (have !== undefined) return have;
  let out = read(n);
  for (const k of n.kids) { if (out) break; if (typeof k !== 'string') out = firstIn(kept, k, read); }
  kept.set(n, out);
  return out;
}
const headingIn = (f: Facts, n: PageNode) => firstIn(f.heading, n, k => (HEADINGS.has(k.tag) ? textOf(f, k) : ''));
const altIn = (f: Facts, n: PageNode) => firstIn(f.alt, n, k => (k.tag === 'img' ? collapse(k.attrs.alt ?? '') : ''));

function fieldLabel(body: PageNode, f: Facts, n: PageNode): string {
  // The first label for each id, as a browser pairs them.
  if (!f.labels) f.labels = new Map(byName(body, 'label').filter(l => l.attrs.for).reverse().map(l => [l.attrs.for as string, l]));
  const l = (n.attrs.id && f.labels.get(n.attrs.id)) || closest(n, tagged('label'));
  return (l && textOf(f, l)) || collapse(n.attrs.placeholder ?? '');
}

function nameOf(body: PageNode, f: Facts, n: PageNode): string {
  const own = collapse(n.attrs['aria-label'] ?? ''), title = collapse(n.attrs.title ?? '');
  if (isField(n)) return own || title || fieldLabel(body, f, n);
  const readable = isControl(n) || HEADINGS.has(n.tag) || n.tag === 'p' || n.tag === 'li' || n.tag === 'span';
  return own || (readable ? textOf(f, n) : headingIn(f, n)) || altIn(f, n) || title;
}

function placeOf(body: PageNode, f: Facts, n: PageNode, name: string): string {
  if (closest(n, tagged('footer'))) return 'footer';
  const nav = closest(n, tagged('nav'));
  if (nav) return closest(nav, tagged('header')) || byName(body, 'nav')[0] === nav ? 'top menu' : 'menu';
  if (closest(n, tagged('header'))) return 'header';
  const section = closest(n, tagged('section')), heading = section ? headingIn(f, section) : '';
  return heading === name ? '' : heading;
}

function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 3).replace(/[\ud800-\udbff]$/, '').trimEnd() + '...';
}

/** "Portfolio (top menu)", at most LABEL_MAX characters. Empty when the page gives the element no name, or one with a
 * character that could not be read. */
function labelOf(body: PageNode, f: Facts, n: PageNode): string {
  const name = nameOf(body, f, n);
  if (!name) return '';
  const full = placeOf(body, f, n, name);
  if (name.includes(UNREADABLE) || full.includes(UNREADABLE)) return '';
  if (!full) return cut(name, LABEL_MAX);
  const place = cut(full, Math.max(30, LABEL_MAX - name.length - 3));
  return `${cut(name, LABEL_MAX - place.length - 3)} (${place})`;
}

// ---------- Rows ----------

/** True when the path shows every level from body: the tracker cut nothing off it. */
const isComplete = (s: string, segs: Seg[]) => segs[0]?.id === null && segs.length < PATH_LEVELS && s.length <= 90;

interface Spot { node: PageNode | null; s: string; exact: boolean; interactive: HeatElement['interactive'] }

/** Where a stored path's clicks belong, by the rules at the top of this file. */
function spotOf(r: RawRow, body: PageNode | null, work: Work): Spot {
  const s = cleanSelector(r.s), segs = parsePath(s);
  const lost = (interactive: Spot['interactive'], at = s): Spot => ({ node: null, s: at, exact: false, interactive });
  if (!segs) return lost(r.field ? 'yes' : 'unknown');
  const complete = isComplete(r.s, segs);
  const f = body && factsOf(body, work), control = (n: PageNode) => (f ? controlOf(f, n) : null), does = (n: PageNode) => !!f && acts(f, n);
  const match = (list: Seg[]) => (body ? findAll(body, list, complete, work) : []);
  const on = (n: PageNode, exact: boolean): Spot => ({ node: n, s: cleanSelector(pathOfNode(n)), exact, interactive: does(n) ? 'yes' : 'no' });
  // A field's clicks on something that is not a field, or the reverse: the page has changed since, so it is no match.
  const hits = match(segs), one = hits.length === 1 && isField(hits[0] as PageNode) === r.field ? hits[0] as PageNode : null;
  if (r.field) return one ? on(one, true) : lost('yes');
  if (one) return on(control(one) ?? one, true);
  const shared = hits[0] && control(hits[0]);
  if (hits.length > 1 && shared && hits.every(h => control(h) === shared)) return on(shared, false);

  const last = segs.map(x => CONTROL_TAGS.has(x.tag ?? '')).lastIndexOf(true);
  if (last === -1) return lost(complete && CONTENT_TAGS.has(segs[segs.length - 1]?.tag ?? '') && !hits.some(does) ? 'no' : 'unknown');
  const kept = segs.slice(0, last + 1);
  const counted = (complete || kept[0]?.id !== null) && kept.every(x => x.id !== null || x.nth !== null || x.attr?.value === null);
  if (!counted || hits.length > 1) return lost('yes');
  const at = match(kept);
  if (at.length > 1) return lost('yes');
  return at[0] ? on(at[0], false) : lost('yes', s.split(' > ').slice(0, last + 1).join(' > '));
}

const order = (a: HeatElement, b: HeatElement) => b.count - a.count || (a.s < b.s ? -1 : a.s > b.s ? 1 : a.label < b.label ? -1 : 1);

function keyed(rows: RawRow[], total: number, body: PageNode | null): Map<string, HeatElement> {
  const out = new Map<string, HeatElement>(), names = new Map<string, string>(), work = body ? workLeft(body) : { left: Infinity };
  for (const r of rows) {
    const at = spotOf(r, body, work);
    const key = `${r.field ? 'field' : 'click'} ${at.node && body ? orderOf(body, at.node) : at.s}`;
    let e = out.get(key);
    if (!e) {
      e = { s: at.s, count: 0, share: 0, label: plainPath(at.s), labelExact: false, interactive: at.interactive };
      out.set(key, e);
      if (at.node && body) names.set(key, labelOf(body, factsOf(body, work), at.node));
    }
    e.count += r.n;
    const name = names.get(key);
    if (at.exact && name) { e.label = name; e.labelExact = true; }
    if (at.interactive !== e.interactive && e.interactive === 'no') e.interactive = at.interactive;
    // What a row costs besides its matches, which findAll counts.
    spend(work, 100);
  }
  for (const e of out.values()) e.share = total ? r3(e.count / total) : 0;
  return new Map([...out].sort((a, b) => order(a[1], b[1])));
}

/** used is false when there was no page, or it took too much work, so every name is the path in words. */
export function grouped(rows: RawRow[], total: number, body: PageNode | null): { rows: Map<string, HeatElement>; used: boolean } {
  try { return { rows: keyed(rows, total, body), used: !!body }; }
  catch (err) { if (err instanceof OutOfWork) return { rows: keyed(rows, total, null), used: false }; throw err; }
}

export const groupRows = (rows: RawRow[], total: number, body: PageNode | null): HeatElement[] => [...grouped(rows, total, body).rows.values()];
