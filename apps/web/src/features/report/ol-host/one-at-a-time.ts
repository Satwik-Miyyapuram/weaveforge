// Runs async jobs one after another: each starts once the one before has
// settled, whether it succeeded or failed.
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = last.then(job)
    last = run.catch(() => {})
    return run
  }
}
