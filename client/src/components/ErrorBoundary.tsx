import { Component, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { translate, type Language } from "@/lib/i18n";
import { readSetting } from "@/lib/storage";

/** Shown when the app itself breaks: the saved screenings are in the browser and survive a reload. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    console.error(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const language = (readSetting("veya_language") as Language | null) ?? "en";
    return (
      <main className="empty empty--page" role="alert">
        <strong>{translate(language, "appFailed")}</strong>
        <button className="btn btn--primary" onClick={() => window.location.reload()}><RotateCcw size={18} />{translate(language, "reload")}</button>
      </main>
    );
  }
}
