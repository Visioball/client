/**
 * GameTransfer.ts  (src/ble/GameTransfer.ts)
 *
 * Stuurt een Game-JSON in stukjes (chunks) naar de bal.
 *
 * Protocol op de GAME-characteristic (elk bericht begint met 1 teken):
 *   'B' + lengte in bytes   -> begin van een game
 *   'D' + data              -> een stukje van de JSON (herhaald)
 *   'E'                     -> einde, de bal controleert de lengte
 *
 * Deze klasse weet niets van BLE zelf: hij krijgt een FrameWriter mee.
 * Daardoor kun je hem los testen (bijv. met Jest) zonder echte bal.
 */

import { Buffer } from 'buffer';
import { ATT_OVERHEAD } from './BleConstants';
import { Game } from './gameTypes';

export type FrameType = 'B' | 'D' | 'E';
export type FrameWriter = (frame: Buffer) => Promise<void>;
export type ProgressCallback = (sentBytes: number, totalBytes: number) => void;

/** 1 byte voor ons eigen type-teken ('B', 'D' of 'E') */
const FRAME_HEADER_SIZE = 1;

export class GameTransfer {
  constructor(private readonly writeFrame: FrameWriter) {}

  /** Hoeveel bytes JSON er in één 'D'-frame passen bij deze MTU. */
  static chunkSizeFor(mtu: number): number {
    return Math.max(1, mtu - ATT_OVERHEAD - FRAME_HEADER_SIZE);
  }

  static encodeFrame(type: FrameType, body: Uint8Array = Buffer.alloc(0)): Buffer {
    return Buffer.concat([Buffer.from(type, 'ascii'), body]);
  }

  async send(game: Game, mtu: number, onProgress?: ProgressCallback): Promise<void> {
    // Werk met bytes (niet tekens), zodat ook speciale tekens goed gaan
    const payload = Buffer.from(JSON.stringify(game), 'utf-8');
    const chunkSize = GameTransfer.chunkSizeFor(mtu);

    await this.writeFrame(
      GameTransfer.encodeFrame('B', Buffer.from(String(payload.length), 'ascii'))
    );

    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      await this.writeFrame(
        GameTransfer.encodeFrame('D', payload.subarray(offset, offset + chunkSize))
      );
      onProgress?.(Math.min(offset + chunkSize, payload.length), payload.length);
    }

    await this.writeFrame(GameTransfer.encodeFrame('E'));
  }
}
