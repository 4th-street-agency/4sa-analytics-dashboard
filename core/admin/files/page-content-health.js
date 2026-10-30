/* Content, Site health (Search Dashboard rollup). A stub until Workstream 4 builds it: technical findings from a
   weekly crawl, weighted by Search Console impressions, and PageSpeed scores. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('content', {
    pages: {
      health: ({ c }) => notBuilt(c, 'content/health', 'Technical findings from a weekly crawl of the site, and PageSpeed scores, will show here.')
    }
  });
})();
