"use client";

import { cn } from "@/lib/utils";

/**
 * Keyword chips, shared by the match drawer (before tailoring) and the resume's keyword
 * panel (after). Dots reuse the guardrail-readout vocabulary (INTERFACE §10a): on your
 * resume is --tier-strong, claimable-but-unused is --tier-possible, missing is a hollow
 * ring — and only a missing keyword is ever a control, because it's the only one you
 * can do anything about.
 */

export type ChipTone = "have" | "unused" | "missing";

const DOT: Record<ChipTone, string> = {
  have: "bg-tier-strong",
  unused: "bg-tier-possible",
  missing: "ring-1 ring-current/40 ring-inset",
};

function Body({ term, tone, note }: { term: string; tone: ChipTone; note?: string }) {
  return (
    <>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} />
      <span className={cn(tone === "missing" && "text-muted-foreground")}>{term}</span>
      {note ? <span className="text-muted-foreground text-[10px]">· {note}</span> : null}
    </>
  );
}

/** A keyword you can't act on — already on your resume, or claimable from it. */
export function KeywordChip({ term, tone, hint, note }: { term: string; tone: ChipTone; hint: string; note?: string }) {
  return (
    <span title={hint} className="bg-muted/60 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs">
      <Body term={term} tone={tone} note={note} />
    </span>
  );
}

/** A missing keyword you can tick as one you genuinely have. A real checkbox, visually hidden. */
export function KeywordToggle({
  term,
  checked,
  onChange,
  disabled = false,
  hint,
  note,
}: {
  term: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  hint: string;
  note?: string;
}) {
  return (
    <label
      title={hint}
      className={cn(
        "focus-within:ring-ring inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors focus-within:ring-2",
        disabled ? "cursor-default border-dashed opacity-70" : "cursor-pointer",
        checked ? "border-primary bg-primary/10" : !disabled && "hover:bg-muted border-dashed",
      )}
    >
      <input type="checkbox" className="sr-only" checked={checked} onChange={onChange} disabled={disabled} />
      <Body term={term} tone={checked ? "have" : "missing"} note={note} />
    </label>
  );
}
