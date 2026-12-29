"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon, CheckCircleIcon, ClockIcon, ExclamationTriangleIcon, InformationCircleIcon, QueueListIcon, StopCircleIcon } from "@heroicons/react/24/outline";
import { formatDateTime } from "@/lib/format";
import { listNotices, listTasks, readNotices, TASK_LABEL, type AccountNotice, type PanelTask } from "@/lib/tasks";
import { Menu } from "@/components/ui/Menu";
import { useToast } from "@/components/ui/Toast";

const TASK_TONES = { running: "info", ok: "ok", partial: "warn", failed: "err", cancelled: "info", review: "warn" } as const;
const TASK_ICONS = { running: ClockIcon, ok: CheckCircleIcon, partial: ExclamationTriangleIcon, failed: ExclamationTriangleIcon, cancelled: StopCircleIcon, review: ExclamationTriangleIcon };

/** Süren iş varken 4, yokken 45 saniyede bir okunur; sekme gizliyken hiç okunmaz. Biten iş kısa bildirimle duyurulur. */
export function useTasks() {
  const [tasks, setTasks] = useState<PanelTask[] | null>(null);
  const [failed, setFailed] = useState(false);
  const watched = useRef(new Map<string, string>());
  const pathname = usePathname();
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const { tasks: next } = await listTasks();
      for (const task of next) {
        if (watched.current.get(task.id) !== "running" || task.state === "running") continue;
        const text = task.error ?? task.target;
        if (task.state === "ok") toast.ok(`${task.title} tamamlandı`, text);
        else if (task.state === "failed") toast.error(`${task.title} tamamlanamadı`, text);
        else toast.info(`${task.title}: ${TASK_LABEL[task.state]}`, text);
      }
      watched.current = new Map(next.map((task) => [task.id, task.state]));
      setTasks(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [toast]);

  const running = tasks?.filter((task) => task.state === "running").length ?? 0;
  useEffect(() => {
    void load();
  }, [load, pathname]);
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) void load();
    };
    const timer = window.setInterval(tick, running ? 4000 : 45_000);
    window.addEventListener("studio-panel:task", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("studio-panel:task", tick);
    };
  }, [load, running]);
  return { tasks, running, failed, load };
}
/** Uzun iş başlatan ekran çağırır; görev listesi beklemeden yenilenir. */
export const taskStarted = () => window.dispatchEvent(new Event("studio-panel:task"));

export function TaskItem({ task, onOpen }: { task: PanelTask; onOpen?: () => void }) {
  const Icon = TASK_ICONS[task.state];
  return (
    <li className="sp-feed-item" data-tone={TASK_TONES[task.state]}>
      {task.state === "running" ? <span className="sp-spinner" aria-hidden="true" /> : <Icon aria-hidden="true" />}
      <div>
        <Link className="sp-link sp-feed-title" href={task.href} onClick={onOpen}>
          {task.title}
        </Link>
        <div translate="no">{task.target}</div>
        <div className="sp-feed-text">
          {TASK_LABEL[task.state]}
          {task.state === "running" && task.step && `: ${task.step}`} · {formatDateTime(task.finished_at ?? task.started_at)}
        </div>
        {task.error && <div className="sp-feed-text">{task.error}</div>}
      </div>
    </li>
  );
}

export function Tasks() {
  const { tasks, running, failed } = useTasks();
  return (
    <Menu
      label={running ? `Görevler, ${running} iş sürüyor` : "Görevler"}
      align="right"
      wide
      plain
      trigger={
        <>
          {running ? <span className="sp-spinner" aria-hidden="true" /> : <QueueListIcon aria-hidden="true" />}
          {running > 0 && <span className="sp-iconbtn-count" data-tone="info" aria-hidden="true">{running}</span>}
        </>
      }
    >
      {(close) => (
        <>
          <p className="sp-menu-title">Görevler</p>
          {failed && <p className="sp-search-empty">Görevler okunamadı; birazdan yeniden denenecek.</p>}
          {tasks?.length === 0 && <p className="sp-search-empty">Yedek, geri yükleme, güncelleme ve taşıma işleri burada görünür.</p>}
          <ul className="sp-feed">
            {tasks?.slice(0, 12).map((task) => <TaskItem key={task.id} task={task} onOpen={close} />)}
          </ul>
        </>
      )}
    </Menu>
  );
}

const NOTICE_TONE = { info: "info", warning: "warn", critical: "err" } as const;
export function Notices() {
  const [notices, setNotices] = useState<AccountNotice[] | null>(null);
  const [unread, setUnread] = useState(0);
  const load = useCallback(async () => {
    try {
      const result = await listNotices();
      setNotices(result.notices);
      setUnread(result.unread);
    } catch {
      /* sonraki turda yeniden okunur */
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => !document.hidden && void load(), 120_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <Menu
      label={unread ? `Bildirimler, ${unread} okunmamış` : "Bildirimler"}
      align="right"
      wide
      plain
      onOpen={() => {
        if (unread) void readNotices().then(() => setUnread(0), () => undefined);
      }}
      trigger={
        <>
          <BellIcon aria-hidden="true" />
          {unread > 0 && <span className="sp-iconbtn-count" aria-hidden="true">{unread > 9 ? "9+" : unread}</span>}
        </>
      }
    >
      {() => (
        <>
          <p className="sp-menu-title">Bildirimler</p>
          {notices === null && <p className="sp-search-empty">Yükleniyor</p>}
          {notices?.length === 0 && <p className="sp-search-empty">Yeni bildirim yok. Yenileme, kota ve abonelik uyarıları burada görünür.</p>}
          <ul className="sp-feed">
            {notices?.slice(0, 20).map((notice) => (
              <li key={notice.id} className="sp-feed-item" data-tone={NOTICE_TONE[notice.level]}>
                {notice.level === "info" ? <InformationCircleIcon aria-hidden="true" /> : <ExclamationTriangleIcon aria-hidden="true" />}
                <div>
                  <div className="sp-feed-title">{notice.title}</div>
                  {notice.body && <div className="sp-feed-text">{notice.body}</div>}
                  <div className="sp-feed-text">{formatDateTime(notice.at)}</div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Menu>
  );
}
