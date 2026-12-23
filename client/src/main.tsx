import { createRoot } from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import App from "./App";
import "@fontsource-variable/onest";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <Analytics />
  </>
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").then(async () => {
    const { active } = await navigator.serviceWorker.ready;
    // Late enough for the PDF code to be on the list too.
    window.setTimeout(() => active?.postMessage(performance.getEntriesByType("resource").map((entry) => entry.name)), 12_000);
  }).catch(() => undefined);
}
