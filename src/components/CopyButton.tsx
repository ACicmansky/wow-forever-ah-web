/**
 * A button that puts `text` on the clipboard and says so for a moment — `Copied ✓`, or `Copy failed` when the
 * browser refused (the caller's own selectable text is the fallback). The DOM helpers live in `lib/export.ts`.
 */
import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/export";

const RESET_MS = 2000;

export function CopyButton({ text, label, copiedLabel = "Copied ✓", className = "", disabled = false }: { text: string; label: string; copiedLabel?: string; className?: string; disabled?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const click = async () => {
    const ok = await copyText(text);
    setState(ok ? "copied" : "failed");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), RESET_MS);
  };
  return (
    <button type="button" className={`btn ${className}`} disabled={disabled} onClick={() => void click()}>
      <span aria-live="polite">{state === "copied" ? copiedLabel : state === "failed" ? "Copy failed" : label}</span>
    </button>
  );
}
