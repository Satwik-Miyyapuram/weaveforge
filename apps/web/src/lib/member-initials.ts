/**
 * Two-letter avatar initials for a user or lab member: first and last word of
 * the display name when multi-word, else the first two characters of the name
 * or email, falling back to "?".
 */
export function memberInitials(name: string | null | undefined, email?: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  const last = words[words.length - 1];
  if (first && last && words.length > 1) return (first.charAt(0) + last.charAt(0)).toUpperCase();
  if (first) return first.slice(0, 2).toUpperCase();
  const handle = (email ?? "").trim().split("@")[0]?.trim();
  if (handle) return handle.slice(0, 2).toUpperCase();
  return "?";
}
