/* AI search: visits from AI answers (summary and AI referrals), and Target prompts: the questions the site wants AI
   answers to cite it for, checked through Monid on the site's own key. The MVP has no AI crawler or page read data,
   so those cards are not here. A card whose data field is missing is left out.
   Target prompts read ctx.prompts (Proto.prompts(), /admin/api/prompts), not the period data. The summary also reads
   content/summary as ctx.x, for the AI part of the visibility score and the newest AI audit.
   Suggest prompts (next to Add a prompt) says what it costs and what the Monid limit has left first, then reads the
   site's own pages and lists buyer questions to tick; only the ticked ones are added. What the checks look for shows
   Your site, the brand names and the country, which are set in one place, Settings, Connections (Edit your site goes
   there), and How often, which is changed here. On a Preview with no site domain set, it says the checks look for this
   address and links to Your site. The month's spend tile opens the Monid row there, where the spend, the cap and the
   wallet are. */
(function () {
  const SPOT = {
    ChatGPT: 'chatgpt.com, or a link ChatGPT tagged',
    Perplexity: 'perplexity.ai',
    Gemini: 'gemini.google.com',
    Claude: 'claude.ai',
    Copilot: 'copilot.microsoft.com'
  };

  // Local styles. Only proto.css tokens, scoped under .pg-ai-*.
  const STYLE = `<style>
    .pg-ai-cell b { display: block; font-weight: 600; color: var(--ink); }
    .pg-ai-cell .muted { display: block; font-size: 11.5px; margin-top: 1px; white-space: nowrap; }
    .pg-ai-defs { display: grid; gap: 0; }
    .pg-ai-def { display: grid; grid-template-columns: 28px 1fr; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-ai-def:first-child { border-top: 0; padding-top: 2px; }
    .pg-ai-def .ico { width: 28px; height: 28px; border-radius: 50%; background: var(--acc-soft); color: var(--acc-ink); display: grid; place-items: center; }
    .pg-ai-def .ico svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .pg-ai-def h2 { font-size: 13px; font-weight: 650; color: var(--ink); margin: 0 0 2px; }
    .pg-ai-def p { font-size: 12.5px; line-height: 1.45; color: var(--ink-2); margin: 0; }
    .pg-ai-foot { margin-top: 12px; }
    .pg-ai-p { font-size: 13.5px; line-height: 1.5; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .pg-ai-p code { font-size: 12px; }
    @container (max-width: 720px) { .pg-ai-cell .muted { white-space: normal; } }
    .pg-pr { display: flex; flex-direction: column; gap: 12px; }
    .pg-pr-open { all: unset; box-sizing: border-box; cursor: pointer; display: block; min-height: 24px; padding: 3px 0; font-weight: 600; color: var(--ink); line-height: 1.35; overflow-wrap: anywhere; border-radius: 4px; }
    .pg-pr-open:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-pr-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pg-pr-sub { display: block; font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }
    .pg-pr-trend { display: inline-flex; align-items: flex-end; gap: 2px; height: 18px; vertical-align: middle; }
    .pg-pr-trend i { width: 5px; border-radius: 2px; background: var(--accent); min-height: 2px; }
    .pg-pr-trend i.z { background: var(--line-2); }
    .pg-pr-kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 8px 16px; font-size: 13px; margin: 0; }
    .pg-pr-kv dt { color: var(--ink-3); } .pg-pr-kv dd { margin: 0; overflow-wrap: anywhere; }
    .pg-pr-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .pg-pr-top { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .pg-pr-q { font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
    .pg-pr-eng { border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 8px; }
    .pg-pr-eng h3 { font-size: 14px; font-weight: 650; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0; }
    .pg-pr-eng h3 .muted { font-weight: 500; }
    .pg-pr-eng blockquote { margin: 0; padding: 10px 12px; background: var(--raised); border-radius: 10px; font-size: 13px; line-height: 1.5; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-pr-eng blockquote[data-pr-short].can-open { cursor: pointer; }
    .pg-pr-eng blockquote.pg-pr-full { white-space: pre-line; }
    /* An answer with its formatting (Proto.answerMd). data-cut holds it at a fixed height until it is opened. */
    .pg-pr-eng blockquote.pg-pr-md { position: relative; }
    .pg-pr-md[data-cut] { max-height: 240px; overflow: hidden; cursor: pointer; -webkit-mask-image: linear-gradient(#000 calc(100% - 48px), transparent); mask-image: linear-gradient(#000 calc(100% - 48px), transparent); }
    .pg-pr-md > * + * { margin-top: 10px; }
    .pg-pr-md :is(h4, h5, h6) { color: var(--ink); font-size: 13px; font-weight: 650; line-height: 1.35; }
    .pg-pr-md h4 { font-size: 14.5px; } .pg-pr-md > * + h4 { margin-top: 18px; } .pg-pr-md > * + :is(h5, h6) { margin-top: 14px; } .pg-pr-md > :is(h4, h5, h6) + * { margin-top: 6px; }
    .pg-pr-md strong { color: var(--ink); font-weight: 650; }
    .pg-pr-md :is(ul, ol) { padding-left: 22px; } .pg-pr-md :is(li + li, li > *) { margin-top: 4px; } .pg-pr-md li::marker { color: var(--ink-3); font-variant-numeric: tabular-nums; }
    .pg-pr-md li > :is(strong, em, code, a, br) { margin-top: 0; }
    .pg-pr-md a { color: var(--ink); text-decoration: underline; text-underline-offset: 2px; }
    .pg-pr-md a.amd-cite { position: relative; display: inline-block; margin: 1px 4px 1px 0; padding: 0 6px; border: 1px solid var(--line-2); border-radius: 6px; background: var(--card); color: var(--ink-2); font-size: 11.5px; font-weight: 600; line-height: 18px; text-decoration: none; }
    .pg-pr-md a.amd-cite::after { content: ''; position: absolute; inset: -3px 0; } .pg-pr-md a.amd-cite:hover { color: var(--ink); border-color: var(--ink-3); }
    .pg-pr-md code { font-size: 12px; background: color-mix(in oklch, var(--ink) 8%, transparent); padding: 1px 5px; border-radius: 5px; }
    .pg-pr-md pre { overflow-x: auto; padding: 10px 12px; border-radius: 8px; background: color-mix(in oklch, var(--ink) 6%, transparent); line-height: 1.5; } .pg-pr-md pre code { background: none; padding: 0; }
    .pg-pr-md blockquote { margin: 10px 0 0; padding: 0 0 0 12px; background: none; border-radius: 0; border-left: 1px solid var(--line-2); } .pg-pr-md blockquote > * + * { margin-top: 8px; }
    .pg-pr-md hr { border: 0; border-top: 1px solid var(--line-2); }
    .pg-pr-md .amd-t { width: max-content; min-width: 100%; border-collapse: collapse; font-size: 12.5px; line-height: 1.4; }
    .pg-pr-md .amd-t tr { border-bottom: 1px solid var(--line-2); } .pg-pr-md .amd-t tbody tr:last-child { border-bottom: 0; }
    .pg-pr-md .amd-t :is(th, td) { max-width: 260px; padding: 6px 16px 6px 0; text-align: left; vertical-align: top; overflow-wrap: break-word; } .pg-pr-md .amd-t th { color: var(--ink-3); font-size: 12px; font-weight: 600; }
    .pg-pr-more { align-self: flex-start; background: none; border: 0; padding: 2px 0; font: inherit; font-size: 13px; font-weight: 600; color: var(--ink); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
    .pg-pr-src { margin: 0; padding-left: 22px; font-size: 13px; line-height: 1.45; display: flex; flex-direction: column; gap: 4px; }
    .pg-pr-src li { overflow-wrap: anywhere; }
    .pg-pr-src a { color: var(--ink); font-weight: 600; }
    .pg-pr-src .t { color: var(--ink-3); }
    .pg-pr-status { flex: 1 0 100%; font-size: 13px; color: var(--ink-2); margin: 0; }
    .pg-pr-rv { display: block; line-height: 1.35; overflow-wrap: anywhere; }
    .pg-pr-rv small { color: var(--ink-3); font-size: 11.5px; margin-left: 4px; }
    .pg-pr-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .pg-pr-rows li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; padding: 10px 0; border-top: 1px solid var(--line); }
    .pg-pr-rows li:first-child { border-top: 0; padding-top: 2px; }
    .pg-pr-rows .pg-pr-main { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; font-size: 13.5px; line-height: 1.4; color: var(--ink); }
    .pg-pr-rows .pg-pr-main .pg-pr-open { font-weight: 600; }
    .pg-pr-msg { font-size: 13px; color: var(--ink-2); margin: 10px 0 0; min-height: 0; }
    .pg-pr-msg:empty { display: none; }
    .pg-pr-tone { font-size: 13px; margin: 0; color: var(--ink-2); overflow-wrap: anywhere; }
    .fx .pg-pr-help { font-size: 12.5px; color: var(--ink-3); margin-top: 6px; line-height: 1.4; }
    .fx .pg-pr-chip small { color: inherit; opacity: .75; margin-left: 4px; }
    .pg-pr-hint { margin: 12px 0 0; padding: 10px 12px; border-radius: 10px; background: var(--raised); font-size: 13px; line-height: 1.45; color: var(--ink-2); overflow-wrap: anywhere; }
    .pg-pr-hint .btn { margin-top: 8px; }
    .fx .pg-pr-p { font-size: 14px; line-height: 1.5; color: var(--ink-2); margin: 0; overflow-wrap: anywhere; }
    .fx .pg-pr-p strong { color: var(--ink); }
    .fx .pg-pr-alert { font-size: 14px; line-height: 1.5; color: var(--ink); margin: 0; padding: 10px 12px; border-radius: 10px; background: var(--raised); overflow-wrap: anywhere; }
    .fx .pg-pr-pick { border: 0; margin: 0; padding: 0; min-width: 0; }
    .fx .pg-pr-pick legend { font-size: 13px; font-weight: 500; margin-bottom: 6px; padding: 0; }
    .fx .pg-pr-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .fx .pg-pr-checks li { border-top: 1px solid var(--line); }
    .fx .pg-pr-checks li:first-child { border-top: 0; }
    .fx .pg-pr-checks label { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; min-height: 24px; padding: 9px 2px; font-size: 14px; line-height: 1.4; color: var(--ink); cursor: pointer; overflow-wrap: anywhere; }
    .fx .pg-pr-checks input { width: 18px; height: 18px; margin: 1px 0 0; accent-color: var(--accent); }
    .pg-pr .pz-q { display: grid; grid-template-columns: 10px 1fr; gap: 8px; align-items: baseline; line-height: 1.35; }
    .pg-pr .pz-q small { display: block; font-weight: 500; font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }
    .pg-pr .pz-path { display: block; width: max-content; max-width: 100%; margin-top: 3px; font-size: 12px; color: var(--ink-3); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pg-pr .pz-path:hover { color: var(--acc-ink); text-decoration: underline; }
    .pg-pr .pz-winlink { display: inline-flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 11.5px; font-weight: 650; color: var(--warn-ink); text-decoration: none; }
    .pg-pr .pz-winlink svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 2; }
    .pg-pr .pz-winlink:hover { text-decoration: underline; }
    .pg-pr .ci { color: var(--ink-2); font-size: 12.5px; overflow-wrap: anywhere; } .pg-pr .ci.none { color: var(--ink-3); }
    .pg-pr th.eng a.hn { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); text-decoration: none; } .pg-pr th.eng a.hn:hover { text-decoration: underline; text-underline-offset: 2px; }
    .pg-pr .pz-run { all: unset; box-sizing: border-box; cursor: pointer; width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; color: var(--ink-2); }
    .pg-pr .pz-run:hover { background: var(--raised); color: var(--ink); } .pg-pr .pz-run:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pg-pr .pz-run svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .pg-pr .pz-run[aria-disabled="true"] { opacity: .5; cursor: default; }
    .pg-pr tr[aria-busy="true"] .pz-q > span { opacity: .6; }
    .pg-pr tr[aria-busy="true"] .pz-run svg { animation: pzspin 1s linear infinite; }
    @keyframes pzspin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .pg-pr tr[aria-busy="true"] .pz-run svg { animation: none; } }
    .pg-pr tr.flash td, .pg-pr .pz-win.flash { animation: pzflash 1.4s var(--ease); }
    @keyframes pzflash { 0%, 30% { background: var(--acc-soft); } 100% { background: transparent; } }
    @container (max-width: 720px) { .pg-pr td:has(.ci.none) { display: none; } .pg-pr td:has(.ci:not(.none))::before { content: "Cited instead "; } }
    @container (max-width: 720px) { .pg-pr tr.grp td.gcc { white-space: normal; min-width: 0; overflow-wrap: anywhere; font-size: 12px; } .pg-pr tr.grp .gh { white-space: normal; } }
    .pg-pr .pz-perf { display: flex; flex-direction: column; gap: 10px; }
    .pg-pr .pz-ph2 { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
    .pg-pr .pz-ph2 .big2 { font-size: 30px; font-weight: 700; letter-spacing: -0.03em; line-height: 1; font-variant-numeric: tabular-nums; }
    .pg-pr .pz-ph2 .big2 small { font-size: 15px; color: var(--ink-3); margin-left: 2px; }
    .pg-pr .pchips { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
    .pg-pr .pchip { display: inline-flex; align-items: center; gap: 6px; min-height: 24px; border: 1px solid var(--line); background: var(--card); color: var(--ink); font: inherit; font-size: 12px; font-weight: 600; padding: 4px 9px; border-radius: 8px; cursor: pointer; }
    .pg-pr .pchip.off { color: var(--ink-2); background: var(--raised); } .pg-pr .pchip.off .sw { opacity: .35; }
    .pg-pr .sw { display: inline-block; width: 16px; height: 0; border-top: 2.5px solid var(--ink-2); flex: none; }
    .pg-pr .sw.s-all { border-top: 3px solid var(--accent); } .pg-pr .sw.s-0 { border-top-color: var(--t8); } .pg-pr .sw.s-1 { border-top: 2.5px dashed var(--t7); } .pg-pr .sw.s-2 { border-top: 2.5px dotted var(--t6); }
    .pg-pr .pz-plot { display: grid; grid-template-columns: minmax(0, 1fr) 118px; gap: 10px; }
    .pg-pr .pz-pa { position: relative; height: 200px; margin-left: 34px; }
    .pg-pr .pz-pa svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .pg-pr .pz-pa .pg { position: absolute; left: 0; right: 0; height: 1px; background: var(--line); }
    .pg-pr .pz-pa .py { position: absolute; left: -34px; width: 28px; text-align: right; transform: translateY(-50%); font-size: 11px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
    .pg-pr .pl { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
    .pg-pr .pl.s-all { stroke: var(--accent); stroke-width: 3; } .pg-pr .pl.s-0 { stroke: var(--t8); } .pg-pr .pl.s-1 { stroke: var(--t7); stroke-dasharray: 5 4; } .pg-pr .pl.s-2 { stroke: var(--t6); stroke-dasharray: 1.5 4; }
    .pg-pr .pdot { position: absolute; width: 9px; height: 9px; border-radius: 50%; transform: translate(-50%, -50%); box-shadow: 0 0 0 2px var(--card); pointer-events: none; background: var(--t8); }
    .pg-pr .pdot.s-all { background: var(--accent); width: 10px; height: 10px; } .pg-pr .pdot.s-1 { background: var(--t7); } .pg-pr .pdot.s-2 { background: var(--t6); }
    .pg-pr .pz-pa .pz { position: absolute; top: 0; bottom: 0; cursor: crosshair; }
    .pg-pr .pz-pa .pz em { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--line-2); opacity: 0; }
    .pg-pr .pz-pa .pz:hover em { opacity: 1; }
    .pg-pr .pz-gut { position: relative; height: 200px; }
    .pg-pr .pend { position: absolute; left: 0; transform: translateY(-50%); display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); white-space: nowrap; }
    .pg-pr .pend b { color: var(--ink); font-variant-numeric: tabular-nums; }
    .pg-pr .pend-n { position: absolute; left: 0; top: 100%; color: var(--ink-3); font-weight: 500; font-size: 10.5px; padding-left: 22px; line-height: 1.2; }
    .pg-pr .pz-px { position: relative; height: 16px; margin: 0 128px 0 34px; font-size: 11px; color: var(--ink-3); }
    .pg-pr .pz-px span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
    .pg-pr .pz-px span:first-child { transform: none; } .pg-pr .pz-px span:last-child { transform: translateX(-100%); }
    @container (max-width: 720px) {
      .pg-pr .pchips { margin-left: 0; width: 100%; }
      .pg-pr .pz-plot { grid-template-columns: minmax(0, 1fr) 100px; gap: 6px; }
      .pg-pr .pz-px { margin-right: 106px; } .pg-pr .pz-px span.odd { display: none; }
      .pg-pr .pend { font-size: 11px; gap: 3px; max-width: 100px; } .pg-pr .pend .sw { width: 8px; }
      .pg-pr .pend-n { padding-left: 14px; }
    }
    .pg-pr .pz-wins { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4, 14px); }
    .pg-pr .pz-wins:has(> .pz-win:only-child) { grid-template-columns: minmax(0, 1fr); }
    .pg-pr .pz-win { border: 1px solid var(--line); border-radius: 16px; padding: var(--sp-5, 18px); display: flex; flex-direction: column; gap: 0; scroll-margin: 90px; min-width: 0; cursor: pointer; }
    .pg-pr .pz-win-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
    .pg-pr .pz-win-n { width: 20px; height: 20px; border-radius: 6px; background: var(--ink); color: var(--card); font-size: 11.5px; font-weight: 700; display: inline-grid; place-items: center; flex: none; }
    .pg-pr .pz-win-v { font-size: 12px; color: var(--ink-3); font-weight: 500; }
    .pg-pr .pz-win-h { font-size: 15px; line-height: 1.35; overflow-wrap: anywhere; } .pg-pr .pz-win-h b { display: block; font-weight: 650; }
    .pg-pr .pz-win-who { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12.5px; color: var(--ink-3); margin-top: 4px; }
    .pg-pr .pz-win-who b { color: var(--ink); font-weight: 600; }
    .pg-pr .pz-win-chips, .fx .pz-win-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .pg-pr .pz-win-chips .chip, .fx .pz-win-chips .chip { font-size: 12px; padding: 3px 8px; border-radius: 7px; background: var(--raised); color: var(--ink-2); }
    .pg-pr .pz-win-do { display: flex; gap: 6px; align-items: flex-start; font-size: 13px; font-weight: 600; line-height: 1.4; margin-top: 14px; }
    .pg-pr .pz-win-do .ar { width: 14px; height: 14px; stroke: var(--acc-ink); fill: none; stroke-width: 2.4; flex: none; margin-top: 2px; }
    .pg-pr .pz-win-do code { font-family: inherit; font-weight: 500; color: var(--ink-3); font-size: 12px; overflow-wrap: anywhere; }
    .pg-pr .pz-win-msg { font-size: 12.5px; color: var(--ink-2); margin: 8px 0 0; } .pg-pr .pz-win-msg:empty { display: none; }
    .pg-pr .pz-win-act, .fx .pz-win-act { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
    .pg-pr .pz-win-act .btn { font-size: 12.5px; padding: 6px 10px; }
    .pg-pr .pz-win-cost { font-size: 12px; color: var(--ink-3); }
    .pg-pr .pz-win-row { margin-left: auto; color: var(--ink); font-weight: 600; text-decoration: none; }
    .pg-pr .pz-win-row svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    @container (max-width: 860px) { .pg-pr .pz-wins { grid-template-columns: 1fr; } }
    .pg-pr .pz-diss { display: flex; flex-direction: column; }
    .pg-pr .pz-dis { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: minmax(0, 1fr) 16px; gap: 8px 12px; padding: 12px 6px; margin: 0 -6px; border-top: 1px solid var(--line); border-radius: 10px; color: inherit; text-align: left; }
    .pg-pr .pz-dis:first-child { border-top: 0; } .pg-pr .pz-dis:hover { background: var(--raised); } .pg-pr .pz-dis:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pg-pr .pz-dis > b { grid-column: 1; font-size: 13.5px; font-weight: 650; line-height: 1.4; overflow-wrap: anywhere; }
    .pg-pr .pz-dis .chv { grid-column: 2; grid-row: 1 / span 3; align-self: center; width: 14px; height: 14px; stroke: var(--ink-3); fill: none; stroke-width: 2.2; }
    .pg-pr .pz-eps { display: flex; flex-wrap: wrap; gap: 6px 12px; } .pg-pr .pz-ep { display: inline-flex; align-items: center; gap: 6px; } .pg-pr .pz-ep small { color: var(--ink-3); font-size: 11.5px; }
    .pg-pr .pz-ins { font-size: 12.5px; color: var(--ink-2); line-height: 1.45; overflow-wrap: anywhere; }
    .pz-instead .pz-cis { display: flex; flex-direction: column; }
    .pz-instead .pz-ci { padding: 12px 0; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; } .pz-instead .pz-ci:first-child { border-top: 0; padding-top: 2px; }
    .pz-instead .pz-ci-h { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 13.5px; overflow-wrap: anywhere; }
    .pz-instead .pz-ci-h a { font-size: 12px; font-weight: 600; color: var(--acc-ink); text-decoration: none; white-space: nowrap; } .pz-instead .pz-ci-h a:hover { text-decoration: underline; }
    .pz-instead .pz-ci-h b small { font-weight: 500; color: var(--ink-3); font-size: 12px; margin-left: 8px; white-space: nowrap; }
    .pz-instead .pz-ci-p { all: unset; box-sizing: border-box; cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 12px; width: 100%; min-height: 24px; border-radius: 4px; font-size: 12.5px; line-height: 1.4; color: var(--ink-2); } .pz-instead .pz-ci-p small { color: var(--ink-3); font-size: 12px; text-align: right; flex: none; }
    .pz-instead .pz-ci-p:hover span { color: var(--ink); text-decoration: underline; text-underline-offset: 2px; } .pz-instead .pz-ci-p:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .pz-instead .pz-ci-all { margin-top: 12px; }
    .pg-ai-mini tbody tr { cursor: pointer; } .pg-ai-mini tbody tr:hover .pg-pr-open { text-decoration: underline; text-underline-offset: 2px; }
    .pg-pr .pg-pr-extras { display: flex; flex-direction: column; gap: 12px; }
    .fx .pz-disd { display: flex; flex-direction: column; gap: 14px; }
    .fx .pz-disd-q { font-size: 15px; font-weight: 600; line-height: 1.4; margin: 0; overflow-wrap: anywhere; }
    .fx .pz-eng { border-top: 1px solid var(--line); padding-top: 12px; display: flex; flex-direction: column; gap: 6px; }
    .fx .pz-eng-h { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 14px; }
    .fx .pz-eng-url { font-size: 13px; color: var(--ink); overflow-wrap: anywhere; }
    .fx .pz-eng-above { margin: 0; font-size: 12.5px; color: var(--warn-ink); } .fx .pz-eng-above b { font-weight: 650; }
    .fx .pz-eng-src { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; color: var(--ink-2); }
    .fx .pz-eng-src li { overflow-wrap: anywhere; } .fx .pz-eng-src li span { color: var(--ink-3); margin-right: 6px; font-variant-numeric: tabular-nums; }
    .fx .pz-eng-src li.us { color: var(--ink); font-weight: 650; }
    .fx .pz-eng-h2 { font-size: 12px; font-weight: 600; color: var(--ink-3); margin: 0; }
    .fx .pz-disd-do { margin: 4px 0 0; font-size: 14px; line-height: 1.45; color: var(--ink); overflow-wrap: anywhere; }
    .pz-seg button.on { background: var(--card); box-shadow: var(--pill-shadow, 0 1px 2px rgba(0,0,0,.12)); }
    .pg-ai-sum { display: flex; flex-direction: column; gap: 12px; }
    .pg-ai-auh { display: flex; align-items: center; gap: 14px; margin-bottom: 8px; } .pg-ai-auh b { font-size: 15px; } .pg-ai-auh p { margin: 2px 0 0; font-size: 12.5px; color: var(--ink-3); }
    .pg-ai-hlink { all: unset; cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--ink); display: inline-flex; align-items: center; gap: 4px; padding: 3px 4px; border-radius: 6px; min-height: 24px; }
    .pg-ai-hlink.sec { color: var(--ink-3); } .pg-ai-hlink:hover { text-decoration: underline; } .pg-ai-hlink:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pg-ai-hlink svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; }
    .pg-ai-sum .pg-au-fr { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: 72px minmax(0, 1fr) 16px; gap: 10px; align-items: center; width: 100%; padding: 10px 6px; margin: 0 -6px; border-top: 1px solid var(--line); border-radius: 10px; font-size: 13px; line-height: 1.4; color: var(--ink); }
    .pg-ai-sum .pg-au-fr:first-child { border-top: 0; } .pg-ai-sum .pg-au-fr:hover { background: var(--raised); } .pg-ai-sum .pg-au-fr:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .pg-ai-sum .pg-au-fr small { display: block; color: var(--ink-3); font-size: 12px; margin-top: 2px; } .pg-ai-sum .pg-au-fr .chv { width: 14px; height: 14px; stroke: var(--ink-3); fill: none; stroke-width: 2.2; }
    .pg-ai-sum .pg-au-frs { display: flex; flex-direction: column; } .pg-ai-sum .pg-au-fr > .pill { justify-self: start; }
    .pz-acts { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pz-acts .btn small { opacity: .8; font-weight: 500; margin-left: 2px; }
    .pz-acts .caret { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; margin-left: 2px; }
    .pop .pop-btn { all: unset; box-sizing: border-box; cursor: pointer; display: grid; grid-template-columns: 0 1fr; gap: 0; padding: 9px 10px; border-radius: 10px; font-size: 13.5px; width: 100%; }
    .pop .pop-btn:hover { background: var(--raised); } .pop .pop-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .pop .pop-msg { font-size: 12.5px; color: var(--ink-2); margin: 6px 10px 2px; } .pop .pop-msg:empty { display: none; }
  </style>`;

  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const lc = s => s.charAt(0).toLowerCase() + s.slice(1);
  const cell = (c, main, sub, sort) => ({ html: `<span class="pg-ai-cell"><b>${c.esc(main)}</b>${sub ? `<span class="muted">${c.esc(sub)}</span>` : ''}</span>`, sort: sort == null ? main : sort });
  const vs = (pair, label) => !pair ? '' : pair[0] === 'flat' ? `, about the same as the ${label} before` : `, ${lc(pair[1])} from the ${label} before`;
  const platformsOf = A => (Array.isArray(A.platforms) ? A.platforms : []).slice().sort((a, b) => b[1] - a[1]);
  const engagedOf = d => { const ch = d.traffic && Array.isArray(d.traffic.channels) ? d.traffic.channels.find(x => x[0] === 'AI answers') : null; return ch ? ch[2] : null; };

  function empty(c) {
    return STYLE + c.card({ body: c.empty('No visits from AI answers yet. They show up here when someone clicks through from ChatGPT, Perplexity, Gemini, Claude or Copilot.') });
  }

  // ---------- Target prompts ----------
  const STATE = { cited: ['good', 'Cited'], named: ['acc', 'Named'], absent: ['neutral', 'Not found'], none: ['warn', 'No answer'] };
  const usd = n => '$' + (Number(n) || 0).toFixed(2);
  // One check costs a fraction of a cent, so a run's cost keeps four places.
  const runCost = n => !n ? '$0' : n < 0.01 ? '$' + n.toFixed(4) : usd(n);
  // A price of a few cents keeps four places, so an estimate and its most read alike ($0.0078, at most $0.0126).
  const cents = n => !n ? '$0' : n < 0.1 ? '$' + (Math.round(n * 1e4 + 1e-6) / 1e4).toFixed(4) : usd(n);
  const money = n => (Number(n) || 0) < 0.1 ? '$' + (Number(n) || 0).toFixed(5).replace(/0+$/, '').replace(/\.$/, '') : usd(n);
  const fmtDate = iso => { try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } };
  const engineList = P => (P && Array.isArray(P.engines) ? P.engines : []);
  const onEngs = P => engineList(P).filter(e => e.on !== false);
  const engineName = (P, id) => (engineList(P).find(e => e.id === id) || { label: String(id).charAt(0).toUpperCase() + String(id).slice(1) }).label;
  const shortName = (P, id) => String(engineName(P, id)).replace('Google ', '');
  // One tag for one answer: its place when it has one, else Cited, Named, Not found or No answer.
  const statePill = (c, l) => { const placed = l.state === 'none' ? '' : c.placePill(l); if (placed) return placed; const [kind, word] = STATE[l.state] || STATE.none; return c.pill(kind, l.state === 'cited' && l.position ? `${word}, #${l.position}` : word); };
  // The change in a share, in points. Gray (small) when there is no earlier check to compare with.
  const ptsDelta = (cur, prev) => {
    if (cur == null || prev == null) return null;
    const d = Math.round((cur - prev) * 10) / 10;
    return d > 0 ? ['up', `${d} pts`] : d < 0 ? ['down', `${-d} pts`] : ['flat', 'No change'];
  };
  const pathOf = u => { const p = String(u || '').replace(/^https?:\/\/[^/]+/i, ''); return p || '/'; };
  const midCut = (s, n = 26) => (s.length <= n ? s : s.slice(0, Math.ceil((n - 1) / 2)) + '…' + s.slice(s.length - Math.floor((n - 1) / 2)));
  const cutText = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const listOf = P => (P && Array.isArray(P.prompts) ? P.prompts : []);
  const siteOf = P => String(((P && P.settings) || {}).domain || (globalThis.AdminConfig || {}).domain || 'the site');
  const COPY_END = 'Make the change in the site code, then list the files you changed.';

  function promptsError(c) {
    if (Proto.promptsError && Proto.promptsError() === 503) return c.card({ body: c.locked({ title: 'Target prompts need a database update', body: 'Run the database migration (INSTALL.md step 3), then reload this page.', level: 2 }) });
    return `<div class="card err"><div class="errmsg"><span>Could not load target prompts.</span><button type="button" class="btn" data-retry>Retry</button></div></div>`;
  }

  // The competitors the team tracks (Content, Competitors) that the latest answers name or cite.
  const how = x => (x.named && x.cited ? 'named, cited' : x.named ? 'named' : 'cited');

  // The summary the server sent, or when it says there are no checks while the rows carry some (a list and its summary
  // that disagree), the shares worked out from the rows' own latest checks, so the page never contradicts itself.
  // Named cannot be told from a row's state, so that share stays as the server sent it.
  const lastOf = p => {
    if (p.lastCheckedAt) return p.lastCheckedAt;
    const at = Object.values(p.latest || {}).map(l => (l && l.checkedAt) || '').sort().pop();
    return at || null;
  };
  function summaryOf(P) {
    const S = P.summary || {};
    if (S.checks) return S;
    let checks = 0, cited = 0;
    listOf(P).forEach(p => {
      if (!p.active) return;
      (p.engines || []).forEach(id => { const l = p.latest && p.latest[id]; if (l && (l.state === 'cited' || l.state === 'named' || l.state === 'absent')) { checks++; if (l.state === 'cited') cited++; } });
    });
    return checks ? Object.assign({}, S, { checks, cited, citedShare: Math.round(cited / checks * 1000) / 10 }) : S;
  }

  // ---- The Cited or Named by week chart ----
  const perf = { metric: 'cited', off: new Set() };
  function perfCard(c, P) {
    const rows = Array.isArray(P.weeks) ? P.weeks : [];
    const weeks = [...new Set(rows.map(r => r.week))].sort().slice(-8);
    const title = perf.metric === 'cited' ? 'Cited by week' : 'Named by week';
    const seg = `<div class="pseg pz-seg" role="group" aria-label="Measure">${[['cited', 'Cited'], ['named', 'Named']].map(([v, l]) => `<button type="button" data-perf-metric="${v}" class="${perf.metric === v ? 'on' : ''}" aria-pressed="${perf.metric === v}">${l}</button>`).join('')}</div>`;
    if (!weeks.length) return c.card({ title, icon: 'traffic', right: seg, body: c.empty('No checks yet. The chart starts with the first week of answers.') });
    const n = weeks.length;
    const series = [{ id: 'all', label: 'All platforms', cls: 's-all' }];
    onEngs(P).forEach((e, i) => { if (rows.some(r => r.engine === e.id)) series.push({ id: e.id, label: shortName(P, e.id), cls: 's-' + (i % 3) }); });
    const rowOf = (id, w) => rows.find(x => x.engine === id && x.week === w);
    const val = (id, w) => { const r = rowOf(id, w); return !r || !r.of ? null : Math.round(r[perf.metric] / r.of * 100); };
    const data = id => weeks.map(w => val(id, w));
    const vis = series.filter(s => !perf.off.has(s.id));
    const max = Math.max(20, ...vis.flatMap(s => data(s.id).filter(v => v != null)));
    const ymax = Math.ceil((max + 4) / 20) * 20;
    const X = i => (n === 1 ? 50 : i / (n - 1) * 100), Y = v => (1 - v / ymax) * 100;
    let lines = '', dots = '';
    vis.forEach(s => {
      const d = data(s.id); let seg2 = [];
      const flush = () => { if (seg2.length > 1) lines += `<polyline class="pl ${s.cls}" points="${seg2.join(' ')}" vector-effect="non-scaling-stroke"/>`; seg2 = []; };
      d.forEach((v, i) => {
        if (v == null) { flush(); return; }
        seg2.push(`${X(i).toFixed(2)},${Y(v).toFixed(2)}`);
        const alone = (i === 0 || d[i - 1] == null) && (i === n - 1 || d[i + 1] == null);
        if (i === n - 1 || alone) dots += `<i class="pdot ${s.cls}" style="left:${X(i).toFixed(2)}%;top:${Y(v).toFixed(2)}%"></i>`;
      });
      flush();
    });
    const H = 200, ends = vis.map(s => ({ s, v: data(s.id)[n - 1] })).filter(x => x.v != null).map(x => ({ ...x, y: Y(x.v) / 100 * H })).sort((a, b) => a.y - b.y);
    // An end label that carries an "N answers" note is taller (the note hangs under it), so it asks the next label for more room.
    ends.forEach(e => { const r = rowOf(e.s.id, weeks[n - 1]); e.note = r && r.of < 5 ? 13 : 0; });
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 18 + ends[i - 1].note);
    const over = ends.length ? ends[ends.length - 1].y + ends[ends.length - 1].note - (H - 4) : 0; if (over > 0) ends.forEach(e => { e.y -= over; });
    const endl = ends.map(e => { const r = rowOf(e.s.id, weeks[n - 1]), few = r && r.of < 5;
      return `<span class="pend" style="top:${e.y.toFixed(1)}px"><i class="sw ${e.s.cls}"></i>${c.esc(e.s.label.replace('All platforms', 'All'))} <b>${e.v}%</b>${few ? ` <small class="pend-n">${r.of} answers</small>` : ''}</span>`; }).join('');
    const grid = [0, ymax / 2, ymax].map(v => `<i class="pg" style="top:${Y(v)}%"></i><span class="py" style="top:${Y(v)}%">${v}%</span>`).join('');
    const label = w => (Proto.fmtDay ? Proto.fmtDay(w) : w);
    const zones = weeks.map((w, i) => { const tip = `<b>${c.esc(label(w))}</b>${vis.map(s => { const v = data(s.id)[i]; return `<br>${c.esc(s.label)}: ${v == null ? 'no answer' : v + '%'}`; }).join('')}`;
      return `<span class="pz" style="left:${(X(i) - 50 / Math.max(1, n - 1)).toFixed(2)}%;width:${(100 / Math.max(1, n - 1)).toFixed(2)}%" data-tip="${c.esc(tip)}"><em style="left:50%"></em></span>`; }).join('');
    const xl = weeks.map((w, i) => `<span style="left:${X(i).toFixed(2)}%"${[0, 3, n - 1].includes(i) ? '' : ' class="odd"'}>${c.esc(label(w))}</span>`).join('');
    const all = data('all'), cur = all[n - 1], prev = n > 1 ? all[n - 2] : null;
    const dd = cur != null && prev != null ? cur - prev : null;
    const dl = dd == null ? '' : c.delta(dd > 0 ? ['up', `Up ${dd} pts`] : dd < 0 ? ['down', `Down ${-dd} pts`] : ['flat', 'No change']);
    const chips = series.map(s => `<button type="button" class="pchip${perf.off.has(s.id) ? ' off' : ''}" data-perf-series="${c.esc(s.id)}" aria-pressed="${!perf.off.has(s.id)}"><i class="sw ${s.cls}"></i>${c.esc(s.label)}</button>`).join('');
    const sentence = vis.map(s => `${s.label}: ` + data(s.id).map((v, i) => `${label(weeks[i])} ${v == null ? 'no answer' : v + '%'}`).join(', ')).join('. ');
    return c.card({ title, icon: 'traffic', right: seg, cls: 'pz-perfc', body: `<div class="pz-perf">
      <div class="pz-ph2"><div class="big2">${cur == null ? 'None' : cur}${cur == null ? '' : '<small>%</small>'}</div>${dl}<div class="pchips">${chips}</div></div>
      <div class="pz-plot" role="img" aria-label="${c.esc(sentence)}"><div class="pz-pa">${grid}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>${dots}${zones}</div><div class="pz-gut" aria-hidden="true">${endl}</div></div>
      <div class="pz-px" aria-hidden="true">${xl}</div></div>` });
  }

  // ---- Results ----
  const winOpen = (P, id) => (Array.isArray(P.losing) ? P.losing : []).find(l => l.promptId === id && !l.dismissed);
  const bySortScore = (a, b) => (b.score == null ? -1 : b.score) - (a.score == null ? -1 : a.score) || (a.bestPosition == null ? 99 : a.bestPosition) - (b.bestPosition == null ? 99 : b.bestPosition) || a.text.localeCompare(b.text);
  function resultsCard(c, P) {
    const list = listOf(P);
    if (!list.length) return c.card({ title: 'Results', icon: 'ai', right: `0 of ${P.maxPrompts || 50}`, body: c.empty('No prompts yet. Add the questions a buyer would ask an AI assistant, such as "which company near me is best for this kind of work". Suggest from your site reads your own pages and proposes some to pick from.') });
    const engs = onEngs(P), per = (P.schedule && P.schedule.perPrompt) || engs.reduce((a, e) => a + (Number(e.price) || 0), 0);
    const cols = [{ key: 'q', label: 'Prompt' }].concat(engs.map(e => ({ key: e.id, label: e.label, cls: 'eng eng-' + e.id })), [{ key: 'ci', label: 'Cited instead' }, { key: 'run', label: 'Run now', srOnly: true }]);
    const topics = Array.isArray(P.topics) ? P.topics.slice() : [];
    list.forEach(p => { if (!topics.some(t => t.topic === (p.topic || ''))) topics.push({ topic: p.topic || '', score: null, prompts: 0, cited: 0 }); });
    const groups = topics.map(t => {
      const ps = list.filter(p => (p.topic || '') === t.topic).sort(bySortScore);
      if (!ps.length) return null;
      const cited = ps.filter(p => p.best === 'cited').length, cells = {};
      engs.forEach(e => { cells[e.id] = `${ps.filter(p => p.latest && p.latest[e.id] && p.latest[e.id].state === 'cited').length} cited`; });
      return { id: t.topic || 'none', ring: t.score == null ? null : t.score, title: t.topic || 'No topic', sub: `${cited} of ${ps.length} cited`, cells,
        rows: ps.map(p => {
          const cl = { q: `<span class="pz-q">${c.dot(p.best || 'unchecked')}<span><button type="button" class="pg-pr-open" data-pr-open="${c.esc(p.id)}">${c.esc(p.text)}</button><small>${c.esc([p.sub || 'Anywhere', p.active ? '' : 'Paused', lastOf(p) ? `checked ${fmtDate(lastOf(p))}` : 'not checked yet'].filter(Boolean).join(', '))}</small>${winOpen(P, p.id) ? `<a class="pz-winlink" href="#win-${c.esc(p.id)}" data-win-view="${c.esc(p.id)}" data-win-target="win">${c.icon('flame', '')}How to win</a>` : ''}</span></span>`,
            ci: p.instead && p.instead.length ? `<span class="ci">${c.esc(p.instead.join(', '))}</span>` : '<span class="ci none">None</span>',
            run: `<button type="button" class="pz-run" data-pr-row-run="${c.esc(p.id)}" data-tip="${c.esc(`Run now, about <b>${money(per)}</b>`)}" aria-label="${c.esc('Run now: ' + p.text)}">${c.icon('play', '')}</button>` };
          engs.forEach(e => {
            const l = p.latest && p.latest[e.id];
            cl[e.id] = !(p.engines || []).includes(e.id) ? '<span class="muted">Off</span>' : !l ? c.resultPill('unchecked') : `${c.resultPill(l.state, l.position, l)}${l.citedUrl ? `<a class="pz-path" href="https://${c.esc(siteOf(P))}${c.esc(l.citedUrl)}" target="_blank" rel="noopener noreferrer" title="${c.esc(l.citedUrl)}">${c.esc(midCut(l.citedUrl))}</a>` : ''}`;
          });
          return { id: p.id, attrs: `data-row="${c.esc(p.id)}" id="row-${c.esc(p.id)}"`, cells: cl };
        }) };
    }).filter(Boolean);
    let html = c.groupTable({ cls: 'pz-mx', cols, groups });
    // Engine headers link to AI platforms, with the platform's health dot.
    engs.forEach(e => {
      const h = e.health && e.health.state, dot = h === 'failing' ? 'none' : h === 'ok' ? 'cited' : 'unchecked';
      html = html.replace(`class="eng eng-${e.id}">${c.esc(e.label)}</th>`, `class="eng eng-${e.id}"><a class="hn" href="#/settings/platforms"><span class="sd ${dot}" aria-hidden="true"></span>${c.esc(e.label)}${h === 'failing' ? '<span class="sr-only"> (failing)</span>' : ''}</a></th>`);
    });
    return c.card({ title: 'Results', icon: 'ai', right: `${list.length} of ${P.maxPrompts || 50}`, body: html });
  }

  // ---- How to win ----
  const WIN_COST = 0.00215;
  const winBusy = new Set();
  function winBrief(P, id, l, w) {
    const p = listOf(P).find(x => x.id === id), site = siteOf(P);
    const who = l.winners.map(x => `${x.url || 'https://' + x.domain}${x.engines && x.engines.length ? ' (' + x.engines.map(e => engineName(P, e)).join(', ') + ')' : ''}`).join(', ');
    return w
      ? `Target prompt: "${p.text}"\nCited instead of ${site}: ${who}\nWhat the cited page has that ours lacks: ${w.gaps.join('; ')}\nChange: ${w.action}${w.target ? `, on https://${site}${w.target}` : ''}\n\nRead the cited page and ours. ${COPY_END}`
      : `Target prompt: "${p.text}"\nCited instead of ${site}: ${who}\n\nRead the cited page and the closest page on ${site}, work out what the cited page has that ours lacks, and change ours to match. ${COPY_END}`;
  }
  function winCard(c, P, l, i) {
    const p = listOf(P).find(x => x.id === l.promptId); if (!p) return '';
    const w = (P.wins || {})[l.promptId], busy = winBusy.has(l.promptId);
    const who = l.winners.map(x => `<span><b>${c.esc(x.domain)}</b> ${c.esc((x.engines || []).map(e => shortName(P, e)).join(', '))}</span>`).join('');
    const mid = w
      ? `<div class="pz-win-chips">${(w.gaps || []).map(g => `<span class="chip">${c.esc(g)}</span>`).join('')}</div><div class="pz-win-do">${c.icon('chevR', 'ar')}<span>${c.esc(w.action)}${w.target ? ` <code>${c.esc(w.target)}</code>` : ''}</span></div>`
      : `<div class="pz-win-do"><span class="muted">${c.esc(busy ? 'Comparing the two pages.' : 'Compare the cited page with yours to see the gap.')}</span></div>`;
    const act = `${w ? '' : c.btn(busy ? 'Comparing' : 'Find the gap', { attrs: `type="button" data-win-find="${c.esc(l.promptId)}"${busy ? ' aria-disabled="true"' : ''}` }) + `<span class="pz-win-cost">about ${c.esc(cents(WIN_COST))}</span>`}${c.copyBtn(winBrief(P, l.promptId, l, w))}${c.btn('Dismiss', { kind: 'quiet', attrs: `type="button" data-win-dismiss="${c.esc(l.promptId)}"` })}<a class="btn pz-win-row" href="#row-${c.esc(l.promptId)}" data-win-view="${c.esc(l.promptId)}" data-win-target="row"><span>View in results</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg></a>`;
    return `<div class="pz-win" id="win-${c.esc(l.promptId)}" data-win="${c.esc(l.promptId)}"><div class="pz-win-top"><span class="pz-win-n">${i + 1}</span>${l.volume ? `<span class="pz-win-v">${l.volume.toLocaleString('en-US')} searches a month</span>` : ''}</div>
      <div class="pz-win-h"><b>${c.esc(cutText(p.text, 80))}</b></div><div class="pz-win-who">${who}</div>${mid}<p class="pz-win-msg" role="status" aria-live="polite" data-win-msg="${c.esc(l.promptId)}"></p><div class="pz-win-act">${act}</div></div>`;
  }
  function winPanel(c, P) {
    const list = (Array.isArray(P.losing) ? P.losing : []).filter(l => !l.dismissed && listOf(P).some(p => p.id === l.promptId));
    if (!list.length) return '';
    return c.card({ title: 'How to win', icon: 'flame', right: `${list.length} ${list.length === 1 ? 'prompt' : 'prompts'}`, body: `<div class="pz-wins">${list.map((l, i) => winCard(c, P, l, i)).join('')}</div>` });
  }
  async function findGap(b, pg) {
    const id = b.dataset.winFind, P = Proto.promptsNow() || {}, l = (P.losing || []).find(x => x.promptId === id);
    if (!l || winBusy.has(id)) return;
    winBusy.add(id); redrawWins(pg);
    const r = await Proto.write('POST', `prompts?id=${encodeURIComponent(id)}&action=win`, { winnerUrl: l.winners[0].url });
    winBusy.delete(id);
    let msg = '';
    if (r.ok) { try { await Proto.prompts({ force: true }); } catch (err) { /* the old answer stays */ } }
    else msg = r.message || (r.body && r.body.message) || 'Could not compare the pages. Nothing was saved or charged.';
    redrawWins(pg);
    const m = pg.querySelector(`[data-win-msg="${CSS.escape(id)}"]`); if (m) m.textContent = msg;
    const again = pg.querySelector(`[data-win="${CSS.escape(id)}"] [data-win-dismiss]`); if (again && r.ok) again.focus();
  }
  function redrawWins(pg) { const slot = pg.querySelector('[data-pr-wins]'); const P = Proto.promptsNow(); if (slot && P) Proto.redraw(slot, winPanel(Proto.c, P)); }
  async function dismissWin(b, pg) {
    const id = b.dataset.winDismiss, P = Proto.promptsNow() || {}, l = (P.losing || []).find(x => x.promptId === id);
    if (!l || b.getAttribute('aria-disabled') === 'true') return;
    b.setAttribute('aria-disabled', 'true');
    const r = await Proto.write('POST', `prompts?id=${encodeURIComponent(id)}&action=dismiss`, { winnerUrl: l.winners[0].url });
    if (!r.ok) { b.removeAttribute('aria-disabled'); const m = pg.querySelector(`[data-win-msg="${CSS.escape(id)}"]`); if (m) m.textContent = r.message || 'Could not dismiss it. Try again.'; return; }
    await refreshPage();
  }
  function viewRow(b) {
    const id = b.dataset.winView, target = b.dataset.winTarget === 'win' ? document.getElementById('win-' + id) : document.getElementById('row-' + id);
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target.classList.remove('flash'); void target.offsetWidth; target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1500);
  }

  // ---- Engines disagree, Cited instead of you, Prompt ideas ----
  // Engines disagree and Prompt ideas come from /admin/api/ai/answers. They load after the page draws, so the table never
  // waits for them; a view that fails is left out. lastX keeps the last answer so a redraw does not flash.
  let lastX = null;
  const names = (P, ids) => ids.map(id => shortName(P, id));
  const joinNames = a => (a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
  function disSentence(P, d) {
    const w = (P.wins || {})[d.promptId];
    if (w && w.action) return w.action;
    const p = listOf(P).find(x => x.id === d.promptId), url = p && p.latest && d.cited[0] && p.latest[d.cited[0]] ? p.latest[d.cited[0]].citedUrl : null;
    const no = d.notCited || [];
    return `${joinNames(names(P, d.cited))} ${d.cited.length === 1 ? 'cites' : 'cite'} ${url || 'your site'}. ${no.length ? `${joinNames(names(P, no))} ${no.length === 1 ? 'does' : 'do'} not.` : ''}`.trim();
  }
  function disCard(c, P, X) {
    if (!X || !X.div || !summaryOf(P).checks) return '';
    const rows = X.div.map((d, i) => {
      const p = listOf(P).find(x => x.id === d.promptId);
      const pills = onEngs(P).map(e => { const l = p && p.latest && p.latest[e.id]; return `<span class="pz-ep"><small>${c.esc(shortName(P, e.id))}</small>${l ? c.resultPill(l.state, l.position, l) : c.resultPill('unchecked')}</span>`; }).join('');
      return `<button type="button" class="pz-dis" data-dis="${i}" aria-haspopup="dialog"><b>${c.esc(d.text)}</b><span class="pz-eps">${pills}</span><span class="pz-ins">${c.esc(disSentence(P, d))}</span><svg class="chv" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`;
    }).join('');
    return c.card({ title: 'Engines disagree', icon: 'ai', right: X.div.length ? `${X.div.length} ${X.div.length === 1 ? 'prompt' : 'prompts'}` : '',
      body: X.div.length ? `<div class="pz-diss">${rows}</div>` : c.muted('No prompt has engines that disagree in the latest answers.') });
  }
  // Each winning domain with the prompts and platforms that cite it.
  const INSTEAD_SITES = 3, INSTEAD_PROMPTS = 2;
  let insteadAll = false;
  function insteadCard(c, P) {
    const m = new Map();
    (Array.isArray(P.losing) ? P.losing : []).forEach(l => l.winners.forEach(w => { if (!m.has(w.domain)) m.set(w.domain, { url: w.url, items: [] }); m.get(w.domain).items.push({ id: l.promptId, on: (w.engines || []).map(e => shortName(P, e)).join(', ') }); }));
    listOf(P).forEach(p => (p.instead || []).forEach(dm => { if (!m.has(dm)) m.set(dm, { url: 'https://' + dm, items: [] }); const e = m.get(dm); if (!e.items.some(x => x.id === p.id)) e.items.push({ id: p.id, on: '' }); }));
    if (!m.size) return '';
    // The sites cited most often, with their first prompts. Show all opens every site and every prompt in place.
    const sites = [...m].map(([dm, e]) => [dm, { url: e.url, items: e.items.filter(i => listOf(P).some(q => q.id === i.id)) }]).sort((a, b) => b[1].items.length - a[1].items.length || a[0].localeCompare(b[0]));
    const shown = insteadAll ? sites : sites.slice(0, INSTEAD_SITES), cut = insteadAll ? Infinity : INSTEAD_PROMPTS;
    const hides = sites.length > INSTEAD_SITES || sites.slice(0, INSTEAD_SITES).some(([, e]) => e.items.length > INSTEAD_PROMPTS);
    const rows = shown.map(([dm, e]) => `<div class="pz-ci"><div class="pz-ci-h"><b>${c.esc(dm)}${e.items.length ? `<small>${e.items.length} ${e.items.length === 1 ? 'prompt' : 'prompts'}</small>` : ''}</b><a href="${c.esc(/^https?:\/\//.test(e.url) ? e.url : 'https://' + dm)}" target="_blank" rel="noopener noreferrer">See their page</a></div>${e.items.slice(0, cut).map(x => { const p = listOf(P).find(q => q.id === x.id); return p ? `<button type="button" class="pz-ci-p" data-pr-item="${c.esc(p.id)}" aria-haspopup="dialog" title="${c.esc(p.text)}"><span>${c.esc(cutText(p.text, 80))}</span>${x.on ? `<small>${c.esc(x.on)}</small>` : ''}</button>` : ''; }).join('')}</div>`).join('');
    const toggle = hides ? `<div class="pz-ci-all"><button type="button" class="btn" data-pr-instead aria-expanded="${insteadAll}">${insteadAll ? 'Show fewer' : sites.length > INSTEAD_SITES ? `Show all ${sites.length} sites` : 'Show all prompts'}</button></div>` : '';
    return c.card({ title: 'Cited instead of you', icon: 'rank', cls: 'pz-instead', right: `${sites.length} ${sites.length === 1 ? 'site' : 'sites'}`, body: `<div class="pz-cis">${rows}</div>${toggle}` });
  }
  function extrasHtml(c, P, X) {
    const list = listOf(P), room = list.length < (P.maxPrompts || 50);
    const cards = [disCard(c, P, X), insteadCard(c, P)].filter(Boolean);
    let html = cards.length === 2 ? c.row('11', ...cards) : cards.length ? c.row('1', cards[0]) : '';
    if (X && X.ideas && X.ideas.length) {
      html += c.card({ title: 'Prompt ideas', icon: 'idea', body:
        `<ul class="pg-pr-rows">${X.ideas.map((t, i) => `<li><span class="pg-pr-main">${c.esc(t)}</span>${room ? c.btn('Add', { attrs: `type="button" data-pr-idea="${i}" aria-label="Add the prompt ${c.esc(t)}"` }) : ''}</li>`).join('')}</ul>
         <p class="pg-pr-msg" data-pr-idea-msg role="status" aria-live="polite"></p>` });
    }
    return html;
  }
  function loadExtras(pg) {
    const slot = pg.querySelector('[data-pr-extras]');
    if (!slot || !Proto.get) return;
    const one = path => Proto.get(path).then(r => r, () => null);
    Promise.all([one('ai/answers?view=divergence'), one('ai/answers?view=ideas')]).then(([d, i]) => {
      if (!pg.isConnected) return;
      lastX = { div: d && d.ok && Array.isArray(d.divergence) ? d.divergence : null, ideas: i && i.ok && Array.isArray(i.ideas) ? i.ideas : null };
      const P = Proto.promptsNow(); if (!P) return;
      pg.__ideas = lastX.ideas || [];
      Proto.redraw(slot, extrasHtml(Proto.c, P, lastX));
    });
  }

  // The sheet over the disagreeing prompts: per platform its result, our URL, who is above us and its sources.
  const disRuns = new Map();
  function disSheet(opener, X, index) {
    const P = Proto.promptsNow() || {}, c = Proto.c, own = siteOf(P);
    const isOwn = d => !!own && (d === own || String(d).endsWith('.' + own));
    const draw = (d, D) => {
      const p = listOf(P).find(x => x.id === d.promptId), w = (P.wins || {})[d.promptId];
      const per = onEngs(P).map(e => {
        const l = p && p.latest && p.latest[e.id], run = D && (D.runs || []).find(r => r.engine === e.id && r.ok), src = run ? run.sources || [] : [];
        const pos = l && l.state === 'cited' ? l.position : null;
        const above = src.map((x, k) => ({ x, n: k + 1 })).filter(o => !isOwn(o.x.domain) && (!pos || o.n < pos));
        return `<section class="pz-eng"><div class="pz-eng-h"><b>${c.esc(engineName(P, e.id))}</b>${l ? c.resultPill(l.state, l.position, l) : c.resultPill('unchecked')}</div>
          ${l && l.citedUrl ? `<a class="pz-eng-url" href="https://${c.esc(own)}${c.esc(l.citedUrl)}" target="_blank" rel="noopener noreferrer">${c.esc(l.citedUrl)}</a>` : ''}
          ${above.length ? `<p class="pz-eng-above">Above us: ${above.slice(0, 5).map(o => `<b>${c.esc(o.x.domain)}</b> #${o.n}`).join(', ')}</p>` : ''}
          ${src.length ? `<ol class="pz-eng-src">${src.map((x, k) => `<li${isOwn(x.domain) ? ' class="us"' : ''}><span>#${k + 1}</span>${c.esc(x.domain)}</li>`).join('')}</ol>` : (D ? '<p class="muted">No sources in the latest answer.</p>' : '<p class="muted">Loading</p>')}</section>`;
      }).join('');
      const chips = w && (w.gaps || []).length ? `<div><p class="pz-eng-h2">Seems to weigh</p><div class="pz-win-chips">${w.gaps.map(g => `<span class="chip">${c.esc(g)}</span>`).join('')}</div></div>` : '';
      const brief = `Target prompt: "${p ? p.text : d.text}"\nThe AI platforms disagree:\n${onEngs(P).map(e => { const l = p && p.latest && p.latest[e.id]; return `- ${engineName(P, e.id)}: ${l ? (STATE[l.state] || STATE.none)[1] : 'Not checked'}${l && l.position ? ' #' + l.position : ''}${l && l.citedUrl ? ' (' + own + l.citedUrl + ')' : ''}`; }).join('\n')}\nChange: ${disSentence(P, d)}\n\n${COPY_END}`;
      return `<div class="pz-disd"><p class="pz-disd-q">${c.esc(d.text)}</p>${per}${chips}<div><p class="pz-eng-h2">Do this</p><p class="pz-disd-do">${c.esc(disSentence(P, d))}</p></div>
        <div class="pz-win-act">${c.copyBtn(brief)}${c.btn('Run now', { attrs: `type="button" data-dis-run="${c.esc(d.promptId)}"`, icon: 'play' })}<small class="muted">about ${c.esc(money((P.schedule && P.schedule.perPrompt) || 0))}</small></div><p class="pg-pr-status" role="status" aria-live="polite" data-dis-msg></p></div>`;
    };
    const sh = Proto.detailSheet({ opener, title: d => String((listOf(P).find(x => x.id === d.promptId) || {}).topic || 'Engines disagree') || 'Engines disagree', items: X, index,
      render: d => draw(d, disRuns.get(d.promptId) || null),
      onShow: (body, d) => {
        if (disRuns.has(d.promptId)) return;
        Proto.promptDetail(d.promptId).then(D => { disRuns.set(d.promptId, D); if (body.isConnected && body.querySelector('.pz-disd-q') && body.querySelector('.pz-disd-q').textContent === d.text) Proto.redraw(body, draw(d, D)); }, () => { /* the sheet keeps what it has */ });
      } });
    sh.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-dis-run]'); if (!b || b.getAttribute('aria-disabled') === 'true') return;
      b.setAttribute('aria-disabled', 'true');
      const msg = sh.body.querySelector('[data-dis-msg]'); if (msg) msg.textContent = 'Asking each platform. This can take a minute or two.';
      const r = await Proto.runPrompt(b.dataset.disRun);
      disRuns.delete(b.dataset.disRun);
      sh.close(); await refreshPage();
      if (!r.ok) notice = r.message || 'Could not run it. Try again.';
    });
    return sh;
  }
  async function addIdea(b, pg) {
    const P = Proto.promptsNow() || {}, text = (pg.__ideas || [])[Number(b.dataset.prIdea)];
    if (!text || b.getAttribute('aria-disabled') === 'true') return;
    const msg = pg.querySelector('[data-pr-idea-msg]');
    b.setAttribute('aria-disabled', 'true'); b.textContent = 'Adding';
    const r = await Proto.savePrompt({ text, topic: null, engines: engineList(P).filter(e => e.default).map(e => e.id) });
    if (!r.ok) {
      b.removeAttribute('aria-disabled'); b.textContent = 'Add';
      if (msg) msg.textContent = r.message || 'Could not add it. Try again.';
      return;
    }
    lastX = null;
    if (Proto.dropGets) Proto.dropGets('ai/answers');
    await refreshPage(`[data-pr-open="${CSS.escape(r.body.prompt.id)}"]`);
  }

  // ---- The page ----
  function promptsPage({ c, prompts: P }) {
    if (!P) return STYLE + `<div class="pg-pr">${promptsError(c)}</div>`;
    const S = summaryOf(P), spend = P.spend || { month: 0, cap: 5 };
    const said = takeNotice();
    const parts = [`<p class="pg-pr-msg" data-pr-msg role="status" aria-live="polite">${c.esc(said)}</p>`];
    if (!P.configured) {
      parts.push(c.card({ body: c.locked({ title: 'Turn on AI answer checks', level: 2, action: c.setup('monid', 'Set up Monid'), body:
        'Each prompt is put to ChatGPT, Gemini and Google AI Mode on a schedule, through your own Monid account, and this page shows whether the answers cite your site or name your brand. Twenty prompts checked weekly cost about $0.90 a month. Add <code>MONID_API_KEY</code> in your hosting settings, then redeploy.' }) }));
    } else {
      const capped = spend.capped ? `<p class="pg-pr-msg">Checks are paused for the rest of the month: this month's ${c.esc(usd(spend.cap))} cap is reached.</p>` : '';
      parts.push(capped + `<div data-pr-perf>${perfCard(c, P)}</div>`);
      parts.push(c.tiles([
        c.tile({ label: 'Cited in AI answers', icon: 'check', value: S.citedShare == null ? 'None yet' : S.citedShare, unit: S.citedShare == null ? '' : '%', delta: ptsDelta(S.citedShare, S.prevCitedShare) }),
        c.tile({ label: 'Named in AI answers', icon: 'ai', value: S.namedShare == null ? (((P.settings || {}).brands || []).length ? 'None yet' : 'Add names') : S.namedShare, unit: S.namedShare == null ? '' : '%' }),
        ...(S.recommended ? [c.tile({ label: 'Recommended first', icon: 'rank', value: S.recommended.firstShare == null ? 'None yet' : S.recommended.firstShare, unit: S.recommended.firstShare == null ? '' : '%' })] : []),
        c.tile({ label: 'Spent this month', icon: 'pulse', value: usd(spend.month), unit: `of ${usd(spend.cap)}`, go: 'settings/connections?setup=monid' })
      ]));
      parts.push(`<div data-pr-wins>${winPanel(c, P)}</div>`);
    }
    parts.push(resultsCard(c, P));
    parts.push(`<div class="pg-pr-extras" data-pr-extras>${extrasHtml(c, P, lastX)}</div>`);
    return STYLE + `<div class="pg-pr">${parts.join('')}</div>`;
  }

  // ---- Header actions: Schedule, Run all now, Add ----
  const CAD = { weekly: 'Weekly', daily: 'Daily', off: 'Off' };
  function actions(ctx) {
    const P = ctx && ctx.prompts, c = ctx && ctx.c;
    if (!P || !c || (ctx.page !== 'prompts' && ctx.page !== 'map')) return '';
    const sch = P.schedule || {}, cad = CAD[sch.cadence || (P.settings || {}).cadence] ? (sch.cadence || (P.settings || {}).cadence) : 'weekly', room = listOf(P).length < (P.maxPrompts || 50);
    const cost = sch.runAll ? sch.runAll.cost : 0;
    return `<div class="pz-acts">${P.configured ? `<button type="button" class="btn" data-pop="sched" aria-expanded="false" aria-haspopup="dialog">${c.icon('clock', '')}${CAD[cad]}<svg class="caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
      <button type="button" class="btn primary" data-pop="runall" aria-expanded="false" aria-haspopup="dialog">${c.icon('refresh', '')}Run all now <small>${c.esc(money(cost))}</small></button>` : ''}
      ${room ? `<button type="button" class="btn" data-pop="add" aria-expanded="false" aria-haspopup="dialog" aria-label="Add a prompt">${c.icon('plus', '')}Add</button>` : ''}</div>`;
  }
  function scheduleHtml(c, P) {
    const sch = P.schedule || {}, spend = P.spend || { month: 0, cap: 5 }, cur = sch.cadence || 'weekly';
    const opt = (v, l) => { const m = (sch.monthly || {})[v] || 0, over = v !== 'off' && m + spend.month > spend.cap; return `<label class="pop-opt"><input type="radio" name="pr-cad" value="${v}"${cur === v ? ' checked' : ''}><span>${l}</span><span class="c${over ? ' over' : ''}">${v === 'off' ? '' : `${c.esc(usd(m))} a month${over ? ', over cap' : ''}`}</span></label>`; };
    const next = sch.nextDue ? `Next check ${c.esc(Proto.fmtDay ? Proto.fmtDay(sch.nextDue) : sch.nextDue)}` : 'No scheduled checks';
    return `${opt('weekly', 'Weekly')}${opt('daily', 'Daily')}${opt('off', 'Off')}<div class="pop-foot"><span>${next}</span></div><p class="pop-msg" role="status" aria-live="polite" data-pop-msg></p>`;
  }
  function runAllHtml(c, P) {
    const sch = P.schedule || {}, ra = sch.runAll || { prompts: 0, engines: 0, cost: 0 }, spend = P.spend || { month: 0, cap: 5 };
    return `<dl class="pop-kv"><dt>Prompts</dt><dd>${ra.prompts}</dd><dt>Platforms</dt><dd>${ra.engines}</dd><dt>This month</dt><dd>${c.esc(usd(spend.month))} of ${c.esc(usd(spend.cap))}</dd><dt>Cost</dt><dd class="big">${c.esc(money(ra.cost))}</dd></dl>
      <button type="button" class="btn primary" data-runall${ra.prompts ? '' : ' aria-disabled="true"'}>Run ${ra.prompts} ${ra.prompts === 1 ? 'prompt' : 'prompts'} now</button><p class="pop-msg" role="status" aria-live="polite" data-pop-msg></p>`;
  }
  function addHtml() {
    return `<button type="button" class="pop-btn" data-pr-add><span></span><span>Write a prompt</span></button><button type="button" class="pop-btn" data-pr-suggest><span></span><span>Suggest from your site</span></button>`;
  }
  // Run all now: one batch at a time with the same since, until nothing is left or a batch runs nothing. A 409 (cap, no
  // key) or a 429 stops it with its words. The rows show busy until their prompt has been checked.
  let runAllBusy = false;
  async function runAll(btn, pop) {
    if (runAllBusy) return;
    const P = Proto.promptsNow() || {}, since = new Date().toISOString();
    const msg = pop.el.querySelector('[data-pop-msg]'), ids = new Set(listOf(P).filter(p => p.active).map(p => p.id));
    runAllBusy = true; btn.setAttribute('aria-disabled', 'true');
    const markBusy = () => document.querySelectorAll('tr[data-row]').forEach(tr => { if (ids.has(tr.dataset.row)) tr.setAttribute('aria-busy', 'true'); else tr.removeAttribute('aria-busy'); });
    markBusy();
    let done = 0, total = 0, stop = '';
    for (let round = 0; round < 40; round++) {
      const r = await Proto.write('POST', 'prompts?action=run-all', { since });
      if (!r.ok) { stop = r.message || (r.body && r.body.message) || 'Could not run them. Try again.'; break; }
      const b = r.body || {}, ran = Array.isArray(b.ran) ? b.ran : [];
      done += ran.length; total = done + (b.left || 0);
      ran.forEach(x => ids.delete(x.promptId));
      // A prompt with pairs still left stays busy; one with none left is done.
      markBusy();
      const st = document.querySelector('[data-pr-msg]'); if (st) st.textContent = `Checked ${done} of ${total}.`;
      if (msg) msg.textContent = `Checked ${done} of ${total}.`;
      if (!ran.length || !b.left) break;
    }
    runAllBusy = false;
    notice = stop ? `${done ? `Checked ${done} of ${total}. ` : ''}${stop}` : `Checked ${done} of ${total || done}.`;
    pop.close(false);
    try { await Proto.prompts({ force: true }); } catch (err) { /* the page shows its own error */ }
    if (Proto.dropGets) Proto.dropGets('ai/answers');
    lastX = null;
    Proto.rerender();
  }
  function hydrateActs(el, ctx) {
    const P = ctx && ctx.prompts, c = Proto.c; if (!P) return;
    const fresh = document.getElementById('fresh');
    if (fresh) {
      const sch = P.schedule || {}, last = (P.summary || {}).lastCheckedAt;
      fresh.textContent = P.configured === false ? '' : sch.cadence === 'off' ? 'Checks are off.' : `${last ? `Last checked ${fmtDate(last)}. ` : 'Not checked yet. '}${sch.nextDue ? `Next check ${Proto.fmtDay ? Proto.fmtDay(sch.nextDue) : sch.nextDue}.` : ''}`.trim();
      fresh.hidden = !fresh.textContent;
    }
    el.querySelectorAll('[data-pop]').forEach(b => b.addEventListener('click', () => {
      const kind = b.dataset.pop, Pn = Proto.promptsNow() || P;
      const pop = Proto.popover({ opener: b, label: { sched: 'Schedule', runall: 'Run all now', add: 'Add a prompt' }[kind], html: kind === 'sched' ? scheduleHtml(c, Pn) : kind === 'runall' ? runAllHtml(c, Pn) : addHtml(),
        onOpen: p => {
          if (kind === 'sched') p.addEventListener('change', async e => {
            const r = e.target.closest && e.target.closest('input[name="pr-cad"]'); if (!r) return;
            const out = await Proto.savePromptSettings({ cadence: r.value });
            if (!out.ok) { const m = p.querySelector('[data-pop-msg]'); if (m) m.textContent = out.message || 'Could not save. Try again.'; return; }
            Proto.closePopover();
            try { await Proto.prompts({ force: true }); } catch (err) { /* the page shows its own error */ }
            Proto.rerender();
          });
        } });
      if (!pop) return;
      if (kind === 'runall') pop.el.addEventListener('click', e => { const g = e.target.closest('[data-runall]'); if (g && g.getAttribute('aria-disabled') !== 'true') runAll(g, pop); });
      if (kind === 'add') pop.el.addEventListener('click', e => {
        const g = e.target.closest('[data-pr-add], [data-pr-suggest]'); if (!g) return;
        pop.close(false);
        if (g.matches('[data-pr-add]')) openEdit(b, null); else openSuggest(b);
      });
    }));
  }
  async function runRow(b) {
    if (b.getAttribute('aria-disabled') === 'true') return;
    const tr = b.closest('tr'); b.setAttribute('aria-disabled', 'true'); if (tr) tr.setAttribute('aria-busy', 'true');
    const r = await Proto.runPrompt(b.dataset.prRowRun);
    notice = r.ok ? '' : (r.message || 'Could not run it. Try again.');
    if (Proto.dropGets) Proto.dropGets('ai/answers');
    lastX = null;
    await refreshPage(`[data-pr-row-run="${CSS.escape(b.dataset.prRowRun)}"]`);
  }

  // ---- Sheets: a prompt's details, add or edit, what to look for ----
  const c0 = () => Proto.c;
  async function refreshPage(focusSel) {
    try { await Proto.prompts({ force: true }); } catch (err) { window.dispatchEvent(new HashChangeEvent('hashchange')); return; }
    Proto.rerender();
    if (focusSel) { const el = [...document.querySelectorAll(focusSel)].find(x => x.getClientRects().length); if (el) el.focus(); }
  }

  // The answer. When the server kept its formatting (answerMd), all of it as the engine laid it out, held at a fixed
  // height with a button that opens it; fitAnswers takes both away from an answer that is short. Otherwise its start, and
  // when the whole answer is kept, a button that shows all of it. Engine text is escaped first; only **bold**, # headings
  // and [text](link) (shown as its text) are read as formatting.
  function fmtAnswer(c, t) {
    return c.esc(t).replace(/\[([^\]\n]+)\]\((?:https?:)?[^)\s]*\)/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/^#{1,6}\s+(.+)$/gm, '<strong>$1</strong>');
  }
  function answerBlock(c, r) {
    const md = r.answerMd && Proto.answerMd ? Proto.answerMd(r.answerMd, { level: 4, sources: r.sources }) : '';
    if (md) {
      const id = 'pr-md-' + c.esc(r.id);
      return `<blockquote class="pg-pr-md" id="${id}" data-pr-md data-cut>${md}</blockquote>
        <button type="button" class="pg-pr-more" data-pr-ans aria-expanded="false" aria-controls="${id}">Show the full answer</button>`;
    }
    const cut = r.excerpt.length >= 600;
    const more = !!r.answer && r.answer.replace(/\s+/g, ' ').trim().length > r.excerpt.length;
    const short = `<blockquote data-pr-short${more ? ' class="can-open"' : ''}>${c.esc(r.excerpt)}${cut ? '...' : ''}</blockquote>`;
    if (!more) return short + (cut && !r.answer ? '<p class="pg-pr-tone muted">Only the start of this answer was kept. The next check keeps all of it.</p>' : '');
    const id = 'pr-ans-' + c.esc(r.id);
    return `${short}<blockquote class="pg-pr-full" id="${id}" data-pr-full hidden>${fmtAnswer(c, r.answer)}</blockquote>
      <button type="button" class="pg-pr-more" data-pr-ans aria-expanded="false" aria-controls="${id}">Show the full answer</button>`;
  }

  // An answer that is whole, or nearly, at the fixed height needs no button.
  const fitAnswers = root => root.querySelectorAll('[data-pr-md][data-cut]').forEach(b => {
    if (b.scrollHeight > b.clientHeight + 60) return;
    b.removeAttribute('data-cut');
    b.parentElement.querySelector('[data-pr-ans]').hidden = true;
  });
  function openAnswer(t, open) {
    const box = t.closest('.pg-pr-eng'), md = box.querySelector('[data-pr-md]');
    if (md) { md.toggleAttribute('data-cut', !open); md.scrollTop = 0; }
    else { box.querySelector('[data-pr-full]').hidden = !open; box.querySelector('[data-pr-short]').hidden = open; }
    t.setAttribute('aria-expanded', String(open));
    t.textContent = open ? 'Show less' : 'Show the full answer';
    if (md && !open) t.scrollIntoView({ block: 'nearest' });
  }

  // The two tags over an answer: the site's place among the businesses it recommends, and whether it cites the website.
  // picks is null until the answer is read, and the place is then not known: Named stays the word. null from a server
  // that does not read places, so the answer keeps its one tag.
  function answerTags(c, r) {
    if (r.place === undefined && r.picks === undefined) return null;
    const read = Array.isArray(r.picks), placed = Number.isInteger(r.place) && r.place > 0;
    const of = read && r.picks.length >= r.place ? ` of ${r.picks.length}` : '';
    const place = placed ? c.pill(r.place === 1 ? 'cited' : 'named', `Recommended ${c.ordinal(r.place)}${of}`)
      : r.named == null ? '' : r.named ? c.pill('acc', read ? 'Mentioned' : 'Named') : c.pill('neutral', 'Not mentioned');
    return [place, r.cited ? c.pill('good', 'Website cited') : c.pill('neutral', 'Website not cited')].filter(Boolean);
  }
  // Who the answer recommends, in its order, with the site's own name in bold. A null pick is a business with no name.
  function picksLine(c, r) {
    if (!Array.isArray(r.picks)) return '';
    const name = (x, i) => { const n = typeof x === 'string' ? x.trim() : ''; return !n ? 'a business the answer did not name' : i + 1 === r.place ? `<strong>${c.esc(n)}</strong>` : c.esc(n); };
    const all = r.picks.map(name);
    return `<p class="pg-pr-tone" data-pr-picks>${!all.length ? 'This answer recommends no business.' : all.length === 1 ? `Recommends ${all[0]}.` : `Recommends, in order: ${all.map((x, i) => `${i + 1}. ${x}`).join(', ')}.`}</p>`;
  }

  function detailBody(P, D, runMsg) {
    const c = c0(), p = D.prompt, own = ((P && P.settings) || {}).domain || '';
    const isOwn = d => !!own && (d === own || d.endsWith('.' + own));
    const latest = id => (D.runs || []).find(r => r.engine === id);
    const engines = p.engines.map(id => {
      const r = latest(id), name = engineName(P, id);
      if (!r) return `<section class="pg-pr-eng"><h3>${c.esc(name)} <span class="muted">Not checked yet</span></h3></section>`;
      const tags = r.ok ? answerTags(c, r) : null;
      const head = `<h3>${c.esc(name)} ${tags ? tags.join(' ') : statePill(c, r)} <span class="muted">${c.esc(fmtDate(r.checkedAt))}</span></h3>`;
      if (!r.ok) return `<section class="pg-pr-eng">${head}<p class="muted">${c.esc(r.error || 'No answer.')} This check is left out of both shares.</p></section>`;
      // The tags say whether the site is cited and named, so under them only the rest is said.
      const facts = [r.cited ? `Your site is source ${r.position} of ${r.sources.length}.` : tags ? '' : 'Your site is not among its sources.',
        r.named == null ? 'Brand names are not set, so mentions are not checked.' : tags ? '' : r.named ? 'The answer names your brand.' : 'The answer does not name your brand.',
        r.brands && r.brands.length ? `Brands it names: ${r.brands.join(', ')}.` : ''].filter(Boolean);
      const src = r.sources.length ? `<ol class="pg-pr-src">${r.sources.map(x => `<li><a href="${c.esc(x.url)}" target="_blank" rel="noopener noreferrer">${c.esc(x.domain)}</a>${isOwn(x.domain) ? ' ' + c.pill('good', 'You') : ''}${x.title ? ` <span class="t">${c.esc(x.title)}</span>` : ''}</li>`).join('')}</ol>` : '<p class="muted">No sources were cited.</p>';
      return `<section class="pg-pr-eng">${head}${facts.length ? `<p class="muted">${c.esc(facts.join(' '))}</p>` : ''}${picksLine(c, r)}
        ${r.excerpt || r.answerMd ? answerBlock(c, r) : ''}
        <p class="pg-pr-tone" data-pr-tone>Tone: <strong>${r.tone ? c.esc(r.tone.charAt(0).toUpperCase() + r.tone.slice(1)) : 'Not checked'}</strong></p>
        ${Array.isArray(r.competitors) && r.competitors.length ? `<p class="pg-pr-tone" data-pr-rivals>Competitors in this answer: ${r.competitors.map(x => `${c.esc(x.domain)} (${how(x)})`).join(', ')}.</p>` : ''}${src}</section>`;
    }).join('');
    const hist = (D.runs || []).slice(0, 30);
    const history = hist.length ? `<section class="pg-pr-eng"><h3>Every check</h3>${c.table({ cols: [{ label: 'Date' }, { label: 'Engine' }, { label: 'Result' }, { label: 'Cost', num: true }],
      rows: hist.map(r => [{ html: c.esc(fmtDate(r.checkedAt)), sort: r.checkedAt }, engineName(P, r.engine), { html: statePill(c, r), sort: c.resultRank(r) }, { html: c.esc(runCost(r.cost)), sort: r.cost }]) })}</section>` : '';
    const meta = [p.topic, p.active ? '' : 'Paused', `Added by ${p.createdBy}`].filter(Boolean).join('. ');
    return `<div><p class="pg-pr-q">${c.esc(p.text)}</p><p class="muted">${c.esc(meta)}</p></div>
      <div class="pg-pr-actions">
        ${c.btn('Run now', { kind: 'primary', attrs: `type="button" data-pr-run${P && P.configured ? '' : ' aria-disabled="true" title="Add MONID_API_KEY first"'}` })}
        ${c.btn('Edit', { attrs: 'type="button" data-pr-edit' })}
        ${c.btn(p.active ? 'Pause' : 'Resume', { attrs: 'type="button" data-pr-pause' })}
        ${c.btn('Delete', { kind: 'danger', attrs: 'type="button" data-pr-del' })}
        <p class="pg-pr-status" role="status" aria-live="polite">${c.esc(runMsg || '')}</p>
      </div>${engines}${history}`;
  }

  function openDetail(opener, id) {
    const c = c0();
    const s = Proto.sheet({ opener, title: 'Target prompt', saveLabel: 'Done', rerender: false, onSave: () => true });
    s.host.querySelector('.fx-foot .quiet').hidden = true;
    let D = null, busy = false;
    const draw = msg => { Proto.redraw(s.body, detailBody(Proto.promptsNow(), D, msg)); fitAnswers(s.body); };
    const load = async msg => {
      try { D = await Proto.promptDetail(id); draw(msg); }
      catch (err) { s.body.innerHTML = `<div class="card err"><div class="errmsg"><span>Could not load this prompt.</span></div></div>`; }
    };
    s.body.innerHTML = '<p class="muted" role="status">Loading</p>';
    load();
    s.body.addEventListener('click', async e => {
      // Show the full answer: the button, or a click (not a text selection) on the shortened answer.
      const q = e.target.closest('a') ? null : e.target.closest('blockquote[data-pr-short].can-open, blockquote[data-pr-md][data-cut]');
      const t = e.target.closest('[data-pr-ans]') || (q && (window.getSelection() || {}).isCollapsed !== false && q.parentElement.querySelector('[data-pr-ans]'));
      if (t) {
        openAnswer(t, t.getAttribute('aria-expanded') !== 'true');
        if (q) t.focus({ preventScroll: q.matches('[data-pr-md]') });
        return;
      }
      const b = e.target.closest('button'); if (!b || !D || busy) return;
      if (b.matches('[data-pr-run]')) {
        if (b.getAttribute('aria-disabled') === 'true') return;
        busy = true; b.setAttribute('aria-disabled', 'true'); b.textContent = 'Running';
        const names = D.prompt.engines.map(x => engineName(Proto.promptsNow(), x)).join(', ');
        s.body.querySelector('.pg-pr-status').textContent = `Asking ${names}. This can take a minute or two.`;
        const r = await Proto.runPrompt(id);
        busy = false;
        await load(r.ok ? `Checked.${r.body && r.body.capped ? ' Some engines were skipped: the monthly cap is reached.' : ''}` : (r.message || 'Could not run it. Try again.'));
        const again = s.body.querySelector('[data-pr-run]'); if (again) again.focus();
        refreshPage();
      } else if (b.matches('[data-pr-edit]')) openEdit(b, D.prompt);
      else if (b.matches('[data-pr-pause]')) {
        busy = true;
        const r = await Proto.savePrompt({ active: !D.prompt.active }, id);
        busy = false;
        await load(r.ok ? (r.body.prompt.active ? 'Resumed. It is checked on the next sweep.' : 'Paused. It is not checked until you resume it.') : r.message);
        const again = s.body.querySelector('[data-pr-pause]'); if (again) again.focus();
        refreshPage();
      } else if (b.matches('[data-pr-del]')) {
        Proto.confirm({ opener: b, title: 'Delete this prompt?', confirmLabel: 'Delete prompt',
          text: `"${c.esc(D.prompt.text)}" stops being checked and leaves this page. Its checks still count toward this month's spend.`,
          onConfirm: () => { Proto.deletePrompt(id).then(r => { if (r.ok) { s.close(); refreshPage('[data-pr-add]'); } }); } });
      }
    });
    // A link below the part that shows can still be reached with Tab: the answer opens, so focus is never out of sight.
    s.body.addEventListener('focusin', e => {
      const md = e.target.closest('[data-pr-md][data-cut]');
      if (!md || e.target.getBoundingClientRect().bottom <= md.getBoundingClientRect().bottom && !md.scrollTop) return;
      openAnswer(md.parentElement.querySelector('[data-pr-ans]'), true);
      e.target.scrollIntoView({ block: 'nearest' });
    });
    // After an edit, the sheet shows the new text.
    s.host.__reload = () => load();
    return s;
  }

  // ---- Suggest prompts ----
  // Step 1 says what it reads, what it costs at Monid's listed prices and what the month's limit has left. Step 2 runs it
  // and lists the questions as checkboxes, none ticked. Step 3 adds only the ticked ones, one by one, with the default
  // engines, and says what was added. A reason it cannot run is said plainly, in place of the button.
  let notice = '';
  const takeNotice = () => { const v = notice; notice = ''; return v; };
  function openSuggest(opener) {
    const c = c0(), P = Proto.promptsNow() || {}, Q = P.suggest || null, list = Array.isArray(P.prompts) ? P.prompts : [];
    const room = Math.max(0, (P.maxPrompts || 50) - list.length), engines = engineList(P).filter(e => e.default);
    let stage = 'confirm', found = [], busy = false;
    const s = Proto.sheet({ opener, title: 'Suggest prompts', saveLabel: 'Suggest prompts', rerender: false, onSave: ({ err }) => {
      if (busy) return false;
      if (stage === 'confirm') { run(); return false; }
      const boxes = [...s.body.querySelectorAll('input[name="pr-sg"]')], picked = boxes.filter(b => b.checked).map(b => found[Number(b.value)]);
      if (!picked.length) { err('Tick at least one prompt to add.', boxes[0]); return false; }
      if (picked.length > room) { err(`This site can add ${plural(room, 'more prompt')}. Untick ${picked.length - room}.`, boxes.find(b => b.checked)); return false; }
      add(picked); return false;
    } });
    const save = s.host.querySelector('[data-save]'), cancel = s.host.querySelector('.fx-foot .quiet');
    const stop = (html) => {
      stage = 'done';
      s.body.innerHTML = `<p class="pg-pr-alert" role="alert" tabindex="-1">${html}</p>`;
      save.hidden = true; cancel.textContent = 'Close';
      requestAnimationFrame(() => { const m = s.body.querySelector('.pg-pr-alert'); if (m) m.focus(); });
    };
    const reads = 'Reads your home page and up to two pages it links to, then asks one AI engine, on your Monid account, for about 15 questions a buyer might ask an AI assistant.';
    if (Q && Q.error) { stop(c.esc(Q.error)); return s; }
    const price = Q ? `<p class="pg-pr-p">Estimated cost: <strong>about ${c.esc(cents(Q.cost))}</strong>, at most ${c.esc(cents(Q.most))} if the AI engine needs a second try. <strong>${c.esc(usd(Q.left))}</strong> is left of this month's ${c.esc(usd(Q.cap))} Monid limit.</p>` : '';
    s.body.innerHTML = `<p class="pg-pr-p">${c.esc(reads)}</p>${price}<p class="pg-pr-p">You pick which ones to track. Nothing is added or checked until you do.</p>`;

    async function run() {
      busy = true; save.setAttribute('aria-disabled', 'true'); save.textContent = 'Suggesting';
      s.body.insertAdjacentHTML('beforeend', '<p class="pg-pr-p" role="status">Reading your site and asking for questions. This can take up to a minute.</p>');
      const r = await Proto.suggestPrompts();
      busy = false; save.removeAttribute('aria-disabled');
      const b = r.body || {};
      if (!r.ok) { stop(c.esc(r.message || 'Could not suggest prompts. Try again.')); return; }
      found = Array.isArray(b.suggestions) ? b.suggestions : [];
      const spentLine = typeof b.cost === 'number' ? ` It cost ${cents(b.cost)}.` : '';
      if (!found.length) { stop(c.esc(`Every question it suggested is already tracked.${spentLine}`)); return; }
      stage = 'pick';
      const skipped = b.alreadyTracked ? ` ${plural(b.alreadyTracked, 'suggestion was', 'suggestions were')} already tracked and ${b.alreadyTracked === 1 ? 'is' : 'are'} left out.` : '';
      const roomLine = found.length > room ? ` This site can add ${plural(room, 'more prompt')}.` : '';
      s.body.innerHTML = `<p class="pg-pr-p" role="status">${c.esc(`Read ${plural(b.pages || 1, 'page')} of your site.${spentLine}${skipped}`)}</p>
        ${b.understanding ? `<p class="pg-pr-p">What it understood: ${c.esc(b.understanding)}</p>` : ''}
        <fieldset class="pg-pr-pick"><legend>Tick the questions to track</legend><ul class="pg-pr-checks">${found.map((t, i) => `<li><label><input type="checkbox" name="pr-sg" value="${i}"><span>${c.esc(t)}</span></label></li>`).join('')}</ul></fieldset>
        <p class="pg-pr-p" data-pr-sg-count aria-live="polite">${c.esc(`None ticked.${roomLine}`)}</p>
        <p class="pg-pr-p">Each one you add is checked on ${c.esc(engines.map(e => e.label).join(', ') || 'the default engines')} with the next sweep. You can change its engines afterwards.</p>`;
      save.textContent = 'Add ticked prompts';
      const count = s.body.querySelector('[data-pr-sg-count]');
      s.body.addEventListener('change', () => {
        const n = s.body.querySelectorAll('input[name="pr-sg"]:checked').length;
        count.textContent = (n ? `${plural(n, 'question')} ticked.` : 'None ticked.') + (n > room ? ` This site can add ${plural(room, 'more prompt')}.` : roomLine && !n ? roomLine : '');
        save.textContent = n ? `Add ${plural(n, 'prompt')}` : 'Add ticked prompts';
        // A change of ticks answers the last error, so it does not stay up beside a valid choice.
        const e = s.host.querySelector('.err'); if (e) e.textContent = '';
        s.body.querySelectorAll('input[name="pr-sg"][aria-invalid]').forEach(b => b.removeAttribute('aria-invalid'));
      });
      const first = s.body.querySelector('input[name="pr-sg"]'); if (first) first.focus();
    }

    async function add(picked) {
      busy = true; save.setAttribute('aria-disabled', 'true'); save.textContent = 'Adding';
      let added = 0; const failed = [];
      for (const text of picked) {
        const r = await Proto.savePrompt({ text, topic: null, engines: engines.map(e => e.id) });
        if (r.ok) added++; else failed.push(r.message || 'Could not add it.');
      }
      busy = false;
      notice = `Added ${plural(added, 'prompt')}. ${added ? 'They are checked on the next sweep, or now with Run now on each one.' : ''}${failed.length ? ` ${plural(failed.length, 'was', 'were')} not added: ${failed[0]}` : ''}`.replace(/\s+/g, ' ').trim();
      s.close();
      if (Proto.dropGets) Proto.dropGets('ai/answers');
      lastX = null;
      await refreshPage('[data-pr-suggest]');
    }
    return s;
  }

  function engineChips(c, P, on) {
    return `<div class="chips" role="group" aria-label="AI engines">${engineList(P).map(e => `<button type="button" class="chip pg-pr-chip" data-eng="${c.esc(e.id)}" aria-pressed="${on.includes(e.id)}">${c.esc(e.label)}<small>$${e.price.toFixed(e.price < 0.001 ? 5 : 4)}</small></button>`).join('')}</div>`;
  }
  const monthly = (P, on, cadence) => engineList(P).filter(e => on.includes(e.id)).reduce((a, e) => a + e.price, 0) * (cadence === 'daily' ? 30.4 : 4.35);

  function openEdit(opener, p) {
    const c = c0(), P = Proto.promptsNow() || {}, editing = !!p;
    let on = editing ? p.engines.slice() : engineList(P).filter(e => e.default).map(e => e.id);
    let busy = false;
    // Typed text is not thrown away by Escape or Cancel without asking.
    const was = { text: editing ? p.text : '', topic: editing ? (p.topic || '') : '' };
    const dirty = () => { const t = s.body.querySelector('#pr-text'), o = s.body.querySelector('#pr-topic'); return !!t && (t.value.trim() !== was.text.trim() || o.value.trim() !== was.topic.trim()); };
    const s = Proto.sheet({ opener, title: editing ? 'Edit prompt' : 'Add a prompt', saveLabel: editing ? 'Save' : 'Add prompt', rerender: false, dirty, onSave: ({ err }) => {
      if (busy) return false;
      const text = s.body.querySelector('#pr-text'), topic = s.body.querySelector('#pr-topic');
      if (!text.value.trim()) { err('Write the question.', text); return false; }
      if (!on.length) { err('Pick at least one AI engine.', s.body.querySelector('[data-eng]')); return false; }
      busy = true;
      Proto.savePrompt({ text: text.value, topic: topic.value.trim() || null, engines: on }, editing ? p.id : null).then(r => {
        busy = false;
        if (!r.ok) { err(r.message || 'Could not save. Try again.', r.field === 'topic' ? topic : r.field === 'engines' ? s.body.querySelector('[data-eng]') : text); return; }
        s.close();
        const parent = opener && opener.closest && opener.closest('.fx-host');
        if (parent && parent.__reload) parent.__reload();
        refreshPage(editing ? null : `[data-pr-open="${CSS.escape(r.body.prompt.id)}"]`);
      });
      return false;
    } });
    const cost = () => { const m = monthly(P, on, (P.settings || {}).cadence); const el = s.body.querySelector('#pr-cost'); if (el) el.textContent = on.length ? `About ${usd(m)} a month for this prompt, at ${(P.settings || {}).cadence === 'daily' ? 'daily' : 'weekly'} checks.` : 'Pick at least one engine.'; };
    s.body.innerHTML = `<div><label class="fl" for="pr-text">Question</label><textarea id="pr-text" rows="2" maxlength="300">${c.esc(editing ? p.text : '')}</textarea>
        <p class="pg-pr-help">Write it the way a buyer would ask an AI assistant. Leave out your own name, so the answer is not led to you.</p></div>
      <div><label class="fl" for="pr-topic">Topic (optional)</label><input id="pr-topic" type="text" maxlength="60" value="${c.esc(editing ? p.topic : '')}" placeholder="For example: a service or a city"></div>
      <div><span class="fl" id="pr-eng-l">AI engines, price per answer</span>${engineChips(c, P, on)}<p class="pg-pr-help" id="pr-cost" aria-live="polite"></p></div>`;
    s.body.querySelector('.chips').setAttribute('aria-labelledby', 'pr-eng-l');
    s.body.addEventListener('click', e => {
      const b = e.target.closest('[data-eng]'); if (!b) return;
      const id = b.dataset.eng;
      on = on.includes(id) ? on.filter(x => x !== id) : on.concat(id);
      b.setAttribute('aria-pressed', String(on.includes(id)));
      cost();
    });
    cost();
  }

  // The AI search summary's view of target prompts: a tile when there are checks, else a card that leads to the page.
  function promptsTile(c, P) {
    if (!P || !P.configured || !P.summary || P.summary.citedShare == null) return null;
    return c.tile({ label: 'Cited in AI answers', icon: 'check', value: P.summary.citedShare, unit: '%', delta: ptsDelta(P.summary.citedShare, P.summary.prevCitedShare), go: 'ai/prompts' });
  }
  function promptsCard(c, P) {
    if (!P) return '';
    const n = Array.isArray(P.prompts) ? P.prompts.length : 0;
    const body = !P.configured ? 'See whether ChatGPT, Gemini and Google AI Mode cite your site for the questions buyers ask. It runs on your own Monid account.'
      : !n ? 'Add the questions buyers ask AI assistants, and see whether the answers cite your site.' : 'Checks have not run yet. They start on the next scheduled sweep.';
    return c.card({ title: 'Target prompts', icon: 'ai', go: 'ai/prompts', link: 'Target prompts', body: c.muted(body) });
  }

  // The AI search summary's view of content/summary (ctx.x, null when it could not be read): the AI part of the
  // visibility score as a tile, and the newest AI audit as a card. Both leave out what is not known yet.
  function aiScoreTile(c, X) {
    const ai = X && X.parts && X.parts.ai;
    if (!ai || typeof ai.value !== 'number') return null;
    return c.tile({ label: 'AI part of the score', icon: 'rank', value: Math.round(ai.value * 100), unit: 'of 100', go: 'content' });
  }
  function auditCard(c, X) {
    if (!X || typeof X !== 'object') return '';
    const A = X.audit, M = X.modules || {};
    let body;
    if (!A && !M.firecrawl) body = `<p class="pg-ai-p">Off until <code>MONID_API_KEY</code> is set.</p>`;
    else if (!A) body = '<p class="pg-ai-p">No audit yet. Start one on the AI audit page: it grades how ready the site is for AI answers, page by page.</p>';
    else if (A.status === 'done' && typeof A.score === 'number') {
      const finished = A.finishedAt ? (() => { try { return new Date(A.finishedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: (globalThis.AdminConfig || {}).timezone }); } catch (err) { return ''; } })() : '';
      body = `<p class="pg-ai-p"><strong>${c.esc(A.domain)}</strong> scored <strong>${c.fmt(A.score)}</strong> of 100${A.grade ? `, grade ${c.esc(A.grade)}` : ''}${finished ? `, on ${c.esc(finished)}` : ''}.</p>`;
    } else if (A.status === 'failed') body = `<p class="pg-ai-p">The last audit of ${c.esc(A.domain)} did not finish. See the AI audit page.</p>`;
    else body = `<p class="pg-ai-p">An audit of ${c.esc(A.domain)} is ${A.status === 'queued' ? 'waiting to start' : 'running'}. The page updates as it goes.</p>`;
    return c.card({ title: 'AI audit', icon: A || M.firecrawl ? 'search' : 'lock', go: 'ai/audit', link: 'AI audit', body });
  }

  // The Target prompts mini table: the five best results, three platforms.
  function miniTable(c, P) {
    const list = listOf(P).filter(p => p.active !== false).slice().sort((a, b) => (c.resultRank(c.bestAnswer(b)) - c.resultRank(c.bestAnswer(a))) || bySortScore(a, b)).slice(0, 5);
    if (!list.length) return c.muted('No prompts yet.');
    const engs = onEngs(P).slice(0, 3);
    return `<div class="pg-ai-mini">${c.table({ cols: [{ label: 'Prompt', strong: true }].concat(engs.map(e => ({ label: shortName(P, e.id) }))),
      rows: list.map(p => [{ html: `<button type="button" class="pg-pr-open" data-pr-item="${c.esc(p.id)}" aria-haspopup="dialog" title="${c.esc(p.text)}">${c.esc(cutText(p.text, 70))}</button>`, sort: p.text.toLowerCase() }].concat(engs.map(e => {
        const l = p.latest && p.latest[e.id];
        return !(p.engines || []).includes(e.id) ? { html: '<span class="muted">Off</span>', sort: -2 } : { html: c.resultPill(l ? l.state : 'unchecked', l && l.position, l), sort: c.resultRank(l) };
      }))) })}</div>`;
  }
  // The newest audit of the site: its grade, its date, the first findings (each opens the finding sheet) and Review all.
  function auditSummaryCard(c, X) {
    const F = X && X.auditFull && X.auditFull.report, A = X && X.audit;
    if (!F || !A || A.status !== 'done') return auditCard(c, X);
    const list = Array.isArray(F.headline) ? F.headline : [], when = A.finishedAt ? fmtDate(A.finishedAt) : '';
    const sev = f => ({ high: ['bad', 'High'], fail: ['bad', 'High'], medium: ['warn', 'Medium'], warn: ['warn', 'Medium'] }[f.severity] || ['neutral', 'Low']);
    const rows = list.slice(0, 3).map((f, i) => { const sv = sev(f), total = f.pageCount || (f.pages || []).length;
      return `<button type="button" class="pg-au-fr" data-sum-find="${i}" aria-haspopup="dialog">${c.pill(sv[0], sv[1])}<span>${c.esc(f.message)}<small>${total ? `${total} ${total === 1 ? 'page' : 'pages'}` : 'Site wide'}</small></span><svg class="chv" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>`; }).join('');
    const right = `${list.length ? `<button type="button" class="pg-ai-hlink" data-sum-review>Review all</button>` : ''}<a class="pg-ai-hlink sec" href="#/ai/audit">AI audit${c.icon('chevR', '')}</a>`;
    return c.card({ title: 'AI audit', icon: 'flame', right, body: `<div class="pg-ai-auh">${c.ring(F.score)}<div><b>${F.grade ? `Grade ${c.esc(F.grade)}` : 'Audit'}</b><p>${c.esc(A.domain)}${when ? `, ${c.esc(when)}` : ''}</p></div></div>${rows ? `<div class="pg-au-frs">${rows}</div>` : c.empty('Nothing to fix was found.')}` });
  }

  function aiSummary({ d, c, prompts: PR, x: X }) {
    const A = d.ai || {}, S = PR && PR.configured ? summaryOf(PR) : {};
    const tiles = [
      c.tile({ label: 'Visits from AI', icon: 'ai', value: A.visits || 0, delta: A.dVisits || null, spark: Array.isArray(A.byDay) && A.visits ? A.byDay : null, go: 'ai/referrals' }),
      c.tile({ label: 'Cited in AI answers', icon: 'check', value: S.citedShare == null ? 'None yet' : S.citedShare, unit: S.citedShare == null ? '' : '%', delta: ptsDelta(S.citedShare, S.prevCitedShare), go: 'ai/prompts' }),
      c.tile({ label: 'Named in AI answers', icon: 'ai', value: S.namedShare == null ? 'None yet' : S.namedShare, unit: S.namedShare == null ? '' : '%', go: 'ai/prompts' }),
      c.tile({ label: 'AI audit score', icon: 'search', value: X && X.audit && X.audit.status === 'done' && typeof X.audit.score === 'number' ? X.audit.score : 'None yet', unit: X && X.audit && X.audit.status === 'done' && typeof X.audit.score === 'number' ? 'of 100' : '', go: 'ai/audit' })
    ];
    const prompts = PR && PR.configured && listOf(PR).length ? c.card({ title: 'Target prompts', icon: 'ai', right: `<a class="pg-ai-hlink sec" href="#/ai/prompts">Target prompts${c.icon('chevR', '')}</a>`, body: miniTable(c, PR) }) : promptsCard(c, PR) || c.card({ title: 'Target prompts', icon: 'ai', go: 'ai/prompts', link: 'Target prompts', body: c.muted('Add the questions buyers ask AI assistants.') });
    const inst = PR ? insteadCard(c, PR) : '';
    const referrals = c.card({ title: 'AI referrals', icon: 'cursor', go: 'ai/referrals', link: 'AI referrals', body: A.visits ? `<p class="pg-ai-p"><strong>${plural(A.visits, 'visit')}</strong> came from AI answers in the last ${c.esc(d.label)}${vs(A.dVisits, d.label)}.${platformsOf(A)[0] && platformsOf(A)[0][1] > 0 ? ` ${c.esc(platformsOf(A)[0][0])} leads.` : ''}</p>` : c.empty('No visits from AI answers yet.') });
    return STYLE + `<div class="pg-ai-sum">${[c.tiles(tiles), c.row('11', prompts, auditSummaryCard(c, X)), c.row('11', inst || c.card({ title: 'Cited instead of you', icon: 'rank', go: 'ai/prompts', link: 'Target prompts', body: c.empty('No site is cited instead of yours.') }), referrals)].join('')}</div>`;
  }

  Proto.register('ai', {
    summary: aiSummary,

    pages: {
      referrals({ d, c }) {
        const A = d.ai; if (!A) return STYLE + c.card({ body: c.empty('No AI data yet.') });
        if (!A.visits) return empty(c);
        const plats = platformsOf(A), top = plats[0], eng = engagedOf(d), siteEng = d.traffic ? d.traffic.engaged : null;
        const none = plats.filter(r => r[1] === 0).map(r => r[0]);
        const engLine = eng == null || siteEng == null ? '' : eng >= siteEng
          ? ` These visitors were engaged <strong>${eng}%</strong> of the time, compared with ${siteEng}% for the whole site.`
          : ` These visitors were engaged ${eng}% of the time, below the ${siteEng}% for the whole site.`;
        const landings = Array.isArray(A.landings) ? A.landings : [];
        const landTotal = landings.reduce((s, r) => s + r[1], 0) || 1;
        const tiles = [c.tile({ label: 'Visits from AI answers', icon: 'ai', value: A.visits, delta: A.dVisits, spark: A.byDay })];
        if (eng != null) tiles.push(c.tile({ label: 'Engaged visits', icon: 'pulse', value: eng, unit: '%' }));
        if (A.leads != null) tiles.push(c.tile({ label: 'Leads from AI', icon: 'leads', value: A.leads, delta: A.dLeads }));
        const parts = [
          c.hl(`${top ? c.esc(top[0]) + ' sent <strong>' + c.fmt(top[1]) + '</strong> of your ' : 'You had '}<strong>${plural(A.visits, 'visit')}</strong> from AI answers${A.leads != null ? `, and AI visitors became <strong>${plural(A.leads, 'lead')}</strong>` : ''}.${engLine}`),
          c.tiles(tiles)
        ];
        if (Array.isArray(A.platforms)) parts.push(c.card({ title: 'By platform', icon: 'ai', right: d.label, body:
          c.table({ sort: 1, cols: [{ label: 'Platform' }, { label: 'Visits', num: true, bar: true, strong: true }, { label: 'Engaged', num: true }, { label: 'Leads', num: true }],
            rows: plats.map(([name, v, e, l]) => [cell(c, name, SPOT[name] ? 'From ' + SPOT[name] : ''), v, v ? { html: e + '%', sort: e } : { html: '<span class="muted">No visits yet</span>', sort: -1 }, l || 0]) }) +
          '' }));
        const second = [];
        if (landings.length) second.push(c.card({ title: 'Landing pages from AI', icon: 'cursor', right: d.label, body:
          c.table({ sort: 1, cols: [{ label: 'Page', strong: true }, { label: 'Visits', num: true, bar: true }, { label: 'Share', num: true }],
            rows: landings.map(([page, v]) => [{ html: c.pageLink(page), sort: page }, v, { html: Math.round(v / landTotal * 100) + '%', sort: v }]) }) }));
        if (second.length === 2) parts.push(c.row('11', ...second)); else if (second.length) parts.push(c.row('1', second[0]));
        return STYLE + parts.join('');
      },

      prompts: promptsPage
    },

    actions,
    hydrateActs,

    hydrate(root, ctx) {
      const sum = root.querySelector('.pg-ai-sum');
      if (sum && !sum.dataset.sumReady) {
        sum.dataset.sumReady = '1';
        sum.addEventListener('click', e => {
          // A prompt, or anywhere on its row, opens that prompt.
          const row = e.target.closest('.pg-ai-mini tbody tr'), p = e.target.closest('[data-pr-item]') || (row && !e.target.closest('a, button') && row.querySelector('[data-pr-item]'));
          if (p) { e.stopPropagation(); openDetail(p, p.dataset.prItem); return; }
          const all = e.target.closest('[data-pr-instead]');
          if (all) { e.stopPropagation(); toggleInstead(all); return; }
          const b = e.target.closest('[data-sum-find], [data-sum-review]'); if (!b) return;
          e.stopPropagation();
          const X = ctx && ctx.x, F = X && X.auditFull && X.auditFull.report; if (!F) return;
          Proto.findingSheet({ opener: b, audit: X.auditFull, findings: F.headline || [], index: b.matches('[data-sum-find]') ? Number(b.dataset.sumFind) : 0 });
        });
      }
      const pg = root.querySelector('.pg-pr');
      if (!pg || pg.dataset.prReady) return;
      pg.dataset.prReady = '1';
      if (lastX) pg.__ideas = lastX.ideas || [];
      loadExtras(pg);
      pg.addEventListener('click', e => {
        const b = e.target.closest('[data-pr-open], [data-pr-item], [data-pr-idea], [data-pr-row-run], [data-perf-metric], [data-perf-series], [data-win-find], [data-win-dismiss], [data-win-view], [data-dis], [data-pr-instead]');
        if (!b) {
          // A click on a How to win card (not on one of its controls) opens that prompt.
          const card = e.target.closest('.pz-win');
          if (card && !e.target.closest('button, a, [data-copy]')) { e.stopPropagation(); openDetail(card, card.dataset.win); }
          return;
        }
        e.stopPropagation();
        if (b.matches('[data-pr-idea]')) addIdea(b, pg);
        else if (b.matches('[data-pr-row-run]')) runRow(b);
        else if (b.matches('[data-perf-metric]')) { perf.metric = b.dataset.perfMetric; redrawPerf(pg); }
        else if (b.matches('[data-perf-series]')) { const id = b.dataset.perfSeries; if (perf.off.has(id)) perf.off.delete(id); else perf.off.add(id); redrawPerf(pg, id); }
        else if (b.matches('[data-win-find]')) findGap(b, pg);
        else if (b.matches('[data-win-dismiss]')) dismissWin(b, pg);
        else if (b.matches('[data-win-view]')) { e.preventDefault(); viewRow(b); }
        else if (b.matches('[data-pr-instead]')) toggleInstead(b);
        else if (b.matches('[data-dis]')) { if (lastX && lastX.div) disSheet(b, lastX.div, Number(b.dataset.dis)); }
        else openDetail(b, b.dataset.prOpen || b.dataset.prItem);
      });
    }
  });

  // Show all and Show fewer redraw the card alone, and focus stays on the button.
  function toggleInstead(b) {
    const card = b.closest('.card'), P = Proto.promptsNow(); if (!card || !P) return;
    insteadAll = !insteadAll;
    const t = document.createElement('div'); t.innerHTML = insteadCard(Proto.c, P);
    const next = t.firstElementChild; if (!next) return;
    card.replaceWith(next);
    if (Proto.hydrate) Proto.hydrate(next);
    const again = next.querySelector('[data-pr-instead]'); if (again) again.focus();
  }

  // The chart redraws alone, and focus stays on the control that was used.
  function redrawPerf(pg, seriesId) {
    const slot = pg.querySelector('[data-pr-perf]'), P = Proto.promptsNow(); if (!slot || !P) return;
    const had = document.activeElement && document.activeElement.dataset ? Object.assign({}, document.activeElement.dataset) : {};
    slot.innerHTML = perfCard(Proto.c, P);
    const sel = had.perfMetric ? `[data-perf-metric="${had.perfMetric}"]` : had.perfSeries ? `[data-perf-series="${had.perfSeries}"]` : '';
    const el = sel && slot.querySelector(sel); if (el) el.focus({ preventScroll: true });
  }

  // The AI search summary also reads content/summary (the AI part of the score, the newest audit). A failed read leaves
  // those two out and the rest of the page as it was; only a 401 goes back to sign in.
  Proto.addPages('ai', {
    summary: aiSummary,
    load: async page => {
      if (page) return null;
      const X = await Proto.get('content/summary').catch(err => { if (err && err.status === 401) throw err; return null; });
      if (X && X.audit && X.audit.status === 'done' && X.audit.id != null) {
        const full = await Proto.get(`ai/audit?id=${X.audit.id}`).then(b => b.audit, err => { if (err && err.status === 401) throw err; return null; });
        return Object.assign({}, X, { auditFull: full });
      }
      return X;
    }
  });
})();
