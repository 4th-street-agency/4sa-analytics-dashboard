// Screenshot elements: node tools/shot.mjs <route> <selector> <out.png> [width]
import { createRequire } from 'node:module'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const require = createRequire('/Users/isaacwinters/Projects/ovw-web-analytics/package.json'); const { chromium } = require('playwright');
const [route, sel, out, width = '1440'] = process.argv.slice(2);
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: +width, height: 1000 } });
await p.goto('file://' + path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html') + '#/' + route);
await p.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
await p.waitForTimeout(400); await p.locator(sel).first().screenshot({ path: out }); await b.close();
