import { create } from "zustand";

// The editor is the one place that knows the page is empty as the User sees it.
const useReadMindState = create<{ mindId: string | null; empty: boolean }>(() => ({
  mindId: null,
  empty: false,
}));

export const publishReadMindEmpty = (mindId: string, empty: boolean) =>
  useReadMindState.setState({ mindId, empty });

export const forgetReadMind = (mindId: string) => {
  if (useReadMindState.getState().mindId === mindId) {
    useReadMindState.setState({ mindId: null, empty: false });
  }
};
