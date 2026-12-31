import { useEffect, useState } from "react";

const isTextField = (target: EventTarget | null) => target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !["file", "checkbox", "radio", "button", "submit"].includes(target.type));

/** Phones and tablets: a finger is the main pointer and an on-screen keyboard opens for text fields. */
export const isTouchDevice = () => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

const SETTLE_MS = 500;

/**
 * True while the on-screen keyboard is in use, and half a second longer.
 * The keyboard moves the page under the finger: a tap on "Continue" could land on the bottom menu, which is fixed to
 * the screen, and open "Settings". The menu is therefore taken away until the page stands still again.
 */
export function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!isTouchDevice()) return;
    let timer = 0;
    let keyboardOpen = false;
    const start = () => { window.clearTimeout(timer); setTyping(true); };
    const finish = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setTyping(false), SETTLE_MS); };
    const onFocusIn = (event: FocusEvent) => { if (isTextField(event.target)) start(); };
    const onFocusOut = (event: FocusEvent) => { if (isTextField(event.target)) finish(); };
    // Android's "back" closes the keyboard but leaves the field focused.
    const onResize = () => {
      const open = window.visualViewport!.height < window.screen.height * 0.6;
      if (open && isTextField(document.activeElement)) start();
      else if (keyboardOpen && !open) finish();
      keyboardOpen = open;
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, []);
  return typing;
}
