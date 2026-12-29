export class WakeLockController {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;
  private acquiring = false;

  private readonly handleVisibility = (): void => {
    if (
      this.wanted &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      void this.acquire();
    }
  };

  async setActive(active: boolean): Promise<void> {
    this.wanted = active;
    if (typeof document === "undefined") {
      if (!active) await this.release();
      return;
    }
    if (active) {
      document.addEventListener("visibilitychange", this.handleVisibility);
      await this.acquire();
      return;
    }
    document.removeEventListener("visibilitychange", this.handleVisibility);
    await this.release();
  }

  private async acquire(): Promise<void> {
    if (
      typeof navigator === "undefined" ||
      !("wakeLock" in navigator) ||
      this.sentinel ||
      this.acquiring
    ) {
      return;
    }
    this.acquiring = true;
    try {
      const sentinel = await navigator.wakeLock.request("screen");
      if (!this.wanted || this.sentinel) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener("release", () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
          if (
            this.wanted &&
            typeof document !== "undefined" &&
            document.visibilityState === "visible"
          ) {
            void this.acquire();
          }
        }
      });
    } catch {
      // Wake lock may be denied when battery saver is active or tab is backgrounded.
    } finally {
      this.acquiring = false;
    }
  }

  private async release(): Promise<void> {
    if (!this.sentinel) return;
    const current = this.sentinel;
    this.sentinel = null;
    try {
      await current.release();
    } catch {
      // Sentinel may already be released by the browser.
    }
  }
}
