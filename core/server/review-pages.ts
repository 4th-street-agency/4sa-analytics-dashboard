// Maps a PR's changed files to the pages a reviewer can open. Pure, no I/O.
import rulesJson from '../review-pages.json' with { type: 'json' };

export interface PageRule { files: string; path: string }
export type FileStatus = 'added' | 'modified' | 'removed' | 'renamed';
export interface PagesResult {
  pages: { path: string; kind: 'new' | 'changed' }[];
  siteWide: boolean;
  inSrc: boolean;
  workflows: boolean;
}

/** Rules a site adds in core/review-pages.json (ships empty). */
export const RULES: PageRule[] = rulesJson as PageRule[];

const PAGE_EXT = /\.(astro|md|mdx|html)$/;

function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*') {
      if (glob.charAt(i + 1) === '*') {
        out += '.*';
        i++;
      } else out += '[^/]*';
    } else out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

function routeOf(name: string): string | null {
  const rest = name.slice('src/pages/'.length);
  if (!PAGE_EXT.test(rest)) return null;
  const segs = rest.replace(PAGE_EXT, '').split('/');
  if (segs.some((s) => s.startsWith('_') || s.includes('['))) return null;
  if (segs[0] === 'api') return null;
  if (segs[segs.length - 1] === 'index') segs.pop();
  return '/' + segs.join('/');
}

function ruleRoute(name: string, rules: PageRule[]): string | null {
  for (const r of rules) {
    if (!globToRegExp(r.files).test(name)) continue;
    const base = (name.split('/').pop() ?? '').replace(/\.[^.]+$/, '');
    return r.path.replace(':name', base);
  }
  return null;
}

export function pagesOf(files: { name: string; status: FileStatus }[], rules: PageRule[]): PagesResult {
  const pages = new Map<string, 'new' | 'changed'>();
  let siteWide = false;
  let inSrc = false;
  let workflows = false;
  for (const f of files) {
    if (f.name.startsWith('.github/workflows/')) workflows = true;
    if (!f.name.startsWith('src/')) continue;
    inSrc = true;
    const path = f.name.startsWith('src/pages/') ? routeOf(f.name) : ruleRoute(f.name, rules);
    if (path === null || f.status === 'removed') {
      siteWide = true;
      continue;
    }
    const kind = f.status === 'added' || f.status === 'renamed' ? 'new' : 'changed';
    const prev = pages.get(path);
    pages.set(path, prev === undefined || prev === kind ? kind : 'changed');
  }
  return { pages: [...pages].map(([path, kind]) => ({ path, kind })), siteWide, inSrc, workflows };
}
