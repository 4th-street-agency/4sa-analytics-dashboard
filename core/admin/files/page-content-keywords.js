/* Content, Keywords and Competitors (Search Dashboard rollup). Stubs until Workstream 3 builds them: keyword targets
   to write or improve, the topic map, and the competitors with their AI share, keywords and authority. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('content', {
    pages: {
      keywords: ({ c }) => notBuilt(c, 'content/keywords', 'Keyword targets to write or improve, and the topic map, will show here.'),
      competitors: ({ c }) => notBuilt(c, 'content/competitors', 'The competitors you add, with their share of AI answers, their keywords and their authority, will show here.')
    }
  });
})();
