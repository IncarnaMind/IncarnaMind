/** Whether a click is a multi-click's second or later one; a key's press is 0, a first click 1. */
export const repeatedClick = ({ detail }: { detail: number }): boolean => detail > 1;
