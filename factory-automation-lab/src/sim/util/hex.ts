/** Hex formatting and parsing helpers shared by the protocol simulations. */

/** `hex2(10)` → "0A". */
export function hex2(byte: number): string { return (byte & 0xff).toString(16).toUpperCase().padStart(2, '0'); }

/** `hex4(0x1f)` → "001F". */
export function hex4(word: number): string { return (word & 0xffff).toString(16).toUpperCase().padStart(4, '0'); }

/** Bytes → "01 03 00 00 00 02 C4 0B". */
export function hexBytes(bytes: ArrayLike<number>, sep = ' '): string {
  return Array.from(bytes, hex2).join(sep);
}

/** Parse "01 03 00 00", "0103 0000", "0x01,0x03" … into bytes. Returns null on any invalid token. */
export function parseHexBytes(text: string): number[] | null {
  const clean = text.replace(/0x/gi, '').replace(/[\s,;:-]+/g, '');
  if (!clean.length || clean.length % 2 || /[^0-9a-f]/i.test(clean)) return null;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

/** 8-bit binary string, MSB first: `bin8(5)` → "00000101". */
export function bin8(byte: number): string { return (byte & 0xff).toString(2).padStart(8, '0'); }

/** 16-bit binary string grouped in nibbles: "0000 0000 0000 0101". */
export function bin16(word: number): string {
  return (word & 0xffff).toString(2).padStart(16, '0').replace(/(.{4})(?=.)/g, '$1 ');
}
