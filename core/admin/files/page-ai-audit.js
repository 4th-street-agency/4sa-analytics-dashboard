/* AI search, AI audit (Search Dashboard rollup). A stub until Workstream 4 builds it: an audit of how ready the site,
   or a competitor's, is for AI answers, with the report to copy or download. It adds one page to the AI search group
   that page-ai.js registers, so it loads after that file. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('ai', {
    pages: {
      audit: ({ c }) => notBuilt(c, 'ai/audit', 'An audit of how ready the site is for AI answers will show here, with a report to copy or download.')
    }
  });
})();
