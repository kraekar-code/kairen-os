/**
 * What a control-center action answers. Its own module, not the server
 * actions file, so a client form can name the type without pulling the
 * server side of the app into whatever compiles it (tests included).
 */
export interface ActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  field?: string;
  /** The save was refused because what it edited changed elsewhere since the page was loaded. */
  conflict?: boolean;
  /** A page the result points to (the new mission, the releases screen…). */
  href?: string;
}
