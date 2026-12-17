import type { DataFlowId, DataKind, ExternalService } from "./api";

/** Data leaving this computer: what one flow sends to one service. */
export interface DataFlow {
  id: DataFlowId;
  service: ExternalService;
  /** Everything the flow sends to the service. */
  sends: DataKind[];
}

/** The core is waiting for the User to accept or decline a data flow. Nothing is sent until they do. */
export interface ConsentRequest {
  requestId: string;
  flow: DataFlow;
  /** What the User hasn't accepted yet: everything the first time, only the new kinds when a flow starts sending more. */
  newKinds: DataKind[];
}

export interface DataFlowStatus {
  flow: DataFlow;
  /** "not-asked" also covers a flow that started sending a new kind of data since the User accepted it. */
  consent: "accepted" | "declined" | "not-asked";
  /**
   * When the User decided, ISO 8601, UTC. Null when never asked; set with
   * "not-asked" when they allowed the flow before it started sending more.
   */
  decidedAt: string | null;
  /**
   * Allowed when the User chose the service, where a line said what goes to
   * it (ADR-0022), rather than in a dialog or in Settings › Privacy.
   */
  chosen: boolean;
  /**
   * The flow goes to the service with no decision of its own: another flow the User allowed
   * already sends the same there (#3118). `decidedAt` is then when it first did; null: not yet.
   */
  byDefault?: true;
  /** What the flow sends now that the User's acceptance didn't cover, when it has grown since. */
  added?: DataKind[];
  /** The User took their decision back in Settings › Privacy and hasn't decided since (#4292). */
  takenBack?: true;
}

/** A registered external data flow, for the Privacy page: what it sends, and where. */
export interface RegisteredDataFlow {
  id: DataFlowId;
  /** Everything the flow sends. */
  sends: DataKind[];
  /**
   * The flow to each service it currently goes to and each service the User
   * has decided on, with that decision. Empty when nothing is sent on it now,
   * e.g. chat with a model on this computer.
   */
  services: DataFlowStatus[];
}
