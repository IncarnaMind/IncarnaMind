// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.

/**
 * Responsive column templates for the Made by AI list table.
 * Wide:   Name | Kind | Program & model | Conversation | When | Actions
 * Narrow: Name (with quiet subtitle for kind/program/conversation) | When | Actions
 */
export const ARTIFACTS_TABLE_GRID_CLASS =
  "grid grid-cols-[minmax(0,1.65fr)_minmax(5.5rem,7.5rem)_minmax(8rem,12.5rem)_minmax(7rem,11.5rem)_minmax(6.5rem,8.5rem)_2.25rem] @max-[48rem]/artifacts-list:grid-cols-[minmax(0,1fr)_auto_2rem]";

export const ARTIFACTS_TABLE_WIDE_ONLY_CLASS = "@max-[48rem]/artifacts-list:hidden";

export const ARTIFACTS_TABLE_NARROW_ONLY_CLASS = "hidden @max-[48rem]/artifacts-list:flex";
