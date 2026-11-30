// Dhan Live Market Feed v2 binary packets (little-endian). Layouts from Dhan's v2 docs and its
// official Python SDK (dhanhq/marketfeed.py). Every packet starts with the same 8-byte header:
//   0 u8 response code · 1-2 i16 message length · 3 u8 exchange segment · 4-7 u32 security id

export const FEED_REQUEST = { subscribeFull: 21, unsubscribeFull: 22, disconnect: 12 } as const;

type Header = { segment: number; securityId: string };
export type DhanPacket =
  | (Header & { kind: 'ticker'; ltp: number; ltt: number })
  | (Header & { kind: 'quote'; ltp: number; ltt: number; volume: number; open: number; close: number; high: number; low: number })
  | (Header & { kind: 'full'; ltp: number; ltt: number; volume: number; oi: number; open: number; close: number; high: number; low: number; bid: number; ask: number })
  | (Header & { kind: 'prevClose'; prevClose: number })
  | (Header & { kind: 'oi'; oi: number })
  | (Header & { kind: 'status' })
  | (Header & { kind: 'disconnect'; code: number });

/** Packet sizes by response code (1 index, 2 ticker, 4 quote, 5 OI, 6 prev close, 7 market status, 8 full, 50 disconnect). */
const SIZE: Record<number, number> = { 1: 16, 2: 16, 4: 50, 5: 12, 6: 16, 7: 8, 8: 162, 50: 10 };

/** Parses one WebSocket message, which may carry several packets back to back. Unknown codes end parsing. */
export function parseFeedMessage(data: ArrayBuffer | ArrayBufferView): DhanPacket[] {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packets: DhanPacket[] = [];
  let at = 0;
  while (at + 8 <= view.byteLength) {
    const code = view.getUint8(at);
    const size = SIZE[code];
    if (!size || at + size > view.byteLength) break;
    const header: Header = { segment: view.getUint8(at + 3), securityId: String(view.getUint32(at + 4, true)) };
    const f32 = (o: number) => view.getFloat32(at + o, true);
    const i32 = (o: number) => view.getInt32(at + o, true);
    switch (code) {
      case 1:
      case 2:
        packets.push({ ...header, kind: 'ticker', ltp: f32(8), ltt: i32(12) });
        break;
      case 4:
        packets.push({ ...header, kind: 'quote', ltp: f32(8), ltt: i32(14), volume: i32(22), open: f32(34), close: f32(38), high: f32(42), low: f32(46) });
        break;
      case 5:
        packets.push({ ...header, kind: 'oi', oi: i32(8) });
        break;
      case 6:
        packets.push({ ...header, kind: 'prevClose', prevClose: f32(8) });
        break;
      case 7:
        packets.push({ ...header, kind: 'status' });
        break;
      case 8:
        // Note bytes 34-37 are OI here, not the day open as in the quote packet. Depth level 1 starts at 62.
        packets.push({
          ...header, kind: 'full', ltp: f32(8), ltt: i32(14), volume: i32(22), oi: i32(34),
          open: f32(46), close: f32(50), high: f32(54), low: f32(58), bid: f32(62 + 12), ask: f32(62 + 16),
        });
        break;
      case 50:
        packets.push({ ...header, kind: 'disconnect', code: view.getInt16(at + 8, true) });
        break;
    }
    at += size;
  }
  return packets;
}

/** Builds a Full subscribe/unsubscribe request (Dhan accepts at most 100 instruments per message). */
export function feedRequests(requestCode: number, segment: string, securityIds: string[]): string[] {
  const messages: string[] = [];
  for (let i = 0; i < securityIds.length; i += 100) {
    const batch = securityIds.slice(i, i + 100);
    messages.push(JSON.stringify({
      RequestCode: requestCode,
      InstrumentCount: batch.length,
      InstrumentList: batch.map(id => ({ ExchangeSegment: segment, SecurityId: id })),
    }));
  }
  return messages;
}
