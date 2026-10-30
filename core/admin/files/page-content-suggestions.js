/* Content, Suggestions and Calendar (Search Dashboard rollup). Stubs until Workstream 2 builds them: the suggestions
   board with briefs and Push to Notion, and the publishing calendar of target dates. The menu's Suggestions badge
   is this module's badges(ctx), the count of open suggestions. */
(function () {
  // Workstream 0 stub: renders cleanly with no data and no request, so the menu and the checks work before the page exists.
  const notBuilt = (c, stub, what) => `<div class="pg-stub" data-stub="${stub}">${c.card({ body: c.locked({ title: 'Not built yet', body: c.esc(what), level: 2 }) })}</div>`;
  Proto.addPages('content', {
    pages: {
      suggestions: ({ c }) => notBuilt(c, 'content/suggestions', 'Suggestions raised from changes in search and AI answers will show here, each with a brief to copy or push to Notion.'),
      calendar: ({ c }) => notBuilt(c, 'content/calendar', 'Suggestions with a target date will show here, by month.')
    }
  });
})();
