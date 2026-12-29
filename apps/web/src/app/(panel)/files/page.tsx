"use client";

import { SitePage } from "@/components/domain/DomainPicker";
import { FileManager } from "@/components/features/FileManager";

export default function FilesPage() {
  return <SitePage title="Dosyalar">{(domain) => <FileManager domainId={domain.id} rootLabel={domain.domain_name} />}</SitePage>;
}
