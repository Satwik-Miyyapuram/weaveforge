/** 0.9.12 Home subtitle: "Good afternoon, Ada · Wednesday 9 December". */
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function homeGreeting(now: Date, fullName: string | undefined, short = false): string {
  const h = now.getHours();
  const part = h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "afternoon" : "evening";
  const first = fullName?.trim().split(/\s+/)[0];
  const cut = (s: string) => (short ? s.slice(0, 3) : s);
  const date = `${cut(DAYS[now.getDay()]!)} ${now.getDate()} ${cut(MONTHS[now.getMonth()]!)}`;
  return `Good ${part}${first ? `, ${first}` : ""} · ${date}`;
}
