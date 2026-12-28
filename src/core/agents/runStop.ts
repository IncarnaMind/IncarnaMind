/** The reason a run is stopped with when the User pressed Stop. */
export const USER_STOP = Symbol("User stopped the conversation");
/** The reason a run is stopped with when its Note was deleted. */
export const NOTE_DELETED_STOP = Symbol("The Note was deleted");

/**
 * A run's Stop (#4144). Only the User's own Stop may let the program end its turn gracefully; any
 * other, as its Note leaving the program's reach, ends it at once, also when it comes while the
 * User's Stop is still letting the turn end.
 */
export class RunStop extends AbortController {
  readonly #user = new AbortController();
  readonly #hard = new AbortController();

  override abort(reason?: unknown): void {
    if (reason === USER_STOP) this.#user.abort();
    else this.#hard.abort(reason);
    super.abort(reason);
  }

  /** What the program is given to tell the two apart. */
  get stops(): { stopSignal: AbortSignal; hardStop: AbortSignal } {
    return { stopSignal: this.#user.signal, hardStop: this.#hard.signal };
  }
}
