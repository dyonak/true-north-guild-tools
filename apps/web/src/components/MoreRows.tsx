"use client";

import { Children, useState, type ReactNode } from "react";

/** A table body that shows its first rows, with a button for the rest. */
export function MoreRows({ children, limit, columns, noun }: { children: ReactNode; limit: number; columns: number; noun: string }) {
  const [all, setAll] = useState(false);
  const rows = Children.toArray(children);
  return (
    <tbody>
      {all ? rows : rows.slice(0, limit)}
      {rows.length > limit ? (
        <tr>
          <td colSpan={columns}>
            <button type="button" className="link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? `Show the last ${limit}` : `View all ${rows.length} ${noun}`}
            </button>
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}
