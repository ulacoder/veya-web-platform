import { createRoot } from "react-dom/client";
import { Analytics } from "@vercel/analytics/react";
import { Toaster } from "sonner";
import "@fontsource-variable/onest";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import Home from "@/pages/Home";
import NotFound from "@/pages/NotFound";
import "./index.css";

if (import.meta.env.PROD) void navigator.serviceWorker?.register("/offline.js").catch(() => undefined); // a private window may refuse

createRoot(document.getElementById("root")!).render(
  <>
    <ErrorBoundary>
      <Toaster theme="light" position="top-center" offset={16} style={{ "--normal-bg": "var(--surface)", "--normal-text": "var(--ink)", "--normal-border": "var(--line)" } as React.CSSProperties} />
      {["/", "/invite", "/reset"].includes(window.location.pathname) ? <Home /> : <NotFound />}
    </ErrorBoundary>
    {window.location.hostname.endsWith(".vercel.app") && <Analytics />}
  </>
);
