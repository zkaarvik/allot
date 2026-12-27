/** How far ahead money can be assigned (product plan §4.2): each month up to it is stored for every category. */
import { addMonths, type Month, monthLabel } from "./months";

const MONTHS_AHEAD = 12;

/** The last month money can be assigned in. */
export const lastAssignable = (thisMonth: Month): Month => addMonths(thisMonth, MONTHS_AHEAD);

/**
 * Whether a month's assigned amount can go from `before` to `after`. Past the limit, what's there already (assigned
 * before there was a limit, or imported) can only be brought closer to zero.
 */
export function canAssign(month: Month, thisMonth: Month, before: number, after: number): boolean {
  return month <= lastAssignable(thisMonth) || after === before || closerToZero(before, after);
}

export const closerToZero = (before: number, after: number): boolean =>
  before > 0 ? after >= 0 && after < before : after <= 0 && after > before;

/** Why it can't, for people to read. */
export const assignLimitText = (thisMonth: Month): string =>
  `Money can be assigned up to a year ahead, to ${monthLabel(lastAssignable(thisMonth))}.`;
