/*
 * Every patmac.ca app's MCP connector shows the root patmac.ca icon, so the
 * apps read as one family in a client's connector list (the Blogs connector
 * already does). The app's own favicon and PWA icons are unchanged.
 */

/** The root domain's favicon, a 128x128 .ico served by www.patmac.ca. */
export const PATMAC_ICON_URL = "https://www.patmac.ca/favicon.ico";

/** MCP `serverInfo.icons` entries pointing at the patmac.ca favicon. */
export const PATMAC_ICONS = [
  {
    src: PATMAC_ICON_URL,
    mimeType: "image/x-icon",
    sizes: ["128x128"],
  },
];
