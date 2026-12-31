/**
 * TrayManager — Issue #20
 *
 * Creates and manages the system tray icon, context menu,
 * and live speed tooltip for Network Tracker.
 */
import { app, BrowserWindow, Menu, MenuItem, Rectangle, Tray, nativeImage, screen } from 'electron';
import { NetworkMetric } from '../../shared/types';
import { getAlertConfig, saveAlertConfig } from '../alerts/alertsService';

function formatBps(bps: number): string {
  if (bps >= 1_073_741_824) return `${(bps / 1_073_741_824).toFixed(1)}G`;
  if (bps >= 1_048_576)     return `${(bps / 1_048_576).toFixed(1)}M`;
  if (bps >= 1_024)         return `${(bps / 1_024).toFixed(0)}K`;
  return `${Math.round(bps)}B`;
}

/**
 * 32x32 tray icon (signal bars on the app's dark background), embedded as a
 * PNG data URL so no binary asset has to ship for the tray (#29).
 * Generated programmatically; replace with a designed asset if/when
 * assets/icon.ico etc. are added for electron-builder.
 */
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAu0lEQVR4nO2XzQ2AIAyFsXEK3EG3cCqPTuUWuoOsoSeUv6qQUjzwTpaGfM/mmVghCqvBGlL2ByVIqS3I8g6pwW9GgBMeYgDW4DLRcgDVPt3wbrZ64DrKCTdrzQT/Cq+qAdIQqmW9nuU4fLpDNgETHqqzG0hVNZAUwpSwYYqeQGrYyAxQqxp4DCFl2DChE6AOW7QBLlUD/zCALQ05pZnoBNzPTtfR585fsFtbb861G5gTB6zBARfiB8tpcZ24u0cDMYknAQAAAABJRU5ErkJggg==';

function createTrayIcon(): Electron.NativeImage {
  try {
    const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
    if (!icon.isEmpty()) return icon;
  } catch { /* fall through to empty placeholder */ }
  return nativeImage.createEmpty();
}

export class TrayManager {
  private tray:       Tray | null = null;
  private window:     BrowserWindow | null = null;
  private _isInited   = false;

  get isInited(): boolean { return this._isInited; }

  /** Initialise the tray icon. Must be called after app is ready. */
  init(win: BrowserWindow): void {
    if (this._isInited) return;
    this.window = win;

    this.tray = new Tray(createTrayIcon());
    this.tray.setToolTip('Network Tracker');
    this.tray.setTitle('NT'); // macOS menu bar text

    // Double-click on tray icon shows the window
    this.tray.on('double-click', () => this.showWindow());
    // Single click on Windows/Linux toggles the window (#29):
    // visible -> hide, hidden/minimised -> show near the tray.
    this.tray.on('click', (_event, bounds) => {
      if (process.platform !== 'darwin') this.toggleWindow(bounds);
    });

    this.buildMenu();
    this._isInited = true;
  }

  /** Build / rebuild the context menu. */
  buildMenu(): void {
    if (!this.tray) return;
    const win      = this.window;
    const config   = this.getAlertsEnabledSafe();

    const menu = Menu.buildFromTemplate([
      {
        label:   win?.isVisible() ? 'Hide Window' : 'Show Window',
        click:   () => {
          if (win?.isVisible()) { win.hide(); }
          else { this.showWindow(); }
          this.buildMenu(); // refresh label
        },
      },
      { type: 'separator' },
      {
        label:   'Alerts',
        type:    'checkbox',
        checked: config,
        click:   (item: MenuItem) => {
          try {
            const current = getAlertConfig();
            saveAlertConfig({ ...current, enabled: item.checked });
          } catch (err) {
            // eslint-disable-next-line no-console
            console.error('[Tray] failed to toggle alerts:', err);
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Quit Network Tracker',
        click: () => {
          app.quit();
        },
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  /** Update the tray tooltip with the latest live speeds. */
  updateTooltip(metrics: NetworkMetric[], primaryAdapterName?: string | null): void {
    if (!this.tray || metrics.length === 0) return;

    // Prefer the primary/active adapter; otherwise the busiest adapter,
    // rather than blindly using metrics[0] (#29).
    const m =
      metrics.find((x) => x.adapterName === primaryAdapterName) ??
      metrics.reduce((best, x) =>
        x.speedUp + x.speedDown > best.speedUp + best.speedDown ? x : best,
      );
    const tip = `Network Tracker\n${m.adapterName}\n\u2191 ${formatBps(m.speedUp)}/s  \u2193 ${formatBps(m.speedDown)}/s`;
    this.tray.setToolTip(tip);
  }

  /** Sync the Alerts checkbox in the menu with the current saved config. */
  updateAlertsMenuItem(enabled: boolean): void {
    // Simplest approach: rebuild menu with updated state
    if (!this.tray) return;
    const win = this.window;
    const menu = Menu.buildFromTemplate([
      {
        label: win?.isVisible() ? 'Hide Window' : 'Show Window',
        click: () => { if (win?.isVisible()) win.hide(); else this.showWindow(); this.buildMenu(); },
      },
      { type: 'separator' },
      {
        label: 'Alerts', type: 'checkbox', checked: enabled,
        click: (item: MenuItem) => {
          try {
            const current = getAlertConfig();
            saveAlertConfig({ ...current, enabled: item.checked });
          } catch { /* ignore */ }
        },
      },
      { type: 'separator' },
      { label: 'Quit Network Tracker', click: () => app.quit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  /** Toggle window visibility from a tray click (#29). */
  toggleWindow(trayBounds?: Rectangle): void {
    if (!this.window) return;
    if (this.window.isVisible() && !this.window.isMinimized()) {
      this.window.hide();
      this.buildMenu(); // refresh Show/Hide label
      return;
    }
    this.showWindow(trayBounds);
  }

  /**
   * Position the window adjacent to the tray icon, clamped inside the
   * display work area (bottom-right above the Windows taskbar) (#29).
   * Best-effort: silently skips if bounds/screen APIs are unavailable.
   */
  private positionNearTray(trayBounds?: Rectangle): void {
    if (!this.window || !trayBounds) return;
    try {
      const display = screen.getDisplayNearestPoint({
        x: trayBounds.x,
        y: trayBounds.y,
      });
      const area = display.workArea;
      const { width, height } = this.window.getBounds();
      const x = Math.min(
        Math.max(area.x, trayBounds.x + trayBounds.width - width),
        area.x + area.width - width,
      );
      // Above the tray when it sits in the lower half (Windows taskbar),
      // below it otherwise (top menu bar).
      const trayInLowerHalf = trayBounds.y > area.y + area.height / 2;
      const y = trayInLowerHalf
        ? Math.max(area.y, trayBounds.y - height)
        : Math.min(trayBounds.y + trayBounds.height, area.y + area.height - height);
      this.window.setPosition(Math.round(x), Math.round(y));
    } catch { /* positioning is cosmetic; never block showing the window */ }
  }

  showWindow(trayBounds?: Rectangle): void {
    this.positionNearTray(trayBounds);
    if (!this.window) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.show();
    this.window.focus();
  }

  /** Destroy the tray icon on app quit. */
  destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
    this._isInited = false;
  }

  private getAlertsEnabledSafe(): boolean {
    try { return getAlertConfig().enabled; }
    catch { return false; }
  }
}

export const trayManager = new TrayManager();
