import { Fragment, jsxDEV as element, type JSXSource } from "react/jsx-dev-runtime";
import type { ElementType, Key } from "react";
import { translateProps } from "./props";

export type { JSX } from "react";
export { Fragment };
export const jsxDEV = (type: ElementType, props: Record<string, unknown>, key: Key | undefined, isStatic: boolean, source?: JSXSource, self?: unknown) =>
  element(type, translateProps(type, props), key, isStatic, source, self);
