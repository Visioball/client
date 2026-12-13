/**
 * Emitter.ts  (src/ble/Emitter.ts)
 *
 * Kleine, getypeerde event-emitter. Vervangt de losse Set<listener>-velden
 * die eerst in BleService stonden.
 */

export type Unsubscribe = () => void;

export class Emitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  subscribe(listener: (value: T) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(value: T): void {
    // Kopie, zodat een listener zichzelf veilig kan afmelden tijdens emit
    for (const listener of [...this.listeners]) {
      try {
        listener(value);
      } catch (err) {
        // Eén kapotte listener mag de rest (en de BLE-flow) niet breken
        console.warn('[Emitter] listener gaf een fout:', err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
