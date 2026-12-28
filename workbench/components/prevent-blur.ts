import type { MouseEvent } from "react";

/**
 * Prevent toolbar / chrome button clicks from stealing focus away from
 * the editor's hidden IME textarea so active composition never drops.
 */
export function preventBlur(e: MouseEvent): void {
  e.preventDefault();
}
