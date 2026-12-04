import { createHash } from "node:crypto";

// Same mainnet rules as persepolis_app/src/lib/BtcAddress.mo.
// Bech32 and bech32m come back lowercase. Base58 keeps its checksum case.

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

function hasMixedCase(text) {
  return /[a-z]/.test(text) && /[A-Z]/.test(text);
}

function bech32Value(character) {
  const index = BECH32_CHARSET.indexOf(character);
  return index === -1 ? null : index;
}

function polymod(values) {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ value) >>> 0;
    for (let i = 0; i < GENERATOR.length; i += 1) {
      if ((top >>> i) & 1) chk = (chk ^ GENERATOR[i]) >>> 0;
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const values = [];
  for (const character of hrp) values.push(character.charCodeAt(0) >> 5);
  values.push(0);
  for (const character of hrp) values.push(character.charCodeAt(0) & 31);
  return values;
}

function convertBits(data) {
  const maxv = 0xff;
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const value of data) {
    if (value > 31) return null;
    acc = ((acc << 5) | value) & 0xfff;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & maxv);
    }
  }
  const padShift = bits < 8 ? 8 - bits : 0;
  if (bits >= 5 || ((acc << padShift) & maxv) !== 0) return null;
  return out;
}

function decodeBech32(lowered) {
  if (lowered.length < 14 || lowered.length > 90) return null;
  if (!lowered.startsWith("bc1")) return null;
  const dataText = lowered.slice(3);
  if (dataText.length < 7) return null;

  const values = [];
  for (const character of dataText) {
    const value = bech32Value(character);
    if (value == null) return null;
    values.push(value);
  }
  const version = values[0];
  if (version > 16) return null;

  const expanded = hrpExpand("bc").concat(values);
  const checksum = polymod(expanded);
  const expected = version === 0 ? BECH32_CONST : BECH32M_CONST;
  if (checksum !== expected) return null;
  if (values.length < 7) return null;

  const program = convertBits(values.slice(1, values.length - 6));
  if (program == null) return null;
  const lengthOk = version === 0 ? program.length === 20 || program.length === 32 : program.length >= 2 && program.length <= 40;
  if (!lengthOk) return null;
  return lowered;
}

function decodeBase58(text) {
  if (text.length < 26 || text.length > 35) return null;

  let zeros = 0;
  for (const character of text) {
    if (character === "1") zeros += 1;
    else break;
  }

  let num = 0n;
  for (let i = zeros; i < text.length; i += 1) {
    const digit = BASE58_ALPHABET.indexOf(text[i]);
    if (digit === -1) return null;
    num = num * 58n + BigInt(digit);
  }

  const little = [];
  while (num > 0n) {
    little.push(Number(num % 256n));
    num /= 256n;
  }
  const payloadLen = zeros + little.length;
  if (payloadLen !== 25) return null;

  const payload = new Uint8Array(payloadLen);
  for (let i = 0; i < little.length; i += 1) {
    payload[zeros + i] = little[little.length - 1 - i];
  }
  const version = payload[0];
  if (version !== 0 && version !== 5) return null;

  const digest = createHash("sha256").update(createHash("sha256").update(payload.subarray(0, 21)).digest()).digest();
  for (let i = 0; i < 4; i += 1) {
    if (payload[21 + i] !== digest[i]) return null;
  }
  return text;
}

export function canonicalAddress(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > 128) return null;
  const lowered = text.toLowerCase();
  if (lowered.startsWith("bc1") || lowered.startsWith("tb1") || lowered.startsWith("bcrt1")) {
    if (hasMixedCase(text) || !lowered.startsWith("bc1")) return null;
    return decodeBech32(lowered);
  }
  return decodeBase58(text);
}
