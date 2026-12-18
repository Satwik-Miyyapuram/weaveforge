let next = 0;

/** A fresh `page-<n>` chunk id, unique across the test run and rising with each call. */
export function testChunkId(): string {
  next += 1;
  return `page-${next}`;
}
