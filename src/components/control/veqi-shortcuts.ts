/** The keyboard shortcuts that open Veqi from anywhere in the shell: ⌘K the dock, ⇧⌘K Focus (Ctrl on Windows and Linux). */
export type VeqiShortcut = "dock" | "focus";

export function veqiShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): VeqiShortcut | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "k") return null;
  return event.shiftKey ? "focus" : "dock";
}
