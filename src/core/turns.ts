/** Runs `run` once what waits under `key` before it has settled, whether it succeeded or not. */
export function inTurn<T>(turns: Map<string, Promise<void>>, key: string, run: () => Promise<T>) {
  const turn = (turns.get(key) ?? Promise.resolve()).then(run);
  const tail = turn.then(
    () => undefined,
    () => undefined,
  );
  turns.set(key, tail);
  void tail.then(() => {
    if (turns.get(key) === tail) turns.delete(key);
  });
  return turn;
}
