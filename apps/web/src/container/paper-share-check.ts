/**
 * The id strip's share check: is a stamped paper shared? Share state is per signed-in user, so
 * with no user the answer is unknown, and the check throws rather than report "unshared" (a throw
 * stops the strip pass before any change, and the next open retries).
 */
export function sharedPaperCheck(
  lookup: (paperId: string) => Promise<readonly unknown[]>,
  currentUserId: () => Promise<string | null>,
): (paperId: string) => Promise<boolean> {
  return async (paperId) => {
    if (!(await currentUserId())) throw new Error("No signed-in user: share state of papers is unknown.");
    return (await lookup(paperId)).length > 0;
  };
}
