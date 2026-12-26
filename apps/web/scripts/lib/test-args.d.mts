export function testArgs(
  argv: string[],
  options: { isDir: (path: string) => boolean; env: Record<string, string | undefined> },
): string[];
export function integrationArgs(files: string[], env: Record<string, string | undefined>): string[];
