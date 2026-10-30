/* Content: the summary page of the Content group (Search Dashboard rollup). A stub until Workstream 7 builds it: the
   visibility score and its history, open suggestions, and what was published and what it did. It reads the period
   data (engaged visits) as well as content/summary, through a load function given to Proto.addPages.
   The Content pages are added to the same group by page-content-search.js, page-content-keywords.js,
   page-content-health.js and page-content-suggestions.js. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('content', {
    summary: ({ c }) => notBuilt(c, 'content', 'The visibility score, open suggestions and what was published will show here.')
  });
})();
