import { useEffect, useRef } from "react";

/** Goes on to `connect` once for each sign-in to Claude Code that ends well, when it `can`. */
export function useSignedInHandoff(signedIn: boolean, can: boolean, connect: () => void): void {
  const handedOff = useRef(false);
  useEffect(() => {
    if (!signedIn) handedOff.current = false;
    else if (can && !handedOff.current) {
      handedOff.current = true;
      connect();
    }
  }, [signedIn, can, connect]);
}
