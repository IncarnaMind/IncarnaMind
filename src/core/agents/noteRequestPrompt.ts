import type { WriteupPlan } from "../meetings/writeupTemplates";

/** A Note's meeting as a request from it tells the agent, while recording/paused or once stopped (#3762, #3156). */
export interface OwnAiLiveMeeting {
  /** Its Transcript's name, once it has its first line. */
  transcript: string | null;
  /** Its Transcript's documentId, once it has its first line. */
  documentId?: string | null;
  /** True once Stop ended the recording: the Transcript is complete and read whole for notes. */
  stopped?: boolean;
  /** `"memo"` for a Voice memo; omitted or `"meeting"` for a Meeting. */
  kind?: "meeting" | "memo";
  /** Nobody in its Transcript is “Me”, as in a room, so nobody in it is known to be the User (#3602). */
  noMe?: boolean;
  /** Optional Meeting template plan when writing notes with a template (#4270). */
  template?: WriteupPlan | null;
  /**
   * When set on a stopped meeting or voice memo, the complete Transcript JSON as data so Turn 1
   * is not spent reading its file (#4213, #4392).
   */
  preloadedTranscript?: string;
  /**
   * The speech being transcribed now, as the window shows it, oldest first: in no Passage yet, so
   * it can be read but not cited. `startMs` is its time in the meeting; `speaker` as a line's
   * ("Me", "Them", "Speaker ?").
   */
  unconfirmed: readonly { startMs: number; text: string; speaker: string | null }[];
}

export const withMeetingTemplate = (
  meeting: OwnAiLiveMeeting | null,
  template: WriteupPlan | null | undefined,
): OwnAiLiveMeeting | null =>
  meeting?.stopped && meeting.kind !== "memo" && template ? { ...meeting, template } : meeting;

/**
 * Cheap trigger deciding whether a Note-conversation request asks for a whole-Note check (#4213,
 * #4036). By default (`allowRecheck` off), recheck words ("again", "重新") are excluded because
 * turn-1 preloading draws only waiting sentences; callers that only need to recognise a whole-Note
 * Check request pass `{ allowRecheck: true }`.
 */
export function looksLikeWholeNoteCheck(
  request: string,
  options?: { readonly allowRecheck?: boolean },
): boolean {
  const allowRecheck = options?.allowRecheck === true;
  const trimmed = request.trim();
  if (trimmed === "" || trimmed.length > 260) return false;
  const enEdit =
    /\b(fix|rewrite|edit|update|change|add|write|summarize|summarise|draft|append|delete|remove|correct|revise|translate)\b/i;
  const enRecheck = /\b(re[\s-]?check|re[\s-]?verify|again|once\s+more|anew)\b/i;
  const enNonFact =
    /\b(don'?t|do\s+not|not|never|skip|avoid|why|typos?|spelling|grammar|punctuation|tone|style|wording|phrasing|only\s+(?:the\s+)?(?:first|second|third|last|\d+\w*)\s+(?:paragraph|sentence|line|section)|(?:first|second|third|last|\d+\w*)\s+(?:paragraph|sentence|line|section))\b/i;
  const enCheck =
    /^(?:please\s+)?(?:check|verify|fact[\s-]?check)\b.*\b(?:(?:this|the|my|our)\s+(?:note|draft)|(?:summary|claims?|citations?|sentences?)\s+(?:in\s+)?this\s+note|this\s+(?:summary|draft))\b/i;
  if (
    enCheck.test(trimmed) &&
    !enEdit.test(trimmed) &&
    (allowRecheck || !enRecheck.test(trimmed)) &&
    !enNonFact.test(trimmed)
  ) {
    return true;
  }
  const zhEdit = /(?:修改|重写|改写|编辑|添加|写入|撰写|总结|删除|更新|修正|补充|翻译)/;
  const zhRecheck = /(?:重新|再次|再核对|再检查|再校验|再查验|再验|重查|重核)/;
  const zhNonFact =
    /(?:不要|别|不用|无需|跳过|为什么|为何|错别字|语病|语法|标点|语气|文风|第[一二三四五六七八九十\d]+[段句行节]|只核对|只检查|仅核对|仅检查|上传的)/;
  const zhCheck = /(?:核对|检查|校验|查验).*(?:这篇笔记|本笔记|当前笔记|此笔记)/;
  if (
    zhCheck.test(trimmed) &&
    !zhEdit.test(trimmed) &&
    (allowRecheck || !zhRecheck.test(trimmed)) &&
    !zhNonFact.test(trimmed)
  ) {
    return true;
  }
  return false;
}

/** The Note's chosen Search scope, as a conversation request tells the AI what is in scope (#4275). */
export interface AgentNoteSearchScope {
  folders: readonly { id: string; name: string }[];
  documents: readonly { id: string; name: string }[];
  /** True when the stored scope also reaches readable Documents not named above. */
  includesMore?: true;
  /** True when a meeting Note's Search scope includes live Documents that aren't available here (#4292). */
  narrowed?: true;
}
