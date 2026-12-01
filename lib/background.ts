/**
 * Keeping a batch of analyses going, and keeping the user informed, when the
 * app is not in front. Ported from the bookmark manager's lib/background.ts.
 *
 * This matters here for a specific habit: photographing a shelf of gear, then
 * pocketing the phone while the items are analysed.
 *
 * What a web page can and cannot do:
 *  - A hidden page keeps running for a while, with slower timers (lib/timers.ts
 *    works around that).
 *  - On Android, Chrome freezes a page that has been in the background for
 *    about five minutes. Its heuristics spare a page whose service worker is
 *    running, so while a batch is in progress the page pings the service
 *    worker to keep it awake. This is best effort: the browser decides.
 *  - If the page is frozen or closed anyway, nothing is lost: photos are saved
 *    before any analysis starts, and unfinished items resume by themselves the
 *    next time the app is opened (App.tsx).
 *  - Notifications tell the user when a background batch finished or paused.
 *  - While the app is in front, a screen wake lock stops the phone from
 *    dimming and locking in the middle of a batch.
 *
 * Running the analysis inside the service worker was considered and rejected:
 * the browser limits how long such an event may run and ends a service worker
 * whose request takes too long to answer, so batches would be less reliable.
 */

const NOTIFY_KEY = 'ainventory-notify';
const NOTIFICATION_TAG = 'analysis-status';
const KEEPALIVE_INTERVAL_MS = 20_000;

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export type NotifyState = 'on' | 'off' | 'blocked' | 'unsupported';

function wantsNotifications(): boolean {
  try {
    return localStorage.getItem(NOTIFY_KEY) === 'on';
  } catch {
    return false;
  }
}

export function notifyState(): NotifyState {
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return wantsNotifications() && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Turns notifications on (asking the browser for permission) or off. Call from a tap. */
export async function setNotifications(enabled: boolean): Promise<NotifyState> {
  try {
    if (!enabled) {
      localStorage.setItem(NOTIFY_KEY, 'off');
      return notifyState();
    }
    if (typeof Notification === 'undefined') return 'unsupported';
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    localStorage.setItem(NOTIFY_KEY, permission === 'granted' ? 'on' : 'off');
  } catch {
    /* storage or permission prompt unavailable */
  }
  return notifyState();
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  try {
    // Not `.ready`: that never settles when no service worker is installed.
    return (await navigator.serviceWorker.getRegistration()) ?? null;
  } catch {
    return null;
  }
}

async function show(title: string, body: string): Promise<void> {
  if (notifyState() !== 'on') return;
  const reg = await registration();
  if (!reg) return;
  try {
    // Android only allows notifications shown through the service worker.
    await reg.showNotification(title, { body, tag: NOTIFICATION_TAG, icon: 'icon-192.png', badge: 'icon-192.png' });
  } catch {
    /* permission withdrawn, or not supported here */
  }
}

async function clearNotification(): Promise<void> {
  const reg = await registration();
  if (!reg) return;
  try {
    (await reg.getNotifications({ tag: NOTIFICATION_TAG })).forEach((n) => n.close());
  } catch {
    /* nothing to clear */
  }
}

// ---------------------------------------------------------------------------
// Screen wake lock
// ---------------------------------------------------------------------------

let wakeLock: any = null;

async function acquireWakeLock(): Promise<void> {
  if (wakeLock || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
  if (document.visibilityState !== 'visible') return;
  try {
    wakeLock = await (navigator as any).wakeLock.request('screen');
    wakeLock.addEventListener?.('release', () => {
      wakeLock = null;
    });
  } catch {
    /* refused (battery saver, unsupported): the batch runs anyway */
  }
}

function releaseWakeLock(): void {
  const lock = wakeLock;
  wakeLock = null;
  try {
    void lock?.release?.();
  } catch {
    /* already released */
  }
}

// ---------------------------------------------------------------------------
// Batch session
// ---------------------------------------------------------------------------

export interface BatchProgress {
  /** Items started in this batch. */
  total: number;
  /** Items whose step ended without an error. */
  done: number;
  failed: number;
  /** Items waiting for the user to check them. */
  toCheck: number;
}

let active: (() => BatchProgress) | null = null;
let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
let listenersInstalled = false;

function pingServiceWorker() {
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'keepalive' });
  } catch {
    /* no controller yet */
  }
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function installListeners() {
  if (listenersInstalled || typeof document === 'undefined') return;
  listenersInstalled = true;

  // Fired by Chrome just before it freezes the page: the last moment to tell
  // the user that the batch has stopped moving.
  document.addEventListener('freeze', () => {
    if (!active) return;
    const p = active();
    const left = p.total - p.done - p.failed;
    if (left > 0) void show('Analysis paused', `${plural(left, 'item')} left. Open the app to continue.`);
  });

  const onReturn = () => {
    if (document.visibilityState !== 'visible') return;
    void clearNotification();
    // The browser drops the wake lock whenever the page is hidden.
    if (active) void acquireWakeLock();
  };
  document.addEventListener('visibilitychange', onReturn);
  document.addEventListener('resume', onReturn);
}

export function batchIsActive(): boolean {
  return active !== null;
}

/** Call when the first analysis of a batch starts. `progress` is read when needed. */
export function beginBatch(progress: () => BatchProgress): void {
  installListeners();
  active = progress;
  pingServiceWorker();
  if (keepAliveTimer === null) keepAliveTimer = setInterval(pingServiceWorker, KEEPALIVE_INTERVAL_MS);
  void acquireWakeLock();
}

/** Call when the last one ends. Notifies only if the user is not looking at the app. */
export function endBatch(): void {
  const progress = active ? active() : null;
  active = null;
  if (keepAliveTimer !== null) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
  releaseWakeLock();
  if (!progress || progress.total === 0) return;
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return;

  const parts = [`${plural(progress.done, 'item')} analysed`];
  if (progress.toCheck > 0) parts.push(`${progress.toCheck} to check`);
  if (progress.failed > 0) parts.push(`${progress.failed} failed`);
  void show('Analysis finished', `${parts.join(', ')}.`);
}
