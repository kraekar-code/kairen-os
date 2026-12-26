/**
 * Veqi Focus is a layer over the current page, not a page of its own: it is
 * open while the address carries `?veqi=` (a conversation's id, or `new`),
 * with `veqi-project=` naming the project a new conversation starts with.
 */
export const VEQI_FOCUS_PARAM = "veqi";
export const VEQI_FOCUS_PROJECT_PARAM = "veqi-project";
export const VEQI_FOCUS_NEW = "new";

/** The current page with Focus open over it. */
export function veqiFocusHref(pathname: string, options: { conversation?: string; project?: string } = {}): string {
  const params = new URLSearchParams({ [VEQI_FOCUS_PARAM]: options.conversation || VEQI_FOCUS_NEW });
  if (options.project) params.set(VEQI_FOCUS_PROJECT_PARAM, options.project);
  return `${pathname}?${params.toString()}`;
}
