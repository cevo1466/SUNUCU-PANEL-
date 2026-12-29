import { request } from "./api";

export type TaskState = "running" | "ok" | "partial" | "failed" | "cancelled" | "review";
export interface PanelTask {
  id: string;
  title: string;
  target: string;
  href: string;
  state: TaskState;
  /** Süren işin o anki adımı. */
  step: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}
export const TASK_LABEL: Record<TaskState, string> = {
  running: "Sürüyor", ok: "Tamamlandı", partial: "Kısmen tamamlandı", failed: "Tamamlanamadı", cancelled: "Durduruldu", review: "Kararınızı bekliyor",
};
export const TASK_TONE: Record<TaskState, "info" | "ok" | "warn" | "err" | "neutral"> = {
  running: "info", ok: "ok", partial: "warn", failed: "err", cancelled: "neutral", review: "warn",
};

export interface AccountNotice {
  id: number;
  at: string;
  level: "info" | "warning" | "critical";
  title: string;
  body: string;
  read_at: string | null;
}

export const listTasks = () => request<{ tasks: PanelTask[]; running: number }>("/api/tasks");
export const listNotices = () => request<{ notices: AccountNotice[]; unread: number }>("/api/account/notices");
export const readNotices = () => request<unknown>("/api/account/notices/read", { method: "POST" });
