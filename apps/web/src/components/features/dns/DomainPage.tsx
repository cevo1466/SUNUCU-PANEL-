"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import type { Domain } from "@/lib/api";
import { SitePage } from "@/components/domain/DomainPicker";

/** DNS alt sayfalarının kabuğu. */
export function DnsDomainPage({ title, children }: { title: string; children: (domain: Domain) => ReactNode }) {
  return <SitePage title={title} breadcrumb={<><Link href="/dns">DNS</Link><ChevronRightIcon aria-hidden="true" /><span>{title}</span></>}>{children}</SitePage>;
}
