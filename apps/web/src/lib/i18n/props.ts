import { isValidElement, type ReactNode } from "react";
import { lang, MARK, translate } from "./index";

/** Kullanıcıya görünen metin taşıyan özellikler; ötekilere (className, id, value…) dokunulmaz. */
const TEXT_PROPS = [
  "title", "aria-label", "placeholder", "alt", "label", "hint", "text", "note", "description", "error", "breadcrumb", "confirmLabel", "busyText", "emptyText", "caption", "valueText", "aria-valuetext", "data-label", "sub", "heading",
] as const;
const RAW = new Set<unknown>(["script", "style", "pre", "code", "textarea"]);

/** "Bu işlem <b>ornek.com</b> için geri alınamaz." tek cümle olarak aranır; bulunursa öğeler İngilizcedeki yerine konur. */
function sentence(children: ReactNode[]): ReactNode[] | null {
  if (!children.some((child) => typeof child === "string" && /\p{L}/u.test(child))) return null;
  const parts = children.filter((child) => child !== null && child !== undefined && typeof child !== "boolean");
  if (parts.length < 2 || parts.some((child) => Array.isArray(child))) return null;
  const held: ReactNode[] = [];
  const joined = parts.map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : `${MARK}${held.push(child) - 1}${MARK}`)).join("");
  const out = translate(joined, false);
  if (out === joined) return null;
  return out.split(MARK).map((piece, index) => (index % 2 ? held[Number(piece)] : piece)).filter((piece) => piece !== "");
}

function childrenOf(children: ReactNode): ReactNode {
  if (typeof children === "string") return translate(children);
  if (!Array.isArray(children)) return children;
  return sentence(children) ?? children.map((child: ReactNode) => (typeof child === "string" ? translate(child) : child));
}

export function translateProps(type: unknown, props: Record<string, unknown>): Record<string, unknown> {
  if (lang() === "tr" || !props || props.translate === "no" || RAW.has(type)) return props;
  let next: Record<string, unknown> | null = null;
  const put = (key: string, value: unknown) => {
    if (value !== props[key]) (next ??= { ...props })[key] = value;
  };
  for (const key of TEXT_PROPS) if (typeof props[key] === "string") put(key, translate(props[key]));
  if (props.children !== undefined && !isValidElement(props.children)) put("children", childrenOf(props.children as ReactNode));
  return next ?? props;
}
