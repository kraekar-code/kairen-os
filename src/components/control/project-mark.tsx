"use client";

import { useEffect, useRef, useState } from "react";
import { FilledImage } from "./filled-image";
import { cx } from "./ui";

const SIZE = {
  sm: "h-6 w-6 text-[11px]",
  md: "h-8 w-8 text-xs",
} as const;

/**
 * A project's round mark: its uploaded favicon or logo, or — when it has
 * none, or the image fails to load — a neutral circle with its initial. The
 * slot never shows a broken image or stays empty. Decorative by default
 * (the project's name is written beside it); pass `label` to name it.
 */
export function ProjectMark({ name, src, size = "md", label, className }: { name: string; src?: string; size?: keyof typeof SIZE; label?: string; className?: string }) {
  // The source that failed, so a new one gets its own try.
  const [failedSrc, setFailedSrc] = useState<string>();
  const image = useRef<HTMLImageElement>(null);

  // An image that failed before hydration fired its error event with no listener yet: catch it here.
  useEffect(() => {
    const element = image.current;
    if (src && element?.complete && element.naturalWidth === 0) setFailedSrc(src);
  }, [src]);

  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true as const };
  if (src && failedSrc !== src) {
    return <FilledImage ref={image} src={src} alt={label ?? ""} aria-hidden={label ? undefined : true} onError={() => setFailedSrc(src)} data-project-mark="image" className={cx("rounded-full bg-surface-alt", SIZE[size], className)} />;
  }
  return (
    <span {...a11y} data-project-mark="placeholder" className={cx("inline-flex shrink-0 items-center justify-center rounded-full border border-surface-border bg-surface-alt font-semibold text-muted-foreground", SIZE[size], className)}>
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
