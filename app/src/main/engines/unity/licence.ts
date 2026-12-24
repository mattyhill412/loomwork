// Spots a Unity run that failed because Unity has no active licence, so the app can say what to do about it.

export const NO_LICENCE_MESSAGE = "Unity has no active licence on this computer. Open Unity Hub, sign in and leave it open, then try again.";

/** What Unity's batch mode exits with when it can't get a licence. */
const NO_LICENCE_EXIT = 198;
/** Unity's final word on it. Other "[Licensing::…]" lines, errors included, also appear in runs that work. */
const NO_LICENCE_LINE = /\bNo valid Unity Editor license found\b/i;

/**
 * The plain message when a failed run's cause is a missing licence, else null. A run that exited 0 never counts,
 * whatever its log says. Look for compile errors first: a Unity that got as far as compiling had a licence.
 */
export function licenceFailure(log: string, exitCode: number | null): string | null {
  if (exitCode === 0) return null;
  return exitCode === NO_LICENCE_EXIT || NO_LICENCE_LINE.test(log) ? NO_LICENCE_MESSAGE : null;
}
