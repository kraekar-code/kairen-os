"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { VEQI_FOCUS_PARAM, veqiFocusHref } from "./veqi-focus-href";

/** Whether Focus is open over the page. */
export function useVeqiFocusOpen(): boolean {
  // Null outside the App Router (the components' tests render without one).
  return Boolean(useSearchParams()?.get(VEQI_FOCUS_PARAM));
}

/** A link that opens Focus over the page the owner is on. */
export function VeqiFocusLink({ project, className, children, ...rest }: { project?: string; className?: string; children: ReactNode; "aria-current"?: "page" }) {
  const pathname = usePathname();
  return (
    <Link href={veqiFocusHref(pathname, { project })} scroll={false} className={className} {...rest}>
      {children}
    </Link>
  );
}
