import type { AgentToolName } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";

/** What the working line says of each IncarnaMind Tool while it runs, with `{summary}` where named. */
export const AGENT_DOING: Record<AgentToolName, MessageKey> = {
  search: "noteAsk.doing.search",
  read_passages: "noteAsk.doing.read_passages",
  cite: "noteAsk.doing.cite",
  check_citations: "noteAsk.doing.cite",
  show_citation: "noteAsk.doing.show_citation",
  list_sorting: "noteAsk.doing.list_sorting",
  propose_sorting: "noteAsk.doing.propose_sorting",
  list_minds: "noteAsk.doing.list_minds",
  read_mind: "noteAsk.doing.read_mind",
  ask: "noteAsk.doing.search.any",
  propose_changes: "noteAsk.doing.propose_changes",
  start_writing: "noteAsk.doing.propose_changes",
  create_mind: "noteAsk.doing.create_mind",
  check_mind: "noteAsk.doing.check_mind",
  check_this_note: "noteAsk.doing.check_mind",
  check_mind_yourself: "noteAsk.doing.check_mind",
  report_check: "noteAsk.doing.report_check",
  calculate: "noteAsk.doing.run_analysis",
  run_analysis: "noteAsk.doing.run_analysis",
  publish_canvas: "noteAsk.doing.publish_canvas",
  read_canvas: "noteAsk.doing.read_canvas",
  update_canvas: "noteAsk.doing.publish_canvas",
  read_request: "noteAsk.doing.read_request",
  hand_over_file: "noteAsk.doing.hand_over_file",
  save_as_word: "noteAsk.doing.save_as_word",
  read_deck: "noteAsk.doing.read_deck",
  propose_deck_changes: "noteAsk.doing.propose_deck_changes",
};

/** What the working line says of a call as it starts, before it names what it reads or writes. */
export const AGENT_STARTED: Partial<Record<AgentToolName, MessageKey>> = {
  read_mind: "noteAsk.doing.read_mind.any",
  search: "noteAsk.doing.search.any",
  read_passages: "noteAsk.doing.read_passages.any",
  propose_changes: "noteAsk.doing.propose_changes.any",
  start_writing: "noteAsk.doing.propose_changes.any",
  create_mind: "noteAsk.doing.create_mind.any",
  save_as_word: "noteAsk.doing.save_as_word.any",
  hand_over_file: "noteAsk.doing.hand_over_file.any",
};

/** What the conversation step list says of each IncarnaMind Tool once it is done. */
export const AGENT_DID: Record<AgentToolName, MessageKey> = {
  search: "noteAsk.did.search",
  read_passages: "noteAsk.did.read_passages",
  cite: "noteAsk.did.cite",
  check_citations: "noteAsk.did.cite",
  show_citation: "noteAsk.did.show_citation",
  list_sorting: "noteAsk.did.list_sorting",
  propose_sorting: "noteAsk.did.propose_sorting",
  list_minds: "noteAsk.did.list_minds",
  read_mind: "noteAsk.did.read_mind",
  ask: "noteAsk.did.ask",
  propose_changes: "noteAsk.did.propose_changes",
  start_writing: "noteAsk.did.propose_changes",
  create_mind: "noteAsk.did.create_mind",
  check_mind: "noteAsk.did.check_mind",
  check_this_note: "noteAsk.did.check_this_note",
  check_mind_yourself: "noteAsk.did.check_mind",
  report_check: "noteAsk.did.report_check",
  calculate: "noteAsk.did.run_analysis",
  run_analysis: "noteAsk.did.run_analysis",
  publish_canvas: "noteAsk.did.publish_canvas",
  read_canvas: "noteAsk.did.read_canvas",
  update_canvas: "noteAsk.did.publish_canvas",
  read_request: "noteAsk.did.read_request",
  hand_over_file: "noteAsk.did.hand_over_file",
  save_as_word: "noteAsk.did.save_as_word",
  read_deck: "noteAsk.did.read_deck",
  propose_deck_changes: "noteAsk.did.propose_deck_changes",
};

/** What the step list says of a done call whose name is empty, as an untitled Note's is. */
export const AGENT_DID_ANY: Partial<Record<AgentToolName, MessageKey>> = {
  read_mind: "noteAsk.did.read_mind.any",
  search: "noteAsk.did.search.any",
  read_passages: "noteColumn.readDoc.any",
  propose_changes: "noteAsk.did.propose_changes.any",
  start_writing: "noteAsk.did.propose_changes.any",
  create_mind: "noteAsk.did.create_mind.any",
  save_as_word: "noteAsk.did.save_as_word.any",
  hand_over_file: "noteAsk.did.hand_over_file.any",
};

export const AGENT_FAILED_NAMED: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages",
  read_mind: "noteColumn.failed.read_mind",
  search: "noteColumn.failed.search",
  propose_changes: "noteColumn.failed.propose_changes",
  start_writing: "noteColumn.failed.propose_changes",
  create_mind: "noteColumn.failed.create_mind",
  save_as_word: "noteColumn.failed.save_as_word",
  hand_over_file: "noteColumn.failed.hand_over_file",
};

export const AGENT_FAILED_ANY: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages.any",
  read_mind: "noteColumn.failed.read_mind.any",
  search: "noteColumn.failed.search.any",
  propose_changes: "noteColumn.failed.propose_changes.any",
  start_writing: "noteColumn.failed.propose_changes.any",
  create_mind: "noteColumn.failed.create_mind.any",
  save_as_word: "noteColumn.failed.save_as_word.any",
  hand_over_file: "noteColumn.failed.hand_over_file.any",
  calculate: "noteColumn.failed.run_analysis",
  run_analysis: "noteColumn.failed.run_analysis",
  publish_canvas: "noteColumn.failed.publish_canvas",
  update_canvas: "noteColumn.failed.publish_canvas",
  read_canvas: "noteColumn.failed.read_canvas",
  read_deck: "noteColumn.failed.read_deck",
  propose_deck_changes: "noteColumn.failed.propose_deck_changes",
};
