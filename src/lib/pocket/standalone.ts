/** Where the Pocket app is running, as far as the install hint is concerned. */
export type PocketEnvironment = {
  userAgent: string;
  maxTouchPoints?: number;
  /** `navigator.standalone`, set by iOS Safari only. */
  navigatorStandalone?: boolean;
  /** `matchMedia("(display-mode: standalone)").matches`. */
  displayModeStandalone?: boolean;
};

export function isIos({ userAgent, maxTouchPoints = 0 }: PocketEnvironment): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  // iPadOS reports a desktop Macintosh user agent but has a touch screen.
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

export function isStandalone(env: PocketEnvironment): boolean {
  return env.navigatorStandalone === true || env.displayModeStandalone === true;
}

/** True when the owner must add the app to the home screen before notifications can work. */
export function needsHomeScreenInstall(env: PocketEnvironment): boolean {
  return isIos(env) && !isStandalone(env);
}
