// Details view columns (이름, 크기, 유형, 수정 날짜), sized like Windows Explorer: each divider sits on
// the right edge of a column and changes that column only. The columns to its right move with it, and
// when the row gets wider than the pane, the list scrolls sideways.
//
// 이름 has no width of its own until the user sizes a column (`name: null`): it fills the room the
// other three leave, as before. The first drag or fit freezes it at the width it was shown at, so
// widening another column pushes the rest instead of squeezing 이름.

export type ColumnKey = 'name' | 'size' | 'type' | 'date';

export interface ColWidths {
  name: number | null;
  size: number;
  type: number;
  date: number;
}

/** Narrowest a fixed column can be, and the name column's `min-width` in explorer.css. */
export const COLUMN_MIN = 40;
export const NAME_MIN = 120;
/** What a details row adds around its columns: 12px + 10px padding and 2px + 2px margin (explorer.css). */
export const ROW_CHROME = 26;

const minOf = (column: ColumnKey) => (column === 'name' ? NAME_MIN : COLUMN_MIN);

function frozen(start: ColWidths, shownName: number): ColWidths {
  return { ...start, name: start.name ?? Math.max(NAME_MIN, Math.round(shownName)) };
}

/** Widths after the divider on the right edge of `column` was dragged `distance` pixels (positive =
 *  to the right) from `start`. Only that column changes, so the divider stays under the pointer.
 *  `shownName` is the width 이름 is shown at, used when it has none of its own yet. */
export function resizeColumn(start: ColWidths, column: ColumnKey, distance: number, shownName: number): ColWidths {
  const next = frozen(start, shownName);
  next[column] = Math.max(minOf(column), Math.round((next[column] as number) + distance));
  return next;
}

/** Widths after `column` was fitted to `needed` pixels: its widest cell or header, padding included. */
export function fitColumn(start: ColWidths, column: ColumnKey, needed: number, shownName: number): ColWidths {
  const next = frozen(start, shownName);
  next[column] = Math.max(minOf(column), Math.ceil(needed));
  return next;
}

/** Narrowest the row can be: the list scrolls sideways when the pane is narrower than this. */
export function rowWidth(widths: ColWidths): number {
  return (widths.name ?? NAME_MIN) + widths.size + widths.type + widths.date + ROW_CHROME;
}
