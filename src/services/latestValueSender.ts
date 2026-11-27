const MIN_SEND_INTERVAL_MS = 100;

type Options = {
  send: (value: number) => Promise<void>;
  confirm: (value: number, signal: AbortSignal) => Promise<void>;
  onSettled: (value: number) => void;
  onError: (error: unknown, hasPendingValue: boolean) => void;
};

export class LatestValueSender {
  private pending: number | null = null;
  private inFlight: number | null = null;
  private running = false;
  private disposed = false;
  private lastSendAt = 0;
  private confirmation: AbortController | null = null;

  constructor(private readonly options: Options) {}

  request(value: number) {
    if (this.disposed || value === this.pending ||
        (this.running && this.pending === null && value === this.inFlight)) return;
    this.pending = value;
    this.confirmation?.abort();
    if (!this.running) void this.drain();
  }

  dispose() {
    this.disposed = true;
    this.pending = null;
    this.confirmation?.abort();
  }

  private async drain() {
    this.running = true;
    while (!this.disposed && this.pending !== null) {
      const wait = MIN_SEND_INTERVAL_MS - (Date.now() - this.lastSendAt);
      if (wait > 0) await new Promise<void>(resolve => setTimeout(resolve, wait));
      if (this.disposed || this.pending === null) break;
      const value = this.pending;
      this.pending = null;
      this.inFlight = value;
      this.lastSendAt = Date.now();
      let confirmation: AbortController | null = null;
      try {
        await this.options.send(value);
        if (this.disposed || this.pending !== null) continue;
        confirmation = new AbortController();
        this.confirmation = confirmation;
        await this.options.confirm(value, confirmation.signal);
        if (!this.disposed && this.pending === null) this.options.onSettled(value);
      } catch (error) {
        if (!this.disposed && !confirmation?.signal.aborted) {
          this.options.onError(error, this.pending !== null);
        }
      } finally {
        if (this.confirmation === confirmation) this.confirmation = null;
      }
    }
    this.inFlight = null;
    this.running = false;
  }
}
