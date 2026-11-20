/**
 * Which mounted ink view the page keys and Space pan belong to: the one last
 * pressed or focused, else the one mounted last. Views claim on mount and on
 * press/focus, and release on unmount, so the keys fall back to the view
 * claimed before.
 */
const order: object[] = [];

export function claimInkNav(view: object): void {
  releaseInkNav(view);
  order.push(view);
}

export function releaseInkNav(view: object): void {
  const at = order.indexOf(view);
  if (at >= 0) order.splice(at, 1);
}

export function ownsInkNav(view: object): boolean {
  return order[order.length - 1] === view;
}
