/**
 * The card of a marked formula's cell (#4972): what is wrong with it, as its row in the check card
 * says, and what the sentences' cards offer. No Document is involved, so it has no quote and no
 * source, and nothing here changes the file.
 */
import { type CSSProperties, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FormulaResult } from "../../../shared/formulaResults";
import { setClaimFocus, setOpenClaim, useChecks } from "../checks";
import { ClaimMarkIcon } from "../components/icons";
import { CardButtons } from "../editor/ClaimCardActions";
import { claimCardPlace } from "../editor/claimCardPlace";
import { FileCardContext, fileCardActions, NEXT_RESULT } from "../editor/fileCardContext";
import { Popover } from "../editor/Popover";
import { useT } from "../i18n";

export function FormulaCellCard({
  tab,
  result,
  box,
}: {
  tab: string;
  result: FormulaResult;
  /** Where its cell shows. */
  box: CSSProperties;
}) {
  const t = useT();
  const card = useContext(FileCardContext);
  const [cell, setCell] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const { checkId, state, text } = result;
  const focused = useChecks((store) => store.focusClaim[tab] === checkId);
  const firstAction = useMemo(
    () => ({
      current: {
        focus: () => {
          const buttons = root.current;
          const next = buttons?.querySelector<HTMLElement>(`[data-testid="${NEXT_RESULT}"]`);
          (next ?? buttons?.querySelector("button"))?.focus();
          setClaimFocus(tab, null);
        },
      },
    }),
    [tab],
  );
  // Asked for from the keyboard while it is open already: the popover only takes the focus as it shows.
  useEffect(() => {
    if (focused && root.current?.checkVisibility()) firstAction.current.focus();
  }, [focused, firstAction]);
  const mark = state === "contradicted" ? "contradicted" : "unsupported";
  return (
    <>
      <div ref={setCell} className="absolute" style={box} />
      {cell &&
        createPortal(
          <Popover
            anchor={cell}
            placement="bottom-end"
            middleware={() => claimCardPlace(cell)}
            onDismiss={() => setOpenClaim(tab, null)}
            initialFocus={focused ? firstAction : undefined}
            aria-label={text}
            data-testid="claim-card"
            data-check={mark}
          >
            <div ref={root} className={`citation-card citation-card--${mark} claim-card`}>
              <div className="claim-card-top">
                <p className="citation-badge">
                  <span className="claim-badge-mark" data-check={mark}>
                    <ClaimMarkIcon state={mark} className="citation-badge-icon" />
                  </span>
                  <span data-testid="claim-place" className="file-check-place">
                    {card?.placeOf(checkId)}
                  </span>
                </p>
                <p data-testid="claim-formula" className="claim-card-problem">
                  {text}
                </p>
              </div>
              {card && (
                <div className="citation-card-actions">
                  <CardButtons buttons={fileCardActions(card, checkId, t)} />
                </div>
              )}
            </div>
          </Popover>,
          window.document.body,
        )}
    </>
  );
}
