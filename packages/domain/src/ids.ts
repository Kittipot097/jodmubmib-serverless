// Document ids are ULIDs (https://github.com/ulid/spec): 48-bit millisecond time + 80 random bits,
// Crockford base32. They sort by creation time as plain strings, which is what makes
// `SK = DOC#<id>` list a user's receipts newest-first (docs/data-model.md).
// Pure: the caller passes the time and the random bytes.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_CHARS = 10;
const RANDOM_BYTES = 10;

export function documentId(timeMs: number, random: Uint8Array): string {
  if (!Number.isInteger(timeMs) || timeMs < 0 || timeMs > 2 ** 48 - 1) throw new RangeError("timeMs out of range");
  if (random.length !== RANDOM_BYTES) throw new RangeError(`random must be ${RANDOM_BYTES} bytes`);

  let time = "";
  let t = timeMs;
  for (let i = 0; i < TIME_CHARS; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }

  // 80 bits → 16 base32 characters, 5 bits at a time.
  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    rand = ALPHABET[Number(bits & 31n)] + rand;
    bits >>= 5n;
  }
  return time + rand;
}
