/**
 * BleStateMachine.ts  (src/ble/BleStateMachine.ts)
 *
 * De verbinding met de bal als expliciete state machine.
 * Alle toegestane overgangen staan in één tabel (TRANSITIONS).
 * Een event dat in de huidige toestand niet mag, wordt geweigerd
 * (send() geeft dan false terug) in plaats van de app in een rare
 * toestand te brengen.
 *
 *   idle ──CONNECT──▶ requestingPermissions ──PERMISSIONS_GRANTED──▶ scanning
 *   scanning ──DEVICE_FOUND──▶ connecting ──CONNECTION_READY──▶ connected
 *   connected ──SEND_GAME──▶ sendingGame ──GAME_SENT / FAILURE──▶ connected
 *   connected ──DISCONNECT──▶ disconnecting ──DISCONNECTED──▶ idle
 *   (bijna) overal ──FAILURE──▶ error ──RESET──▶ idle
 */

import { Emitter, Unsubscribe } from './Emitter';

export type BleState =
  | 'idle'
  | 'requestingPermissions'
  | 'scanning'
  | 'connecting'
  | 'connected'
  | 'sendingGame'
  | 'disconnecting'
  | 'error';

export type BleEvent =
  | { type: 'CONNECT' }
  | { type: 'PERMISSIONS_GRANTED' }
  | { type: 'DEVICE_FOUND' }
  | { type: 'CONNECTION_READY' }
  | { type: 'SEND_GAME' }
  | { type: 'GAME_SENT' }
  | { type: 'DISCONNECT' }
  | { type: 'DISCONNECTED' }
  | { type: 'FAILURE'; error: Error }
  | { type: 'RESET' };

export type BleEventType = BleEvent['type'];

export interface BleTransition {
  from: BleState;
  to: BleState;
  event: BleEvent;
}

/** Overgangstabel: [huidige toestand][event] -> volgende toestand */
export const TRANSITIONS: Readonly<Record<BleState, Partial<Record<BleEventType, BleState>>>> = {
  idle: {
    CONNECT: 'requestingPermissions',
  },
  requestingPermissions: {
    PERMISSIONS_GRANTED: 'scanning',
    FAILURE: 'error',
    DISCONNECT: 'idle',
  },
  scanning: {
    DEVICE_FOUND: 'connecting',
    FAILURE: 'error', // o.a. timeout of scanfout
    DISCONNECT: 'idle',
  },
  connecting: {
    CONNECTION_READY: 'connected',
    FAILURE: 'error',
    DISCONNECT: 'disconnecting',
  },
  connected: {
    SEND_GAME: 'sendingGame',
    DISCONNECT: 'disconnecting',
    DISCONNECTED: 'idle', // verbinding onverwacht weg (bal uit / buiten bereik)
  },
  sendingGame: {
    GAME_SENT: 'connected',
    FAILURE: 'connected', // game mislukt, maar verbinding is er nog
    DISCONNECT: 'disconnecting',
    DISCONNECTED: 'idle',
  },
  disconnecting: {
    DISCONNECTED: 'idle',
  },
  error: {
    CONNECT: 'requestingPermissions', // opnieuw proberen
    RESET: 'idle',
  },
};

export class BleStateMachine {
  private current: BleState = 'idle';
  private error: Error | null = null;
  private readonly transitions = new Emitter<BleTransition>();

  constructor(private readonly debug = false) {}

  get state(): BleState {
    return this.current;
  }

  /** Laatste fout (blijft staan tot een nieuwe verbindingspoging). */
  get lastError(): Error | null {
    return this.error;
  }

  /** Mag dit event in de huidige toestand? */
  can(type: BleEventType): boolean {
    return TRANSITIONS[this.current][type] !== undefined;
  }

  /** Voer een event uit. Geeft false terug als het event niet is toegestaan. */
  send(event: BleEvent): boolean {
    const from = this.current;
    const to = TRANSITIONS[from][event.type];

    if (to === undefined) {
      if (this.debug) console.log(`[BLE] '${event.type}' genegeerd in toestand '${from}'`);
      return false;
    }

    if (event.type === 'FAILURE') this.error = event.error;
    else if (to === 'requestingPermissions') this.error = null;

    this.current = to;
    if (this.debug) console.log(`[BLE] ${from} --${event.type}--> ${to}`);
    this.transitions.emit({ from, to, event });
    return true;
  }

  onTransition(listener: (transition: BleTransition) => void): Unsubscribe {
    return this.transitions.subscribe(listener);
  }
}

/**
 * Oude, grovere toestanden voor UI-code die nog op
 * 'disconnected' | 'scanning' | 'connecting' | 'connected' controleert.
 */
export type ConnectionState = 'disconnected' | 'scanning' | 'connecting' | 'connected';

export function toConnectionState(state: BleState): ConnectionState {
  switch (state) {
    case 'requestingPermissions':
    case 'scanning':
      return 'scanning';
    case 'connecting':
      return 'connecting';
    case 'connected':
    case 'sendingGame':
      return 'connected';
    default:
      return 'disconnected';
  }
}
