/* Site settings for the dashboard. The site that mounts /admin replaces this file (or sets window.AdminConfig
   before this script runs). Every field has a default, so a missing field never breaks the page.
     name      the client's name, shown in the menu, the sign-in card and the page title
     logo      URL of a square logo image, or '' to show the initials of the name
     accent    brand color as a hex value; it tints the whole dashboard
     timezone  IANA zone used for "yesterday" and for the dates on every page */
(function (G) {
  const defaults = {
    name: 'Bloom Creativ',
    logo: '',
    accent: '#1D5FAD', // PLACEHOLDER: confirm Bloom Creativ's brand color
    timezone: 'America/Chicago'
  };
  G.AdminConfig = Object.assign({}, defaults, G.AdminConfig || {});
})(globalThis);
