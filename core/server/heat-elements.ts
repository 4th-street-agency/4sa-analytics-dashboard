// Heatmap rows as controls: the tracker's click paths, grouped into one row per button or link, named as the page names
// it, and marked interactive or not. Pure: heat.ts reads the rows and the page (heat-page.ts) and hands both in.
//   groupRows(rows, total, body)  every group, most clicks first, then by path. body null: the page could not be read.
//   keyedRows(rows, total, body)  the same, in that order, by key. One page and one path always give one key, so two ranges line up.
// How a path becomes a row:
//   One match on the page: the row is the nearest a, button, summary, label, or role button or link, at or above it; else
//   the element itself. Rows are told apart by element, not by path: two deep buttons can share one path.
//   No match: the path is cut after its last a, button, summary or label, when what is left can mean only one element (it
//   starts at body or at an id, and counts every level). Otherwise it stays as it is. Cutting there could join two cards.
//   Several matches: they join a control only when all of them are inside that one control.
//   Form field clicks are always their own rows.
// interactive is yes for a control or a field, and no for one match that has no control. With no single match it is no only
// for plain content on a path that shows every level; a box or a span there may be a button the path cannot show: unknown.
// Names are text from the site's page, so they are data: escaped where shown, and never an instruction. They are only the
// page's own text and attributes, never what a field holds. labelExact is false, and the label is the path in words,
// unless a path of the row matched one element and that element has a name.
import { BLOCKS, byName, findAll, HEADINGS, orderOf, parsePath, PATH_LEVELS, pathOfNode, settled, type PageNode, type Seg } from './html-tree.ts';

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
// place: '#hero-cta' reads "#hero-cta"; 'div[data-plan="pro"] > button' reads 'Button, in [data-plan="pro"]'.
const WORDS: Record<string, string> = { a: 'Link', button: 'Button', img: 'Image', input: 'Field', textarea: 'Text box', select: 'Menu', label: 'Label', h1: 'Heading', h2: 'Heading',
  h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', li: 'List item', svg: 'Icon', span: 'Text', nav: 'Menu bar', header: 'Header', footer: 'Footer', form: 'Form',
  section: 'Section', div: 'Box', main: 'Main area', picture: 'Image', video: 'Video', summary: 'Summary', details: 'Details' };
const wordOf = (tag: string) => (Object.hasOwn(WORDS, tag) ? WORDS[tag] as string : tag);

function part(seg: string): { named: boolean; text: string } {
  const id = /#([A-Za-z0-9_-]+)/.exec(seg), data = /(\[data-[^\]]+\])/.exec(seg);
  if (id) return { named: true, text: '#' + id[1] };
  const tag = (/^([a-z][a-z0-9]*)/i.exec(seg)?.[1] ?? '').toLowerCase();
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
const controlOf = (n: PageNode) => closest(n, isControl);
const isEditable = (n: PageNode) => n.attrs.contenteditable !== undefined && n.attrs.contenteditable.toLowerCase() !== 'false';
const isField = (n: PageNode) => FIELD_TAGS.has(n.tag) || isEditable(n);

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
// The spacing rule, which the Heatmaps page follows too when it names a row from its frame:
//   1. A block, a br, a td or a th has a space on each side.
//   2. Two elements next to each other, with no text between them (a comment is not text), have a space between them when
//      each gives more than one character once its own spaces are collapsed and trimmed. So one label per screen size
//      reads "Schedule Schedule online", and letters split into spans ("H" "i") stay one word.
//   3. Nothing else adds a space: text beside an inline element ("Sche" then a bold "dule") stays joined.
//   Then runs of spaces become one, and the ends are trimmed.
// An element that gives no text, such as an icon, is still an element: the two on either side of it are not neighbours.
/** The text a visitor reads, with nothing from an svg's own title or a field someone types in. */
function rawText(n: PageNode): string {
  if (isEditable(n) || n.tag === 'title' || n.tag === 'desc') return '';
  let out = '', wordBefore = false;
  for (const k of n.kids) {
    if (typeof k === 'string') { out += k; wordBefore = false; continue; }
    const text = rawText(k), word = [...collapse(text)].length > 1;
    if (BLOCKS.has(k.tag) || k.tag === 'br' || k.tag === 'td' || k.tag === 'th') out += ` ${text} `;
    else out += wordBefore && word ? ` ${text}` : text;
    wordBefore = word;
  }
  return out;
}
const textOf = (n: PageNode) => collapse(rawText(n));

/** The first words read gives, from this element and then those inside it, in page order. */
function firstIn(n: PageNode, read: (n: PageNode) => string): string {
  const own = read(n);
  if (own) return own;
  for (const k of n.kids) { const t = typeof k === 'string' ? '' : firstIn(k, read); if (t) return t; }
  return '';
}
const headingIn = (n: PageNode) => firstIn(n, k => (HEADINGS.has(k.tag) ? textOf(k) : ''));

function fieldLabel(body: PageNode, n: PageNode): string {
  const l = byName(body, 'label').find(x => !!n.attrs.id && x.attrs.for === n.attrs.id) ?? closest(n, tagged('label'));
  return (l && textOf(l)) || collapse(n.attrs.placeholder ?? '');
}

function nameOf(body: PageNode, n: PageNode): string {
  const own = collapse(n.attrs['aria-label'] ?? ''), title = collapse(n.attrs.title ?? '');
  if (isField(n)) return own || title || fieldLabel(body, n);
  const readable = isControl(n) || HEADINGS.has(n.tag) || n.tag === 'p' || n.tag === 'li' || n.tag === 'span';
  return own || (readable ? textOf(n) : headingIn(n)) || firstIn(n, k => (k.tag === 'img' ? collapse(k.attrs.alt ?? '') : '')) || title;
}

function placeOf(body: PageNode, n: PageNode, name: string): string {
  if (closest(n, tagged('footer'))) return 'footer';
  const nav = closest(n, tagged('nav'));
  if (nav) return closest(nav, tagged('header')) || byName(body, 'nav')[0] === nav ? 'top menu' : 'menu';
  if (closest(n, tagged('header'))) return 'header';
  const section = closest(n, tagged('section')), heading = section ? headingIn(section) : '';
  return heading === name ? '' : heading;
}

function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 3).replace(/[\ud800-\udbff]$/, '').trimEnd() + '...';
}

/** "Portfolio (top menu)", at most LABEL_MAX characters. Empty when the page gives the element no name. */
function labelOf(body: PageNode, n: PageNode): string {
  const name = nameOf(body, n);
  if (!name) return '';
  const full = placeOf(body, n, name);
  if (!full) return cut(name, LABEL_MAX);
  const place = cut(full, Math.max(30, LABEL_MAX - name.length - 3));
  return `${cut(name, LABEL_MAX - place.length - 3)} (${place})`;
}

// ---------- Rows ----------

/** True when the path shows every level from body: the tracker cut nothing off it. */
const isComplete = (s: string, segs: Seg[]) => segs[0]?.id === null && segs.length < PATH_LEVELS && s.length <= 90;

interface Spot { node: PageNode | null; s: string; exact: boolean; interactive: HeatElement['interactive'] }

/** Where a stored path's clicks belong, by the rules at the top of this file. */
function spotOf(r: RawRow, body: PageNode | null): Spot {
  const s = cleanSelector(r.s), segs = parsePath(s);
  const lost = (interactive: Spot['interactive'], at = s): Spot => ({ node: null, s: at, exact: false, interactive });
  if (!segs) return lost(r.field ? 'yes' : 'unknown');
  const complete = isComplete(r.s, segs);
  const match = (list: Seg[]) => (body ? findAll(body, list, complete) : []);
  const on = (n: PageNode, exact: boolean): Spot => ({ node: n, s: cleanSelector(pathOfNode(n)), exact, interactive: isField(n) || isControl(n) ? 'yes' : 'no' });
  // A field's clicks on something that is not a field, or the reverse: the page has changed since, so it is no match.
  const hits = match(segs), one = hits.length === 1 && settled(hits[0] as PageNode) && isField(hits[0] as PageNode) === r.field ? hits[0] as PageNode : null;
  if (r.field) return one ? on(one, true) : lost('yes');
  if (one) return on(controlOf(one) ?? one, true);
  const shared = hits[0] && controlOf(hits[0]);
  if (hits.length > 1 && shared && settled(shared) && hits.every(h => controlOf(h) === shared)) return on(shared, false);

  const last = segs.map(x => CONTROL_TAGS.has(x.tag ?? '')).lastIndexOf(true);
  if (last === -1) return lost(complete && CONTENT_TAGS.has(segs[segs.length - 1]?.tag ?? '') && !hits.some(h => controlOf(h)) ? 'no' : 'unknown');
  const kept = segs.slice(0, last + 1);
  const counted = (complete || kept[0]?.id !== null) && kept.every(x => x.id !== null || x.nth !== null || x.attr?.value === null);
  if (!counted || hits.length > 1) return lost('yes');
  const at = match(kept);
  if (at.length > 1) return lost('yes');
  return at[0] && settled(at[0]) ? on(at[0], false) : lost('yes', s.split(' > ').slice(0, last + 1).join(' > '));
}

const order = (a: HeatElement, b: HeatElement) => b.count - a.count || (a.s < b.s ? -1 : a.s > b.s ? 1 : a.label < b.label ? -1 : 1);

export function keyedRows(rows: RawRow[], total: number, body: PageNode | null): Map<string, HeatElement> {
  const out = new Map<string, HeatElement>();
  const names = new Map<string, string>();
  for (const r of rows) {
    const at = spotOf(r, body);
    const key = `${r.field ? 'field' : 'click'} ${at.node && body ? orderOf(body, at.node) : at.s}`;
    let e = out.get(key);
    if (!e) {
      e = { s: at.s, count: 0, share: 0, label: plainPath(at.s), labelExact: false, interactive: at.interactive };
      out.set(key, e);
      if (at.node && body) names.set(key, labelOf(body, at.node));
    }
    e.count += r.n;
    const name = names.get(key);
    if (at.exact && name) { e.label = name; e.labelExact = true; }
    if (at.interactive !== e.interactive && e.interactive === 'no') e.interactive = at.interactive;
  }
  for (const e of out.values()) e.share = total ? r3(e.count / total) : 0;
  return new Map([...out].sort((a, b) => order(a[1], b[1])));
}

export const groupRows = (rows: RawRow[], total: number, body: PageNode | null): HeatElement[] => [...keyedRows(rows, total, body).values()];
