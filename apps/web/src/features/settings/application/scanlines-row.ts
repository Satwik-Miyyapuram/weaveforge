/**
 * Whether the Scanlines switch is offered. Scanlines paint whenever the CRT
 * theme is the one in use, and that can be the light theme or the dark theme,
 * so the switch shows when either choice is CRT.
 */
export function showsScanlinesRow(lightTheme: string, darkTheme: string): boolean {
  return lightTheme === "crt" || darkTheme === "crt";
}
