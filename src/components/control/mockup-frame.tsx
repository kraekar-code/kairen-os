"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./ui";

/**
 * A mockup the Explorer drew, shown at the size it was drawn for and scaled
 * down to the column it sits in. The frame is sandboxed with no permission
 * at all, and the document it loads is served under a sandboxing
 * Content-Security-Policy (`MOCKUP_RESPONSE_HEADERS`): nothing in the mockup
 * runs, and it cannot reach Kairen's origin or the network.
 */
export function MockupFrame({
  src,
  title,
  width,
  height,
  label,
  openLabel = "Open full size",
  className = "mt-3",
}: {
  src: string;
  title: string;
  width: number;
  height: number;
  /** What the caption says of the mockup; by default its title, who drew it and its size. */
  label?: ReactNode;
  /** The link opening the mockup on its own tab. */
  openLabel?: string;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const fit = (available: number) => setScale(available > 0 ? Math.min(1, available / width) : 1);
    fit(element.clientWidth);
    const observer = new ResizeObserver((entries) => fit(entries[0]?.contentRect.width ?? element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return (
    <figure className={cx(className, "space-y-1.5")}>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        {label ?? (
          <span>
            <span className="font-semibold text-foreground">{title}</span> · mockup by Product Design, {width}×{height}
          </span>
        )}
        <a href={src} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-strong hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
          {openLabel} ↗
        </a>
      </figcaption>
      <div ref={container} className="max-h-60 overflow-hidden rounded-lg border border-surface-border bg-surface-alt" style={{ height: Math.round(height * scale) }}>
        <iframe
          src={src}
          title={title}
          sandbox=""
          loading="lazy"
          referrerPolicy="no-referrer"
          width={width}
          height={height}
          style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left", border: 0, display: "block", background: "#ffffff" }}
        />
      </div>
    </figure>
  );
}
