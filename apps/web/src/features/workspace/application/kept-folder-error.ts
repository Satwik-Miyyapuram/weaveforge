/**
 * A folder that is not empty (ENOTEMPTY, or Windows ERROR_DIR_NOT_EMPTY, os error
 * 145) or already gone (ENOENT / NotFound) is expected here and stays silent; any
 * other failure to remove a folder is logged.
 */
export function isKeptFolderError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOTEMPTY" || code === "ENOENT" || code === "NotFound") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b(ENOTEMPTY|ENOENT|NotFound)\b/.test(message) || /\bos error 145\b/.test(message);
}
