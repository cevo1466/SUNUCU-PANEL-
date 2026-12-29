import { Fragment, jsx as element, jsxs as elements } from "react/jsx-runtime";
import type { ElementType, Key } from "react";
import { translateProps } from "./props";

export type { JSX } from "react";
export { Fragment };
export const jsx = (type: ElementType, props: Record<string, unknown>, key?: Key) => element(type, translateProps(type, props), key);
export function jsxs(type: ElementType, props: Record<string, unknown>, key?: Key) {
  const next = translateProps(type, props);
  // Cümlenin sırası değiştiyse çocuklar artık sabit dizi değildir; React'in anahtar uyarısı istenmez.
  return elements(type, next, key);
}
