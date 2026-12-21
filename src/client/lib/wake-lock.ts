export class WakeLockController {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;
  private readonly onChange?: (locked: boolean) => void;

  constructor(onChange?: (locked: boolean) => void) {
    this.onChange = onChange;
  }

  private readonly handleVisibility = (): void => {
    if (this.wanted && document.visibilityState === "visible") {
      void this.acquire();
    }
  };

  async setActive(active: boolean): Promise<boolean> {
    this.wanted = active;
    if (active) {
      document.addEventListener("visibilitychange", this.handleVisibility);
      return this.acquire();
    }
    document.removeEventListener("visibilitychange", this.handleVisibility);
    await this.release();
    return false;
  }

  private async acquire(): Promise<boolean> {
    if (!("wakeLock" in navigator) || this.sentinel) {
      return Boolean(this.sentinel);
    }
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (!this.wanted) {
        await sentinel.release().catch(() => {});
        return false;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
          this.onChange?.(false);
        }
      });
      this.onChange?.(true);
      return true;
    } catch {
      return false;
    }
  }

  private async release(): Promise<void> {
    if (!this.sentinel) return;
    const current = this.sentinel;
    this.sentinel = null;
    this.onChange?.(false);
    try {
      await current.release();
    } catch {
      // Sentinel may already be released by the browser.
    }
  }
}
