/** What `run` gives before the time limit or cancellation, otherwise null. */
export async function within<T>(
  run: Promise<T>,
  ms: number,
  signal?: AbortSignal,
): Promise<T | null> {
  if (signal?.aborted) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  const late = new Promise<null>((resolve) => {
    cancel = () => resolve(null);
    timer = setTimeout(cancel, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
