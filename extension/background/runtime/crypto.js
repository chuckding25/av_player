/**
 * node:crypto 垫片 —— 覆盖移植代码实际用到的 API。
 *
 * 依据（对 dsh-jav-plugin 全量 grep）：
 *   createHash('md5' | 'sha256')          JavDB 签名、字幕令牌
 *   createHmac('sha256', key)             字幕令牌签名
 *   timingSafeEqual(a, b)                 字幕令牌校验
 *   randomBytes(n) / randomUUID()         115 会话、设备指纹
 *   createPublicKey({ format: 'jwk' }) + 115 云下载的 RSA 加密
 *   publicEncrypt({ padding: RSA_PKCS1_PADDING })
 *   constants.RSA_PKCS1_PADDING
 *
 * 说明：WebCrypto（crypto.subtle）是异步的，而原代码是同步调用（createHash().update().digest()），
 * 因此哈希与 HMAC 用纯 JS 同步实现；RSA 公钥加密也用 BigInt 同步实现（只需公钥运算）。
 */

import { Buffer } from './buffer.js'

// ===== MD5（RFC 1321）=====

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]
const MD5_K = (() => {
  const k = new Uint32Array(64)
  for (let i = 0; i < 64; i += 1) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0
  return k
})()

function md5(bytes) {
  const bitLen = bytes.length * 8
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 8, bitLen >>> 0, true)
  dv.setUint32(padded.length - 4, Math.floor(bitLen / 4294967296), true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476
  const M = new Uint32Array(16)

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) M[i] = dv.getUint32(off + i * 4, true)
    let A = a0
    let B = b0
    let C = c0
    let D = d0
    for (let i = 0; i < 64; i += 1) {
      let F
      let g
      if (i < 16) { F = (B & C) | (~B & D); g = i }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16 }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * i) % 16 }
      F = (F + A + MD5_K[i] + M[g]) >>> 0
      A = D
      D = C
      C = B
      B = (B + ((F << MD5_S[i]) | (F >>> (32 - MD5_S[i])))) >>> 0
    }
    a0 = (a0 + A) >>> 0
    b0 = (b0 + B) >>> 0
    c0 = (c0 + C) >>> 0
    d0 = (d0 + D) >>> 0
  }

  const out = new Uint8Array(16)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, a0, true)
  odv.setUint32(4, b0, true)
  odv.setUint32(8, c0, true)
  odv.setUint32(12, d0, true)
  return out
}

// ===== SHA-256（FIPS 180-4）=====

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr32(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

function sha256(bytes) {
  const bitLen = bytes.length * 8
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296))
  dv.setUint32(padded.length - 4, bitLen >>> 0)

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const W = new Uint32Array(64)

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(W[i - 15], 7) ^ rotr32(W[i - 15], 18) ^ (W[i - 15] >>> 3)
      const s1 = rotr32(W[i - 2], 17) ^ rotr32(W[i - 2], 19) ^ (W[i - 2] >>> 10)
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0
    }
    let a = H[0]
    let b = H[1]
    let c = H[2]
    let d = H[3]
    let e = H[4]
    let f = H[5]
    let g = H[6]
    let h = H[7]
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }

  const out = new Uint8Array(32)
  const odv = new DataView(out.buffer)
  for (let i = 0; i < 8; i += 1) odv.setUint32(i * 4, H[i])
  return out
}


// ===== SHA-1（FIPS 180-4）=====

function rotl32(x, n) {
  return ((x << n) | (x >>> (32 - n))) >>> 0
}

function sha1(bytes) {
  const bitLen = bytes.length * 8
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 4294967296))
  dv.setUint32(padded.length - 4, bitLen >>> 0)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const W = new Uint32Array(80)

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 80; i += 1) W[i] = rotl32(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1)
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    for (let i = 0; i < 80; i += 1) {
      let f
      let k
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999 }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1 }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc }
      else { f = b ^ c ^ d; k = 0xca62c1d6 }
      const temp = (rotl32(a, 5) + f + e + k + W[i]) >>> 0
      e = d
      d = c
      c = rotl32(b, 30)
      b = a
      a = temp
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  const out = new Uint8Array(20)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, h0)
  odv.setUint32(4, h1)
  odv.setUint32(8, h2)
  odv.setUint32(12, h3)
  odv.setUint32(16, h4)
  return out
}

// ===== AES-128（FIPS-197，纯 JS 同步实现；上传协议只需要 CBC）=====

function gfMul(a, b) {
  let p = 0
  let x = a
  let y = b
  for (let i = 0; i < 8; i += 1) {
    if (y & 1) p ^= x
    const high = x & 0x80
    x = (x << 1) & 0xff
    if (high) x ^= 0x1b
    y >>= 1
  }
  return p & 0xff
}

function gfPow(base, exponent) {
  let result = 1
  let b = base
  let e = exponent
  while (e > 0) {
    if (e & 1) result = gfMul(result, b)
    b = gfMul(b, b)
    e >>= 1
  }
  return result
}

function rotl8(x, n) {
  return ((x << n) | (x >>> (8 - n))) & 0xff
}

const AES_SBOX = (() => {
  const table = new Uint8Array(256)
  for (let i = 0; i < 256; i += 1) {
    const inv = i ? gfPow(i, 254) : 0
    table[i] = (inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63) & 0xff
  }
  return table
})()

const AES_INV_SBOX = (() => {
  const table = new Uint8Array(256)
  for (let i = 0; i < 256; i += 1) table[AES_SBOX[i]] = i
  return table
})()

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]

function aesExpandKey(key) {
  if (key.length !== 16) throw new Error('AES-128 key must be 16 bytes')
  const words = []
  for (let i = 0; i < 4; i += 1) words.push([key[i * 4], key[i * 4 + 1], key[i * 4 + 2], key[i * 4 + 3]])
  for (let i = 4; i < 44; i += 1) {
    let temp = words[i - 1].slice()
    if (i % 4 === 0) {
      temp = [temp[1], temp[2], temp[3], temp[0]]
      for (let j = 0; j < 4; j += 1) temp[j] = AES_SBOX[temp[j]]
      temp[0] ^= AES_RCON[i / 4 - 1]
    }
    const prev = words[i - 4]
    words.push([prev[0] ^ temp[0], prev[1] ^ temp[1], prev[2] ^ temp[2], prev[3] ^ temp[3]])
  }
  return words
}

function aesAddRoundKey(state, words, round) {
  for (let c = 0; c < 4; c += 1) {
    const word = words[round * 4 + c]
    for (let r = 0; r < 4; r += 1) state[c * 4 + r] ^= word[r]
  }
}

function aesSubBytes(state, inverse = false) {
  const table = inverse ? AES_INV_SBOX : AES_SBOX
  for (let i = 0; i < 16; i += 1) state[i] = table[state[i]]
}

function aesShiftRows(state, inverse = false) {
  for (let r = 1; r < 4; r += 1) {
    const row = [state[r], state[r + 4], state[r + 8], state[r + 12]]
    const shift = inverse ? (4 - r) : r
    const rotated = row.slice(shift).concat(row.slice(0, shift))
    for (let c = 0; c < 4; c += 1) state[r + c * 4] = rotated[c]
  }
}

function aesMixColumns(state, inverse = false) {
  for (let c = 0; c < 4; c += 1) {
    const i = c * 4
    const a0 = state[i]
    const a1 = state[i + 1]
    const a2 = state[i + 2]
    const a3 = state[i + 3]
    if (!inverse) {
      state[i] = gfMul(a0, 2) ^ gfMul(a1, 3) ^ a2 ^ a3
      state[i + 1] = a0 ^ gfMul(a1, 2) ^ gfMul(a2, 3) ^ a3
      state[i + 2] = a0 ^ a1 ^ gfMul(a2, 2) ^ gfMul(a3, 3)
      state[i + 3] = gfMul(a0, 3) ^ a1 ^ a2 ^ gfMul(a3, 2)
    } else {
      state[i] = gfMul(a0, 14) ^ gfMul(a1, 11) ^ gfMul(a2, 13) ^ gfMul(a3, 9)
      state[i + 1] = gfMul(a0, 9) ^ gfMul(a1, 14) ^ gfMul(a2, 11) ^ gfMul(a3, 13)
      state[i + 2] = gfMul(a0, 13) ^ gfMul(a1, 9) ^ gfMul(a2, 14) ^ gfMul(a3, 11)
      state[i + 3] = gfMul(a0, 11) ^ gfMul(a1, 13) ^ gfMul(a2, 9) ^ gfMul(a3, 14)
    }
  }
}

function aesEncryptBlock(block, words) {
  const state = Array.from(block)
  aesAddRoundKey(state, words, 0)
  for (let round = 1; round <= 9; round += 1) {
    aesSubBytes(state)
    aesShiftRows(state)
    aesMixColumns(state)
    aesAddRoundKey(state, words, round)
  }
  aesSubBytes(state)
  aesShiftRows(state)
  aesAddRoundKey(state, words, 10)
  return Uint8Array.from(state)
}

function aesDecryptBlock(block, words) {
  const state = Array.from(block)
  aesAddRoundKey(state, words, 10)
  for (let round = 9; round >= 1; round -= 1) {
    aesShiftRows(state, true)
    aesSubBytes(state, true)
    aesAddRoundKey(state, words, round)
    aesMixColumns(state, true)
  }
  aesShiftRows(state, true)
  aesSubBytes(state, true)
  aesAddRoundKey(state, words, 0)
  return Uint8Array.from(state)
}

class AesCbc {
  constructor(key, iv, encrypt) {
    this.words = aesExpandKey(toBytes(key))
    this.iv = toBytes(iv)
    this.encrypt = encrypt
    this.pending = new Uint8Array(0)
    this.autoPadding = true
  }

  setAutoPadding(value) {
    this.autoPadding = value !== false
    return this
  }

  update(data) {
    const input = toBytes(data)
    const merged = new Uint8Array(this.pending.length + input.length)
    merged.set(this.pending)
    merged.set(input, this.pending.length)
    const usable = merged.length - (merged.length % 16)
    const out = new Uint8Array(usable)
    let prev = this.iv
    for (let offset = 0; offset < usable; offset += 16) {
      const block = merged.subarray(offset, offset + 16)
      let result
      if (this.encrypt) {
        const xored = new Uint8Array(16)
        for (let i = 0; i < 16; i += 1) xored[i] = block[i] ^ prev[i]
        result = aesEncryptBlock(xored, this.words)
        prev = result
      } else {
        const decrypted = aesDecryptBlock(block, this.words)
        result = new Uint8Array(16)
        for (let i = 0; i < 16; i += 1) result[i] = decrypted[i] ^ prev[i]
        prev = block
      }
      out.set(result, offset)
    }
    this.pending = merged.slice(usable)
    this.iv = prev
    return Buffer.from(out)
  }

  final() {
    if (!this.pending.length) return Buffer.from(new Uint8Array(0))
    if (!this.autoPadding) throw new Error('AES 数据不是 16 字节对齐')
    if (this.encrypt) {
      const pad = 16 - this.pending.length
      const block = new Uint8Array(16)
      block.set(this.pending)
      block.fill(pad, this.pending.length)
      const xored = new Uint8Array(16)
      for (let i = 0; i < 16; i += 1) xored[i] = block[i] ^ this.iv[i]
      const result = aesEncryptBlock(xored, this.words)
      this.pending = new Uint8Array(0)
      return Buffer.from(result)
    }
    throw new Error('AES 解密数据不是 16 字节对齐')
  }
}

function createCipheriv(algorithm, key, iv) {
  if (String(algorithm).toLowerCase() !== 'aes-128-cbc') throw new Error('Unsupported cipher: ' + algorithm)
  return new AesCbc(key, iv, true)
}

function createDecipheriv(algorithm, key, iv) {
  if (String(algorithm).toLowerCase() !== 'aes-128-cbc') throw new Error('Unsupported cipher: ' + algorithm)
  return new AesCbc(key, iv, false)
}

// ===== Hash / Hmac 对象 =====

function toBytes(input, encoding) {
  if (input instanceof Uint8Array) return input
  return Buffer.from(String(input), encoding)
}

class Hash {
  constructor(algorithm) {
    const name = String(algorithm).toLowerCase().replace('-', '')
    if (name !== 'md5' && name !== 'sha256' && name !== 'sha1') {
      throw new Error('Unsupported hash algorithm: ' + algorithm)
    }
    this._name = name
    this._chunks = []
  }

  update(data, encoding) {
    this._chunks.push(toBytes(data, encoding))
    return this
  }

  digest(encoding) {
    const total = this._chunks.reduce((sum, c) => sum + c.length, 0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of this._chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    const out = this._name === 'md5' ? md5(merged) : this._name === 'sha1' ? sha1(merged) : sha256(merged)
    this._chunks = []
    return encoding ? Buffer.from(out).toString(encoding) : Buffer.from(out)
  }
}

class Hmac {
  constructor(algorithm, key) {
    const name = String(algorithm).toLowerCase().replace('-', '')
    if (name !== 'sha256' && name !== 'sha1') throw new Error('Unsupported hmac algorithm: ' + algorithm)
    this._name = name
    this._key = toBytes(key)
  }

  update(data, encoding) {
    this._data = toBytes(data, encoding)
    return this
  }

  digest(encoding) {
    const BLOCK = 64
    const hash = this._name === 'sha1' ? sha1 : sha256
    let key = this._key
    if (key.length > BLOCK) key = hash(key)
    const padded = new Uint8Array(BLOCK)
    padded.set(key)

    const inner = new Uint8Array(BLOCK)
    const outer = new Uint8Array(BLOCK)
    for (let i = 0; i < BLOCK; i += 1) {
      inner[i] = padded[i] ^ 0x36
      outer[i] = padded[i] ^ 0x5c
    }

    const data = this._data || new Uint8Array(0)
    const innerInput = new Uint8Array(BLOCK + data.length)
    innerInput.set(inner)
    innerInput.set(data, BLOCK)
    const innerHash = hash(innerInput)

    const outerInput = new Uint8Array(BLOCK + innerHash.length)
    outerInput.set(outer)
    outerInput.set(innerHash, BLOCK)
    const out = hash(outerInput)

    return encoding ? Buffer.from(out).toString(encoding) : Buffer.from(out)
  }
}

// ===== 随机 =====

function randomBytes(size) {
  const out = new Uint8Array(size)
  crypto.getRandomValues(out)
  return Buffer.from(out)
}

function randomUUID() {
  return crypto.randomUUID()
}

// ===== RSA 公钥加密（PKCS#1 v1.5）=====

const RSA_PKCS1_PADDING = 1

function modPow(base, exponent, modulus) {
  let result = 1n
  let b = base % modulus
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus
    b = (b * b) % modulus
    e >>= 1n
  }
  return result
}

function bigIntFromBytes(bytes) {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex ? BigInt('0x' + hex) : 0n
}

function bytesFromBigInt(value, size) {
  let hex = value.toString(16)
  if (hex.length % 2) hex = '0' + hex
  const raw = new Uint8Array(hex.length / 2)
  for (let i = 0; i < raw.length; i += 1) raw[i] = parseInt(hex.substr(i * 2, 2), 16)
  if (raw.length === size) return raw
  const out = new Uint8Array(size)
  if (raw.length > size) out.set(raw.subarray(raw.length - size))
  else out.set(raw, size - raw.length)
  return out
}

function createPublicKey(options) {
  const key = options && options.key !== undefined ? options.key : options
  const jwk = key && key.key !== undefined ? key.key : key
  if (!jwk || !jwk.n || !jwk.e) throw new Error('不支持的公钥格式')
  const n = bigIntFromBytes(Buffer.from(jwk.n, 'base64url'))
  const e = bigIntFromBytes(Buffer.from(jwk.e, 'base64url'))
  return { type: 'public', kty: 'RSA', n, e, _jwk: jwk }
}

function publicEncrypt(options, data) {
  const key = options && options.key ? options.key : options
  const padding = (options && options.padding) !== undefined ? options.padding : RSA_PKCS1_PADDING
  if (padding !== RSA_PKCS1_PADDING) throw new Error('仅支持 RSA_PKCS1_PADDING')
  if (!key || !key.n || !key.e) throw new Error('无效的 RSA 公钥')

  const bytes = toBytes(data)
  const keyBytes = Math.ceil(key.n.toString(16).length / 2)
  const maxChunk = keyBytes - 11
  const parts = []
  for (let offset = 0; offset < bytes.length; offset += maxChunk) {
    const chunk = bytes.subarray(offset, offset + maxChunk)
    const padLen = keyBytes - 3 - chunk.length
    if (padLen < 8) throw new Error('RSA 明文过长')
    const ps = new Uint8Array(padLen)
    crypto.getRandomValues(ps)
    for (let i = 0; i < ps.length; i += 1) if (ps[i] === 0) ps[i] = 1
    const em = new Uint8Array(keyBytes)
    em[0] = 0x00
    em[1] = 0x02
    em.set(ps, 2)
    em[2 + padLen] = 0x00
    em.set(chunk, 3 + padLen)
    const m = bigIntFromBytes(em)
    const c = modPow(m, key.e, key.n)
    parts.push(bytesFromBigInt(c, keyBytes))
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return Buffer.from(out)
}

// ===== 常量导出 =====

function timingSafeEqual(a, b) {
  const left = toBytes(a)
  const right = toBytes(b)
  if (left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i]
  return diff === 0
}

export function createHash(algorithm) { return new Hash(algorithm) }
export function createHmac(algorithm, key) { return new Hmac(algorithm, key) }
export { createCipheriv, createDecipheriv }

const cryptoApi = {
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  createPublicKey,
  publicEncrypt,
  timingSafeEqual,
  constants: { RSA_PKCS1_PADDING },
}

export default cryptoApi
export { randomBytes, randomUUID, createPublicKey, publicEncrypt, timingSafeEqual, RSA_PKCS1_PADDING }
export const constants = { RSA_PKCS1_PADDING }
