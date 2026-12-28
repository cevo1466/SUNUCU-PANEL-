import { runRoot } from "./root.js";

/** Postfix kuyruğu (ops/scripts/mail-queue.py). İletilerin içeriği hiçbir yerde okunmaz. */
export type QueueAction = "retry" | "hold" | "release" | "delete";
/** `at`, aynı numara yeniden kullanılmışsa yanlış iletiye dokunmamak içindir. */
export interface QueueItem {
  id: string;
  at: number;
}

export const mailQueue = async () => JSON.parse(await runRoot(["mail-queue.py", "list"]));
export const mailQueueLog = async (id: string) => JSON.parse(await runRoot(["mail-queue.py", "log", id]));
export const mailDeliveries = async () => JSON.parse(await runRoot(["mail-queue.py", "deliveries"]));
export const changeQueue = async (action: QueueAction, items: QueueItem[]) =>
  JSON.parse(await runRoot(["mail-queue.py", "act"], { action, items }, 180_000)) as { done: number; gone: number };
