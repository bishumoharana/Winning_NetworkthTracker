/**
 * Alerts Service — Issue #19
 *
 * Evaluates live NetworkMetrics against user-configured thresholds
 * and fires Electron Notifications when a threshold is crossed.
 * A 60-second cooldown per adapter prevents notification spam.
 */
import { Notification } from 'electron';
import { getDb } from '../db/database';
import { NetworkMetric } from '../../shared/types';
import type { NetworkChangeEvent } from '../network/networkMonitor';

export interface AlertConfig {
  enabled:               boolean;
  downloadThresholdBps:  number; // 0 = disabled
  uploadThresholdBps:    number; // 0 = disabled
}

const DEFAULT_CONFIG: AlertConfig = {
  enabled:              false,
  downloadThresholdBps: 0,
  uploadThresholdBps:   0,
};

/**
 * Cooldown map: adapterName -> last notification epoch ms.
 * Initialised to -Infinity so the very first evaluation always fires
 * regardless of what `now` value is passed (including small values in tests).
 */
const cooldowns = new Map<string, number>();
// Threshold alerts keep a 60s per-adapter cooldown: a 3s repeat while speed
// stays below threshold would spam. The 3s debounce from #30 is applied to
// network-change notifications below, where bursts are the real problem.
const COOLDOWN_MS = 60_000; // 60 seconds

/** Debounce window for grouping network-change notifications (#30). */
export const NETWORK_CHANGE_DEBOUNCE_MS = 3_000;

// ---------------------------------------------------------------------------
// Notification click handling (#30)
// ---------------------------------------------------------------------------

let notificationClickHandler: (() => void) | null = null;

/**
 * Register what happens when any notification we fire is clicked
 * (main.ts wires this to showing/focusing the main window).
 */
export function setNotificationClickHandler(handler: (() => void) | null): void {
  notificationClickHandler = handler;
}

function showNotification(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body, silent: false });
  if (notificationClickHandler) {
    notification.on('click', () => notificationClickHandler?.());
  }
  notification.show();
}

// ---------------------------------------------------------------------------
// Config persistence
// ---------------------------------------------------------------------------

export function getAlertConfig(): AlertConfig {
  try {
    const db = getDb();
    const rows = db.prepare(
      `SELECT key, value FROM app_config WHERE key IN
       ('alertsEnabled','alertDownloadThresholdBps','alertUploadThresholdBps')`
    ).all() as Array<{ key: string; value: string }>;

    const map: Record<string, string> = {};
    for (const r of rows) map[r.key] = r.value;

    return {
      enabled:              map['alertsEnabled'] === 'true',
      downloadThresholdBps: parseInt(map['alertDownloadThresholdBps'] ?? '0', 10) || 0,
      uploadThresholdBps:   parseInt(map['alertUploadThresholdBps']   ?? '0', 10) || 0,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveAlertConfig(config: AlertConfig): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO app_config (key, value) VALUES (?, ?)`
  );
  const save = db.transaction(() => {
    upsert.run('alertsEnabled',              String(config.enabled));
    upsert.run('alertDownloadThresholdBps',  String(config.downloadThresholdBps));
    upsert.run('alertUploadThresholdBps',    String(config.uploadThresholdBps));
  });
  save();
}

// ---------------------------------------------------------------------------
// Threshold evaluation
// ---------------------------------------------------------------------------

export interface AlertFired {
  adapterName: string;
  type:        'download' | 'upload';
  actual:      number;
  threshold:   number;
}

/**
 * Evaluates a batch of live metrics against the current alert config.
 * Fires Electron Notifications for any threshold breach (with cooldown).
 * Returns list of alerts fired (useful for testing without real Notifications).
 */
export function evaluateMetrics(
  metrics:  NetworkMetric[],
  config:   AlertConfig,
  now = Date.now(),
): AlertFired[] {
  if (!config.enabled) return [];

  const fired: AlertFired[] = [];

  for (const m of metrics) {
    const cooldownKey = m.adapterName;
    // FIX: use -Infinity as the default so the very first call always passes
    // the cooldown check regardless of how small `now` is (e.g. now=1000 in tests).
    const lastFired   = cooldowns.get(cooldownKey) ?? -Infinity;
    if (now - lastFired < COOLDOWN_MS) continue; // still in cooldown

    let shouldFire = false;
    let alert: AlertFired | null = null;

    // Download threshold check (speed is too LOW — alert when BELOW threshold)
    if (config.downloadThresholdBps > 0 && m.speedDown < config.downloadThresholdBps) {
      shouldFire = true;
      alert = {
        adapterName: m.adapterName,
        type:        'download',
        actual:      m.speedDown,
        threshold:   config.downloadThresholdBps,
      };
    }

    // Upload threshold check (speed is too LOW)
    if (!shouldFire && config.uploadThresholdBps > 0 && m.speedUp < config.uploadThresholdBps) {
      shouldFire = true;
      alert = {
        adapterName: m.adapterName,
        type:        'upload',
        actual:      m.speedUp,
        threshold:   config.uploadThresholdBps,
      };
    }

    if (shouldFire && alert) {
      cooldowns.set(cooldownKey, now);
      fired.push(alert);
      fireNotification(alert);
    }
  }

  return fired;
}

function formatBps(bps: number): string {
  if (bps >= 1_048_576) return `${(bps / 1_048_576).toFixed(1)} MB/s`;
  if (bps >= 1_024)     return `${(bps / 1_024).toFixed(0)} KB/s`;
  return `${bps.toFixed(0)} B/s`;
}

function fireNotification(alert: AlertFired): void {
  const direction = alert.type === 'download' ? '↓ Download' : '↑ Upload';
  showNotification(
    `⚠️ Network Speed Alert — ${alert.adapterName}`,
    `${direction} speed dropped to ${formatBps(alert.actual)} ` +
      `(threshold: ${formatBps(alert.threshold)})`,
  );
}

// ---------------------------------------------------------------------------
// Network-change notifications (#30)
// ---------------------------------------------------------------------------

let pendingChangeEvents: NetworkChangeEvent[] = [];
let pendingChangeTimer: ReturnType<typeof setTimeout> | null = null;

function describeChangeEvent(event: NetworkChangeEvent): string {
  switch (event.type) {
    case 'adapter-added':    return `${event.adapter.name} connected`;
    case 'adapter-removed':  return `${event.adapter.name} disconnected`;
    case 'status-changed':   return `${event.adapter.name} is now ${event.adapter.status}`;
    case 'primary-changed':  return `Primary adapter is now ${event.adapter.name}`;
  }
}

/**
 * Queue network-change events for a single grouped notification, debounced
 * by NETWORK_CHANGE_DEBOUNCE_MS so a burst (e.g. Wi-Fi drop + primary
 * switch) produces one notification, not several (#30).
 * No-op when alerts are disabled in config.
 */
export function notifyNetworkChange(
  events: NetworkChangeEvent[],
  config: AlertConfig,
): void {
  if (!config.enabled || events.length === 0) return;
  pendingChangeEvents.push(...events);
  if (pendingChangeTimer) clearTimeout(pendingChangeTimer);
  pendingChangeTimer = setTimeout(flushPendingNetworkNotifications, NETWORK_CHANGE_DEBOUNCE_MS);
}

/** Fire the grouped network-change notification now. Exported for tests. */
export function flushPendingNetworkNotifications(): void {
  if (pendingChangeTimer) {
    clearTimeout(pendingChangeTimer);
    pendingChangeTimer = null;
  }
  if (pendingChangeEvents.length === 0) return;
  const events = pendingChangeEvents;
  pendingChangeEvents = [];
  // De-duplicate identical descriptions within the burst.
  const lines = [...new Set(events.map(describeChangeEvent))];
  showNotification(
    lines.length === 1 ? '🌐 Network Change' : `🌐 Network Changes (${lines.length})`,
    lines.join('\n'),
  );
}

/** Reset cooldowns — FOR TESTING ONLY. */
export function _resetCooldowns(): void {
  cooldowns.clear();
  pendingChangeEvents = [];
  if (pendingChangeTimer) {
    clearTimeout(pendingChangeTimer);
    pendingChangeTimer = null;
  }
}
