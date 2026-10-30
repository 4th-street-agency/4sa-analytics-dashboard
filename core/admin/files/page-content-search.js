/* Content, Search Console (Search Dashboard rollup). A stub until Workstream 1 builds it: clicks, impressions,
   queries and pages from the site's own Search Console, through Connect Search Console. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('content', {
    pages: {
      search: ({ c }) => notBuilt(c, 'content/search', 'Clicks, impressions, queries and pages from Google Search Console will show here.')
    }
  });
})();
