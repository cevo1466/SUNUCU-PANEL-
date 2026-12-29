import Link from "next/link";
import type { ComponentType, SVGProps } from "react";

export interface Tool {
  key: string;
  name: string;
  /** Gerçek veriden gelen alt satır: kayıt adedi, boyut, tarih. */
  note?: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  href: string;
}
export interface ToolSection {
  title: string;
  tools: Tool[];
}

/** Bir alan adının bütün araçları, gruplanmış ve görünür. */
export function ToolGrid({ sections }: { sections: ToolSection[] }) {
  return (
    <>
      {sections.map((section) => (
        <section className="sp-tool-section" key={section.title}>
          <h3 className="sp-tool-section-title">{section.title}</h3>
          <div className="sp-tile-grid">
            {section.tools.map((tool) => (
              <Link key={tool.key} className="sp-tile" href={tool.href}>
                <span className="sp-tile-icon" aria-hidden="true">
                  <tool.icon />
                </span>
                <span className="sp-tile-text">
                  <span className="sp-tile-name">{tool.name}</span>
                  {tool.note && <span className="sp-tile-note">{tool.note}</span>}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
