/** Which of a Note's comments go into its Word file, and the Note's own choice about them (#328). */
import type * as Y from "yjs";
import { INCARNAMIND } from "../../shared/checkComments";
import type { CommentMessage, MindComment } from "../api";

const INCLUDED = "myCommentsInWord";

/** The Note's own choice to put the User's comments in its Word file; off until they ask. */
export const myCommentsIncluded = (settings: Y.Map<unknown>): boolean =>
  settings.get(INCLUDED) === true;

export function setMyCommentsIncluded(settings: Y.Map<unknown>, on: boolean): void {
  if (on) settings.set(INCLUDED, true);
  else if (settings.has(INCLUDED)) settings.delete(INCLUDED);
}

/** The User left that choice with one Note: a copy of it starts without. */
export const MY_COMMENTS_KEY = INCLUDED;

// Only messages made here: an imported message keeps the file's own place, author and date, even
// when the file names no author, and is never the User's.
const users = (message: CommentMessage) => message.word === undefined && message.author === null;
/** The User's, or the assistant's reply written for them. */
const madeHere = (message: CommentMessage) =>
  message.word === undefined && (message.author === null || message.author === INCARNAMIND);
const messagesOf = (roots: readonly MindComment[]) =>
  roots.flatMap((root) => [root, ...root.replies]);

export interface WordComments {
  written: MindComment[];
  /** The User's own comments and replies in the Note. */
  mine: number;
  /** Of `mine`, those that go only when the User asks. */
  optional: number;
  /** Comments and replies that came with the Word file. */
  fromFile: number;
}

/**
 * What a Word file of a Note with these comments holds. In the User's own Note their remarks are
 * working notes and stay out, but a reply to someone else's comment goes: it answers them. Someone
 * else's file gets neither.
 */
export function commentsForWord(
  comments: readonly MindComment[],
  { someoneElses, include }: { someoneElses: boolean; include: boolean },
): WordComments {
  const theirs = comments.filter((root) => !madeHere(root));
  const kept = someoneElses
    ? theirs.map((root) => ({ ...root, replies: root.replies.filter((each) => !madeHere(each)) }))
    : theirs;
  const mine = messagesOf(comments).filter(users).length;
  return {
    written: include ? [...comments] : kept,
    mine,
    optional: mine - messagesOf(kept).filter(users).length,
    fromFile: messagesOf(comments).filter((message) => message.word !== undefined).length,
  };
}
