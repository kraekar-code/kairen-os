/** Joins the class names that are set. Kept apart from the UI kit so the browser extension's bundle does not pull the app's pages in. */
export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}
