import { defineTheme } from "../define.js";

// Sample placeholder client. Copy this file to start a new client theme.
export const exampleTheme = defineTheme({
  clientName: "Sample Client",
  timeZone: "America/New_York",
  senderName: "Sample Analytics",
  brand: { color: "#1F6FEB" },
  logo: { svgPath: "./assets/sample-logo.svg", faviconPath: "./assets/sample-favicon.svg" },
  fonts: {
    display: { family: "Inter", weights: [400, 500, 600, 700] },
    body: { family: "Inter", weights: [400, 500, 600, 700] },
  },
  defaultMode: "light",
  defaults: { kpiTarget: 0.03, defaultFunnel: "booking" },
});
