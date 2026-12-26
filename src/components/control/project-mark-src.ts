/**
 * The image a project is recognized by in a small slot: its uploaded favicon, else its logo (Mission #284); absent: none.
 * Kept out of the `"use client"` ProjectMark module so server components can call it: from there, a function exported by
 * a client module is only a reference, and calling it throws.
 */
export function projectMarkSrc(project: { faviconUrl?: string; logoUrl?: string }): string | undefined {
  return project.faviconUrl || project.logoUrl || undefined;
}
