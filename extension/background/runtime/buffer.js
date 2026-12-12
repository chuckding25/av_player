/**
 * Buffer polyfill —— 只实现移植代码实际用到的子集。
 *
 * 依据（对 dsh-jav-plugin 全量 grep 的结果）：
 *   静态：alloc / allocUnsafe / byteLength / concat / from / isBuffer
 *   实例：toString(enc[, start, end]) / subarray / slice / reverse / indexOf / length / [i] 读写
 *   编码：utf8 / hex / base64 / base64url / ascii / latin1
 *
 * 基类用 Uint8Array，因此 `data[i] ^= key[...]`、`.set()`、`.fill()`、
 * `.subarray()`、`.reverse()` 全部由 TypedArray 原生提供，语义与 Node 一致。
 */

const HEX = '0123456789abcdef'

function hexToBytes(text) {
  const clean = String(text)
  if (clean.length % 2 !== 0) throw new Error('Invalid hex string')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    const byte = parseInt(clean.substr(i * 2, 2), 16)
    if (Number.isNaN(byte)) throw new Error('Invalid hex string')
    out[i] = byte
  }
  return out
}

function bytesToHex(bytes, start = 0, end = bytes.length) {
  let out = ''
  for (let i = start; i < end; i += 1) {
    const b = bytes[i]
    out += HEX[(b >> 4) & 0x0f] + HEX[b & 0x0f]
  }
  return out
}

function base64ToBytes(text) {
  const clean = String(text).replace(/[-_]/g, (c) => (c === '-' ? '+' : '/'))
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

function bytesToBase64(bytes, start = 0, end = bytes.length) {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = start; i < end; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, end))
    binary += String.fromCharCode.apply(null, slice)
  }
  return btoa(binary)
}

function bytesToBase64Url(bytes, start, end) {
  return bytesToBase64(bytes, start, end).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8')

function encodeString(value, encoding) {
  const enc = String(encoding || 'utf8').toLowerCase()
  if (enc === 'utf8' || enc === 'utf-8') return utf8Encoder.encode(value)
  if (enc === 'hex') return hexToBytes(value)
  if (enc === 'base64') return base64ToBytes(value)
  if (enc === 'base64url') return base64ToBytes(value)
  if (enc === 'ascii' || enc === 'latin1' || enc === 'binary') {
    const out = new Uint8Array(value.length)
    for (let i = 0; i < value.length; i += 1) out[i] = value.charCodeAt(i) & 0xff
    return out
  }
  throw new Error('Unsupported encoding: ' + encoding)
}

function decodeBytes(bytes, encoding, start, end) {
  const enc = String(encoding || 'utf8').toLowerCase()
  const from = start === undefined ? 0 : Math.max(0, start | 0)
  const to = end === undefined ? bytes.length : Math.min(bytes.length, end | 0)
  if (enc === 'utf8' || enc === 'utf-8') return utf8Decoder.decode(bytes.subarray(from, to))
  if (enc === 'hex') return bytesToHex(bytes, from, to)
  if (enc === 'base64') return bytesToBase64(bytes, from, to)
  if (enc === 'base64url') return bytesToBase64Url(bytes, from, to)
  if (enc === 'ascii') {
    let out = ''
    for (let i = from; i < to; i += 1) out += String.fromCharCode(bytes[i] & 0x7f)
    return out
  }
  if (enc === 'latin1' || enc === 'binary') {
    let out = ''
    for (let i = from; i < to; i += 1) out += String.fromCharCode(bytes[i])
    return out
  }
  throw new Error('Unsupported encoding: ' + encoding)
}

class Buffer extends Uint8Array {
  get _isBuffer() { return true }

  toString(encoding, start, end) {
    return decodeBytes(this, encoding === undefined ? 'utf8' : encoding, start, end)
  }

  // Node 的 slice 是「视图」语义，与 subarray 等价（不是 Array.prototype.slice 的拷贝）。
  slice(start, end) {
    return this.subarray(start, end)
  }

  equals(other) {
    const b = Buffer.isBuffer(other) ? other : Buffer.from(other)
    if (b.length !== this.length) return false
    for (let i = 0; i < this.length; i += 1) if (this[i] !== b[i]) return false
    return true
  }

  indexOf(value, byteOffset = 0) {
    if (typeof value === 'number') {
      for (let i = Math.max(0, byteOffset); i < this.length; i += 1) if (this[i] === value) return i
      return -1
    }
    const needle = Buffer.isBuffer(value) ? value : Buffer.from(String(value))
    if (!needle.length) return Math.min(Math.max(0, byteOffset), this.length)
    const limit = this.length - needle.length
    for (let i = Math.max(0, byteOffset); i <= limit; i += 1) {
      let hit = true
      for (let j = 0; j < needle.length; j += 1) {
        if (this[i + j] !== needle[j]) { hit = false; break }
      }
      if (hit) return i
    }
    return -1
  }

  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    const slice = this.subarray(sourceStart, sourceEnd)
    target.set(slice, targetStart)
    return slice.length
  }

  write(text, offset = 0, length) {
    const bytes = encodeString(String(text), 'utf8')
    const max = length === undefined ? bytes.length : Math.min(length, bytes.length)
    this.set(bytes.subarray(0, max), offset)
    return max
  }

  // 从 Buffer 切出一个同类型的 Buffer 视图（subarray 会退化成 Uint8Array）
  subarray(start, end) {
    const view = Uint8Array.prototype.subarray.call(this, start, end)
    return asBuffer(view)
  }
}

function asBuffer(view) {
  if (view instanceof Buffer) return view
  Object.setPrototypeOf(view, Buffer.prototype)
  return view
}

function fromArrayLike(source, byteOffset, length) {
  if (source instanceof ArrayBuffer) {
    return asBuffer(new Uint8Array(source, byteOffset || 0, length === undefined ? source.byteLength - (byteOffset || 0) : length))
  }
  if (ArrayBuffer.isView(source)) {
    return asBuffer(new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)))
  }
  if (Array.isArray(source)) return asBuffer(Uint8Array.from(source))
  if (source && typeof source === 'object' && typeof source.length === 'number') {
    return asBuffer(Uint8Array.from(source))
  }
  return asBuffer(new Uint8Array(0))
}

Buffer.from = function from(source, encodingOrOffset, length) {
  if (typeof source === 'string') return asBuffer(encodeString(source, encodingOrOffset))
  return fromArrayLike(source, encodingOrOffset, length)
}

Buffer.alloc = function alloc(size, fill) {
  const out = asBuffer(new Uint8Array(size))
  if (fill !== undefined) out.fill(typeof fill === 'string' ? fill.charCodeAt(0) : fill)
  return out
}

// 浏览器里没有「未初始化内存」这回事：Uint8Array 自带清零，语义安全。
Buffer.allocUnsafe = function allocUnsafe(size) {
  return asBuffer(new Uint8Array(size))
}

Buffer.concat = function concat(list, totalLength) {
  const parts = list.map((item) => (item instanceof Uint8Array ? item : Buffer.from(item)))
  const total = totalLength === undefined
    ? parts.reduce((sum, part) => sum + part.length, 0)
    : totalLength
  const out = asBuffer(new Uint8Array(total))
  let offset = 0
  for (const part of parts) {
    if (offset >= total) break
    const take = Math.min(part.length, total - offset)
    out.set(part.subarray(0, take), offset)
    offset += take
  }
  return out
}

Buffer.byteLength = function byteLength(value, encoding) {
  if (typeof value !== 'string') return value && value.byteLength !== undefined ? value.byteLength : 0
  return encodeString(value, encoding).length
}

Buffer.isBuffer = function isBuffer(value) {
  return value instanceof Buffer
}

Buffer.poolSize = 8192

export { Buffer }
export default Buffer
