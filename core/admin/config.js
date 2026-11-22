/* Site settings for the dashboard. The install step reads these from the site's own config and writes them
   here (or sets window.AdminConfig before this script runs), so this file carries no brand data. Every field
   has a neutral default, and a missing field never breaks the page.
     name      the site's name. Shown in the menu, the sign-in card and the page title. Default "Your site".
     logoUrl   URL of a square logo image, or null to show a monogram: the first letters of up to two words of
               the name, on the accent, in white or near-black text (whichever reaches 4.5:1). Default null.
     accent    a hex color (#RGB or #RRGGBB) that tints the whole dashboard. Default #5E6673, a neutral slate.
     timezone  IANA zone used for "yesterday" and for the dates on every page. Default "America/Chicago".
     domain    the site's domain, without a scheme. Default: location.hostname.
     api       optional base path of the data API. Default "/admin/api".
     sitemap   optional path (or list of paths) of the sitemap the funnel editor lists pages from. Default: the
               Sitemap lines in /robots.txt, else /sitemap.xml and /sitemap-index.xml.
     pages     optional list of the site's own pages, added to the menu before Settings. Each is
               { id, label, icon, script, layout }: id in lowercase letters, digits and hyphens (the hash route is
               #/<id>), label as shown, icon a core icon name such as 'map' (default 'page'), script a path on this
               site that calls Proto.sitePage(id, { mount }), and layout 'full' to fill the content area or 'page'
               (the default). See "Site pages" in admin/README.md. Default: none.
     review    optional, for the review comments on the Page map: { approver, openItems }. approver is the name on
               the sign-off switch, "Approved by <approver>" (default "Approved by client"). openItems is a list of
               { title, done } shown as ticks under "Open items" on the Page map; done is where a tick starts, and a
               tick saved on the dashboard wins over it. Example, here as a comment so nothing changes until a site sets it:
                 review: { approver: 'Alex', openItems: [{ title: 'Confirm opening hours', done: false }, { title: 'Add team photos', done: true }] }
               Set it as window.AdminConfig = { review: { ... } } before this script runs. Default: none. */
(function (G) {
  const defaults = {
    name: 'Your site',
    logoUrl: null,
    accent: '#5E6673',
    timezone: 'America/Chicago',
    domain: G.location && G.location.hostname ? G.location.hostname : ''
  };
  G.AdminConfig = Object.assign({}, defaults, G.AdminConfig || {});
})(globalThis);
