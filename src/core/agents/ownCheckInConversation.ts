/** Where a Note's Check asked, on a program with no background Check (#4343). */
export interface OwnCheckInConversation {
  /** The Note's conversation the Check asked in. */
  conversationId?: string;
  /** Its request waits behind one running in that conversation; it is told again once it starts. */
  queued?: true;
}
