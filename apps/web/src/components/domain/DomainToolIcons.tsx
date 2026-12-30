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
 * Alan adı detay sayfasındaki araç karoları ve sağ hızlı kısayol listesi için tutarlı çok tonlu SVG simgeleri.
 * Üçüncü taraf ticari logo içermez; açık ve koyu temada yüksek kontrast korur.
 */
export function DomainToolIcon({ name, size = 24 }: { name: DomainToolIconName; size?: number }): ReactNode {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": true as const,
  };

  switch (name) {
    case "connect":
      return (
        <svg {...props}>
          <path d="M9.5 14.5 14.5 9.5" stroke="#0079b8" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M7.5 11.5 5.4 13.6a3.2 3.2 0 1 0 4.5 4.5L12 16" stroke="#222e3d" className="sp-ico-ink" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M12 8l2.1-2.1a3.2 3.2 0 1 1 4.5 4.5L16.5 12.5" stroke="#0093c9" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "files":
      return (
        <svg {...props}>
          <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.3l1.7 2h9A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-11Z" fill="#ffd97d" stroke="#b87700" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M3 9.5h18" stroke="#b87700" strokeWidth="1.4" />
        </svg>
      );
    case "databases":
      return (
        <svg {...props}>
          <ellipse cx="12" cy="6" rx="7.5" ry="2.8" fill="#bfe6f9" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M4.5 6v5.2c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V6" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M4.5 11.2v5.8c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8v-5.8" stroke="#0079b8" strokeWidth="1.6" />
        </svg>
      );
    case "mssql":
      return (
        <svg {...props}>
          <ellipse cx="12" cy="6" rx="7.5" ry="2.8" fill="#fde2e4" stroke="#b4232d" strokeWidth="1.6" />
          <path d="M4.5 6v5.2c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V6" stroke="#b4232d" strokeWidth="1.6" />
          <path d="M4.5 11.2v5.8c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8v-5.8" stroke="#b4232d" strokeWidth="1.6" />
        </svg>
      );
    case "ftp":
      return (
        <svg {...props}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" fill="#e6f4fb" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M3.5 9h17" stroke="#0079b8" strokeWidth="1.5" />
          <path d="M9 12.2v4.6M7 14.2l2-2 2 2M15 16.8v-4.6M13 14.8l2 2 2-2" stroke="#287a45" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "backups":
      return (
        <svg {...props}>
          <path d="M4.5 8.5A7.5 7.5 0 1 1 5.6 16" stroke="#287a45" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M4.5 4.5v4h4" stroke="#287a45" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="9.5" y="9.5" width="6.5" height="6" rx="1.2" fill="#d9f2e1" stroke="#287a45" strokeWidth="1.5" />
          <path d="M12.75 9.5v6" stroke="#287a45" strokeWidth="1.3" />
        </svg>
      );
    case "wordpress":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="8.5" fill="#e6f4fb" stroke="#00679e" strokeWidth="1.6" />
          <path d="M7.6 9.5 10 16.2l2-5 2 5 2.4-6.7" stroke="#00679e" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "runtime":
      return (
        <svg {...props}>
          <rect x="2.5" y="6" width="19" height="12" rx="6" fill="#ebe9fb" stroke="#5b4db8" strokeWidth="1.6" />
          <text x="12" y="14.5" textAnchor="middle" fontSize="7.4" fontWeight="700" fontFamily="system-ui, sans-serif" fill="#463a96">PHP</text>
        </svg>
      );
    case "iis":
      return (
        <svg {...props}>
          <rect x="3.5" y="4" width="17" height="16" rx="2.2" fill="#e6f4fb" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M3.5 9h17M10 9v11" stroke="#0079b8" strokeWidth="1.5" />
          <circle cx="6.8" cy="14.5" r="1.4" fill="#287a45" />
          <path d="M13 13h4.5M13 16h3.2" stroke="#0079b8" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "webconfig":
      return (
        <svg {...props}>
          <rect x="4" y="3.5" width="16" height="17" rx="2" fill="#f3eefc" stroke="#6c4db8" strokeWidth="1.6" />
          <path d="M9.5 10 7.2 12.2 9.5 14.4M14.5 10l2.3 2.2-2.3 2.2M12.6 9.5l-1.2 5.4" stroke="#5b3ea8" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "logs":
      return (
        <svg {...props}>
          <rect x="4.5" y="3.5" width="15" height="17" rx="2" fill="#eef3f7" stroke="#4f6070" strokeWidth="1.6" />
          <path d="M8 8.2h8M8 11.8h8M8 15.4h5.2" stroke="#0079b8" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "cron":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="8.2" fill="#eef6fc" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M12 7.6v4.6l3.2 2" stroke="#222e3d" className="sp-ico-ink" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "web":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="8.2" fill="#e8f5fc" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M4.2 12h15.6M12 3.8c2.4 2.2 3.6 5 3.6 8.2s-1.2 6-3.6 8.2c-2.4-2.2-3.6-5-3.6-8.2s1.2-6 3.6-8.2Z" stroke="#0079b8" strokeWidth="1.4" />
        </svg>
      );
    case "nginx":
      return (
        <svg {...props}>
          <path d="M12 3.5 19.4 7.7v8.6L12 20.5l-7.4-4.2V7.7L12 3.5Z" fill="#e7f6ec" stroke="#287a45" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M9.2 15.2V8.8l5.6 6.4V8.8" stroke="#287a45" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "redis":
      return (
        <svg {...props}>
          <path d="M12 4 20 8l-8 4-8-4 8-4Z" fill="#fde5e7" stroke="#c02a36" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M4 12l8 4 8-4M4 16l8 4 8-4" stroke="#c02a36" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "dns":
      return (
        <svg {...props}>
          <path d="M6.5 18h11.2a3.8 3.8 0 0 0 .5-7.57A5.5 5.5 0 0 0 7.6 8.9 4 4 0 0 0 6.5 18Z" fill="#e5f4fc" stroke="#0079b8" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M9.2 14h5.6" stroke="#0079b8" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "ssl":
      return (
        <svg {...props}>
          <path d="M12 3.5 18.8 6.4v5.3c0 4.3-2.9 7.6-6.8 8.9-3.9-1.3-6.8-4.6-6.8-8.9V6.4L12 3.5Z" fill="#e6f6eb" stroke="#287a45" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M9.2 12.2 11.2 14.2 15 10.2" stroke="#287a45" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "diagnosis":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="8.2" fill="#fff4d9" stroke="#b87700" strokeWidth="1.6" />
          <path d="M12 8v4.5M12 15.8h.01" stroke="#b87700" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
    case "access":
      return (
        <svg {...props}>
          <circle cx="10.5" cy="9" r="3.2" fill="#e6f4fb" stroke="#0079b8" strokeWidth="1.6" />
          <path d="M4.5 18.5c.8-3 3.2-4.6 6-4.6 2.8 0 5.2 1.6 6 4.6" stroke="#0079b8" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M16.5 10.5h4M18.5 8.5v4" stroke="#287a45" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "mail":
    case "mailrules":
    case "mailroute":
    case "mailtrace":
    case "mailimport":
      return (
        <svg {...props}>
          <rect x="3.5" y="5.5" width="17" height="13" rx="2" fill="#e6f4fb" stroke="#0079b8" strokeWidth="1.6" />
          <path d="m4.5 6.8 7.5 5.6 7.5-5.6" stroke="#0079b8" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "apps":
      return (
        <svg {...props}>
          <rect x="4" y="4" width="6.8" height="6.8" rx="1.4" fill="#e6f4fb" stroke="#0079b8" strokeWidth="1.6" />
          <rect x="13.2" y="4" width="6.8" height="6.8" rx="1.4" fill="#e7f6ec" stroke="#287a45" strokeWidth="1.6" />
          <rect x="4" y="13.2" width="6.8" height="6.8" rx="1.4" fill="#fff4d9" stroke="#b87700" strokeWidth="1.6" />
          <rect x="13.2" y="13.2" width="6.8" height="6.8" rx="1.4" fill="#f3eefc" stroke="#5b4db8" strokeWidth="1.6" />
        </svg>
      );
    case "stats":
      return (
        <svg {...props}>
          <path d="M4.5 18.5h15" stroke="#52616e" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="6" y="11.5" width="3" height="7" rx="0.8" fill="#0079b8" />
          <rect x="10.5" y="8" width="3" height="10.5" rx="0.8" fill="#287a45" />
          <rect x="15" y="5.5" width="3" height="13" rx="0.8" fill="#b87700" />
        </svg>
      );
  }
}
