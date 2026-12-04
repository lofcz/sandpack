import * as logger from '../utils/logger';

export class Debouncer {
  timeoutRef: NodeJS.Timeout | null = null;
  debounceTimeMs: number;
  isRunning = false;
  private pendingCallback: (() => any) | null = null;

  constructor(ms: number) {
    this.debounceTimeMs = ms;
  }

  runNow(callback: () => any): void {
    if (this.timeoutRef) {
      clearTimeout(this.timeoutRef);
      this.timeoutRef = null;
    }

    if (this.isRunning) {
      this.pendingCallback = callback;
      return;
    }

    void this.execute(callback);
  }

  debounce(callback: () => any): void {
    this.pendingCallback = null;
    if (this.timeoutRef) {
      clearTimeout(this.timeoutRef);
    }

    this.timeoutRef = setTimeout(() => {
      this.timeoutRef = null;
      if (this.isRunning) {
        this.pendingCallback = callback;
        return;
      }

      void this.execute(callback);
    }, this.debounceTimeMs);
  }

  private async execute(initialCallback: () => any): Promise<void> {
    this.isRunning = true;
    let callback: (() => any) | null = initialCallback;
    try {
      while (callback) {
        try {
          await callback();
        } catch (err) {
          logger.error(err);
        }
        callback = this.pendingCallback;
        this.pendingCallback = null;
      }
    } finally {
      this.isRunning = false;
    }
  }
}
