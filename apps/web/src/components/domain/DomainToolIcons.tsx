"use client";

import type { ReactNode } from "react";

export type DomainToolIconName =
  | "connect"
  | "files"
  | "databases"
  | "ftp"
  | "backups"
  | "wordpress"
  | "runtime"
  | "logs"
  | "cron"
  | "web"
  | "redis"
  | "dns"
  | "ssl"
  | "diagnosis"
  | "access"
  | "mail"
  | "mailrules"
  | "mailroute"
  | "mailtrace"
  | "mailimport"
  | "nginx"
  | "iis"
  | "webconfig"
  | "mssql"
  | "apps"
  | "stats";

/**
 * Studio-Panel-Onizleme.html referansındaki 28×28 dolu çok tonlu vektör simge dili.
 * Karo içinde 26px, sağ hızlı kısayol listesinde 18px olarak kullanılır.
 */
export function DomainToolIcon({ name, size = 26 }: { name: DomainToolIconName; size?: number }): ReactNode {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 28 28",
    "aria-hidden": true as const,
  };

  switch (name) {
    case "connect":
      return (
        <svg {...props}>
          <path fill="#839297" d="M8 2h2v9H8zm10 0h2v9h-2zm-6 15h4v10h-4z" />
          <path fill="#6cb711" d="M4 9h20v7q0 7-10 7T4 16Z" />
          <path fill="#9dda31" d="M2 8h24v5H2z" />
        </svg>
      );
    case "files":
    case "mailimport":
      return (
        <svg {...props}>
          <path fill="#209bd4" d="M1 4h9l3 3h13v17H1z" />
          <path fill="#cef3ff" d="M3 9h22v8H3z" />
          <path fill="#35baf1" d="M2 12h25l-2 13H1z" />
        </svg>
      );
    case "databases":
      return (
        <svg {...props}>
          <path fill="#8972d9" d="M4 7h20v14c0 7-20 7-20 0Z" />
          <ellipse fill="#b09cf9" cx="14" cy="7" rx="10" ry="4" />
          <path fill="none" stroke="#efeaff" strokeWidth="1.4" d="M4 13c0 6 20 6 20 0M4 18c0 6 20 6 20 0" />
        </svg>
      );
    case "mssql":
      return (
        <svg {...props}>
          <path fill="#c44451" d="M4 7h20v14c0 7-20 7-20 0Z" />
          <ellipse fill="#f07884" cx="14" cy="7" rx="10" ry="4" />
          <path fill="none" stroke="#ffecef" strokeWidth="1.4" d="M4 13c0 6 20 6 20 0M4 18c0 6 20 6 20 0" />
        </svg>
      );
    case "web":
      return (
        <svg {...props}>
          <path fill="#657b94" d="M12 16h4v8h5v2H7v-2h5z" />
          <rect x="2" y="4" width="24" height="17" rx="2" fill="#8494a7" />
          <path fill="#b6a3f4" d="M4 6h20v12H4Z" />
          <path fill="#ffffff4d" d="M4 6h17L4 15Z" />
        </svg>
      );
    case "ftp":
      return (
        <svg {...props}>
          <rect x="2" y="4" width="24" height="20" rx="2.5" fill="#4f83a8" />
          <path fill="#dff3ff" d="M4 9h20v13H4Z" />
          <path fill="#209bd4" d="M10.5 11.5 7 15h2.2v5h2.6v-5H14z" />
          <path fill="#45a135" d="M17.5 20 21 16.5h-2.2v-5h-2.6v5H14z" />
        </svg>
      );
    case "nginx":
      return (
        <svg {...props}>
          <path fill="#2e8b47" d="M14 2 25 8v12l-11 6-11-6V8Z" />
          <path fill="#45b563" d="M14 4.2 23 9.2v9.6L14 23.8 5 18.8V9.2Z" />
          <path fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" d="M10 18.5v-9l8 9v-9" />
        </svg>
      );
    case "access":
      return (
        <svg {...props}>
          <circle cx="11.5" cy="9" r="4.5" fill="#4c88c4" />
          <path fill="#7fb5e8" d="M3 22.5c1-4.8 4.4-7.2 8.5-7.2s7.5 2.4 8.5 7.2H3Z" />
          <circle cx="20.5" cy="14" r="4.5" fill="#f19334" />
          <path fill="#ffffff" d="M19.7 11.8h1.6v4.4h-1.6zM18.3 13.2h4.4v1.6h-4.4z" />
        </svg>
      );
    case "iis":
      return (
        <svg {...props}>
          <path fill="#657b94" d="M12 16h4v8h5v2H7v-2h5z" />
          <rect x="2" y="4" width="24" height="17" rx="2" fill="#2d7bb6" />
          <path fill="#7ecdf4" d="M4 6h20v12H4Z" />
          <path fill="#ffffff55" d="M4 6h17L4 15Z" />
          <circle cx="20.5" cy="14.5" r="2.2" fill="#5cb531" />
        </svg>
      );
    case "webconfig":
      return (
        <svg {...props}>
          <path fill="#7c66d4" d="M5 2h13l6 6v18H5z" />
          <path fill="#cbc0f7" d="M17 2v7h7z" />
          <path fill="none" stroke="#ffffff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" d="m11 13-3 3 3 3m6-6 3 3-3 3" />
        </svg>
      );
    case "backups":
      return (
        <svg {...props}>
          <path fill="#c1cddd" d="M6 3h16l4 15H2Z" />
          <path fill="#8299ac" d="M2 18h24v7H2z" />
          <circle cx="21" cy="21.5" r="1.6" fill="#b5ef56" />
          <path fill="none" stroke="#427d9f" strokeWidth="2" d="M10 7a5 5 0 1 0 7-1M9 4v5h5" />
        </svg>
      );
    case "wordpress":
      return (
        <svg {...props}>
          <circle cx="14" cy="14" r="13" fill="#348cb5" />
          <circle cx="14" cy="14" r="10.5" fill="none" stroke="white" />
          <text x="4.5" y="20" fill="white" fontFamily="Georgia, serif" fontSize="19">W</text>
        </svg>
      );
    case "runtime":
      return (
        <svg {...props}>
          <ellipse cx="14" cy="14" rx="13" ry="9" fill="#9bace4" />
          <ellipse cx="14" cy="14" rx="11" ry="7" fill="#eaedfc" />
          <text x="4.5" y="17" fontFamily="Arial, sans-serif" fontStyle="italic" fontWeight="bold" fontSize="10" fill="#273977">php</text>
        </svg>
      );
    case "logs":
    case "mailtrace":
      return (
        <svg {...props}>
          <path fill="#57c4ed" d="M5 2h13l6 6v18H5z" />
          <path fill="#b4eeff" d="M17 2v7h7z" />
          <path stroke="white" strokeWidth="1.5" d="M9 12h11M9 16h11M9 20h8" />
        </svg>
      );
    case "cron":
      return (
        <svg {...props}>
          <circle cx="14" cy="14" r="12" fill="#9c8bd6" />
          <circle cx="14" cy="14" r="10" fill="#eeeafa" />
          <path d="M14 6v9l-5 4" strokeWidth="2.4" fill="none" stroke="#483c7e" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "redis":
      return (
        <svg {...props}>
          <path fill="#e2443d" d="M1 18l13-5 13 5v3l-13 5-13-5ZM1 13l13-5 13 5v3l-13 5L1 16Z" />
          <path fill="#ff7262" d="M1 9l13-6 13 6-13 6z" />
          <path fill="white" d="m9 9 5-3 5 3-5 2z" />
        </svg>
      );
    case "dns":
    case "mailroute":
      return (
        <svg {...props}>
          <circle fill="#52b4d5" cx="14" cy="14" r="12" />
          <g stroke="white" fill="none" strokeWidth="1.1">
            <ellipse cx="14" cy="14" rx="6" ry="12" />
            <path d="M2 14h24M5 7q9 4 18 0M5 21q9-4 18 0" />
          </g>
        </svg>
      );
    case "ssl":
      return (
        <svg {...props}>
          <path d="M7 14V9a7 7 0 0 1 14 0v5" fill="none" strokeWidth="3.5" stroke="#8195a6" />
          <rect x="3" y="11" width="22" height="15" rx="3" fill="#f8b52b" />
          <path fill="#986029" d="M13 18h2v5h-2z" />
          <circle fill="#986029" cx="14" cy="17" r="2.2" />
        </svg>
      );
    case "diagnosis":
      return (
        <svg {...props}>
          <path fill="#169977" d="M14 1 25 5v9q-1 8-11 13Q4 22 3 14V5Z" />
          <path fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M5 14h5l2-5 4 10 2-5h5" />
        </svg>
      );
    case "mail":
    case "mailrules":
      return (
        <svg {...props}>
          <rect x="1" y="5" rx="2" width="26" height="18" fill="#f7958f" />
          <path fill="#d75851" d="M1 8l13 11L27 8V5H1Z" />
          <path fill="#ffb8af" d="M1 5l13 11L27 5Z" />
        </svg>
      );
    case "apps":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="10" height="10" rx="2" fill="#35baf1" />
          <rect x="15" y="3" width="10" height="10" rx="2" fill="#6cb711" />
          <rect x="3" y="15" width="10" height="10" rx="2" fill="#fca94e" />
          <rect x="15" y="15" width="10" height="10" rx="2" fill="#8972d9" />
        </svg>
      );
    case "stats":
      return (
        <svg {...props}>
          <path fill="#84c444" d="M3 14h6v11H3z" />
          <path fill="#fca94e" d="M11 8h6v17h-6z" />
          <path fill="#54adce" d="M19 3h6v22h-6z" />
        </svg>
      );
  }
}
