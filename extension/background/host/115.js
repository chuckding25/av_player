/**
 * 115 网盘集成（宿主侧）
 *
 * 说明：
 * - 115 官方 Open API 处于暂停/调整状态，这里使用网页版接口；
 * - Cookie 只保存在宿主侧，不下发客户端；
 * - 播放统一通过 /plugins/dsh-jav/115/stream?token=... 代理；
 * - 删除默认移入回收站，彻底删除需要二次确认；
 * - 这个模块不依赖第三方 npm 包。
 */

import crypto from '../runtime/crypto.js'
import { fs, path, process } from '../runtime/node-shim.js'
import { Buffer } from '../runtime/buffer.js'
import { fetchWithHeaders } from '../header-inject.js'
import { searchSubtitles, fetchSubtitleByToken } from './subtitles.js'

export const STREAM_PREFIX = '/plugins/dsh-jav/115/stream'

const UA_115 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 115Browser/27.0.6.3'
const REFERER_115 = 'https://115.com/'
const ORIGIN_115 = 'https://115.com'
const DEFAULT_SECURITY_KEY = '000000'
const M115_APP_VERSION = '36.2.28'
// 115 请求最小间隔（毫秒）。400ms 相当于最多 2.5 次/秒，
// 比网页版正常操作还保守，能显著降低风控命中率。
const MIN_REQUEST_GAP_MS = 400

const M115_MODULUS_HEX =
  '8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b86021' +
  '36477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad633' +
  '8c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f1' +
  '0a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683'
const M115_N = BigInt('0x' + M115_MODULUS_HEX)
const M115_E = 0x10001n
const M115_KEY_LENGTH = 128
const M115_XOR_KEY_SEED = Buffer.from([
  0xf0, 0xe5, 0x69, 0xae, 0xbf, 0xdc, 0xbf, 0x8a,
  0x1a, 0x45, 0xe8, 0xbe, 0x7d, 0xa6, 0x73, 0xb8,
  0xde, 0x8f, 0xe7, 0xc4, 0x45, 0xda, 0x86, 0xc4,
  0x9b, 0x64, 0x8b, 0x14, 0x6a, 0xb4, 0xf1, 0xaa,
  0x38, 0x01, 0x35, 0x9e, 0x26, 0x69, 0x2c, 0x86,
  0x00, 0x6b, 0x4f, 0xa5, 0x36, 0x34, 0x62, 0xa6,
  0x2a, 0x96, 0x68, 0x18, 0xf2, 0x4a, 0xfd, 0xbd,
  0x6b, 0x97, 0x8f, 0x4d, 0x8f, 0x89, 0x13, 0xb7,
  0x6c, 0x8e, 0x93, 0xed, 0x0e, 0x0d, 0x48, 0x3e,
  0xd7, 0x2f, 0x88, 0xd8, 0xfe, 0xfe, 0x7e, 0x86,
  0x50, 0x95, 0x4f, 0xd1, 0xeb, 0x83, 0x26, 0x34,
  0xdb, 0x66, 0x7b, 0x9c, 0x7e, 0x9d, 0x7a, 0x81,
  0x32, 0xea, 0xb6, 0x33, 0xde, 0x3a, 0xa9, 0x59,
  0x34, 0x66, 0x3b, 0xaa, 0xba, 0x81, 0x60, 0x48,
  0xb9, 0xd5, 0x81, 0x9c, 0xf8, 0x6c, 0x84, 0x77,
  0xff, 0x54, 0x78, 0x26, 0x5f, 0xbe, 0xe8, 0x1e,
  0x36, 0x9f, 0x34, 0x80, 0x5c, 0x45, 0x2c, 0x9b,
  0x76, 0xd5, 0x1b, 0x8f, 0xcc, 0xc3, 0xb8, 0xf5,
])
const M115_XOR_CLIENT_KEY = Buffer.from([
  0x78, 0x06, 0xad, 0x4c, 0x33, 0x86, 0x5d, 0x18, 0x4c, 0x01, 0x3f, 0x46,
])
// 云下载 lixianssp 的请求格式：16 字节全 0 前缀 + 固定 4 字节密钥。
// 与 p115cipher 的 rsa_encrypt 保持一致（2026-11 校验通过）。
const M115_RAND_KEY = Buffer.alloc(16)
const M115_APP_KEY = Buffer.from([0x8d, 0xa5, 0xa5, 0x8d])
const M115_PUBLIC_KEY = crypto.createPublicKey({
  key: {
    kty: 'RSA',
    n: Buffer.from(M115_MODULUS_HEX, 'hex').toString('base64url'),
    e: Buffer.from([0x01, 0x00, 0x01]).toString('base64url'),
  },
  format: 'jwk',
})

function m115ModPow(base, exponent, modulus) {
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

function m115XorTransform(data, key) {
  const mod = data.length % 4
  for (let i = 0; i < mod; i += 1) data[i] ^= key[i % key.length]
  for (let i = mod; i < data.length; i += 1) data[i] ^= key[(i - mod) % key.length]
}

function m115DeriveKey(seed, size) {
  const key = Buffer.alloc(size)
  for (let i = 0; i < size; i += 1) {
    key[i] = ((seed[i] + M115_XOR_KEY_SEED[size * i]) & 0xff) ^ M115_XOR_KEY_SEED[size * (size - i - 1)]
  }
  return key
}

function m115RsaEncrypt(input) {
  const chunks = []
  const maxChunk = M115_KEY_LENGTH - 11
  for (let offset = 0; offset < input.length; offset += maxChunk) {
    chunks.push(crypto.publicEncrypt(
      { key: M115_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING },
      input.subarray(offset, offset + maxChunk),
    ))
  }
  return Buffer.concat(chunks)
}

function m115RsaDecrypt(input) {
  const chunks = []
  for (let offset = 0; offset < input.length; offset += M115_KEY_LENGTH) {
    const chunk = input.subarray(offset, offset + M115_KEY_LENGTH)
    if (!chunk.length) continue
    const msg = BigInt('0x' + (chunk.toString('hex') || '0'))
    const decrypted = m115ModPow(msg, M115_E, M115_N)
    let hex = decrypted.toString(16)
    if (hex.length % 2) hex = '0' + hex
    const bytes = Buffer.from(hex, 'hex')
    let zeroAt = 1
    while (zeroAt < bytes.length && bytes[zeroAt] !== 0) zeroAt += 1
    if (zeroAt < bytes.length) chunks.push(bytes.subarray(zeroAt + 1))
  }
  return Buffer.concat(chunks)
}

// 注意：m115 的 Encode 是“客户端 -> 115 服务端”，Decode 是“115 服务端 -> 客户端”。
// 请求格式：rsa( 16 字节全 0 前缀 + xor(reverse(xor(json, 4 字节固定密钥)), 12 字节常量) )
function m115Encode(textValue) {
  const input = Buffer.isBuffer(textValue) ? textValue : Buffer.from(String(textValue), 'utf8')
  const payload = Buffer.from(input)
  m115XorTransform(payload, M115_APP_KEY)
  payload.reverse()
  m115XorTransform(payload, M115_XOR_CLIENT_KEY)
  return m115RsaEncrypt(Buffer.concat([M115_RAND_KEY, payload])).toString('base64')
}

function m115Decode(encoded) {
  const decrypted = m115RsaDecrypt(Buffer.from(String(encoded || ''), 'base64'))
  if (decrypted.length < 16) return ''
  const payload = Buffer.from(decrypted.subarray(16))
  m115XorTransform(payload, m115DeriveKey(decrypted.subarray(0, 16), 12))
  payload.reverse()
  m115XorTransform(payload, M115_APP_KEY)
  return payload.toString('utf8')
}

// 旧版 m115（随机 16 字节前缀 + deriveKey），仍用于 proapi 的 chrome/downurl 兜底。
function m115EncodeLegacy(textValue, key) {
  const input = Buffer.isBuffer(textValue) ? textValue : Buffer.from(String(textValue), 'utf8')
  const buffer = Buffer.concat([key, input])
  const payload = buffer.subarray(16)
  m115XorTransform(payload, m115DeriveKey(key, 4))
  payload.reverse()
  m115XorTransform(payload, M115_XOR_CLIENT_KEY)
  return m115RsaEncrypt(buffer).toString('base64')
}

function m115DecodeLegacy(encoded, key) {
  const decrypted = m115RsaDecrypt(Buffer.from(String(encoded || ''), 'base64'))
  if (decrypted.length < 16) return ''
  const payload = Buffer.from(decrypted.subarray(16))
  m115XorTransform(payload, m115DeriveKey(decrypted.subarray(0, 16), 12))
  payload.reverse()
  m115XorTransform(payload, m115DeriveKey(key, 4))
  return payload.toString('utf8')
}

// ===== 文件上传（uplb 4.0）=====
// 115 网页版上传协议：k_ec 是带时间戳与 CRC 的公钥 token，请求体是 AES-128-CBC
// 加密的 urlencoded 表单，响应再用同一对固定 key/iv 解密并做 LZ4 解压。
// 算法来自社区实现 p115client/p115cipher，2026-12 核对。
const UPLOAD_APP_VERSION = '36.2.28'
const UPLOAD_AES_KEY = Buffer.from('fb1a19d652f5aaf7bc651d0f69bf422f', 'hex')
const UPLOAD_AES_IV = Buffer.from('69bf422f49960550a0ad44ec3446cb4c', 'hex')
const UPLOAD_AES_PUBKEY = Buffer.from([
  0x1d, 0x03, 0x0e, 0x80, 0xa1, 0x78, 0xdc, 0xee, 0xce, 0xcd, 0xa3, 0x77, 0xde, 0x12, 0x8d, 0x8e,
  0xd9, 0xdd, 0xcf, 0x55, 0xae, 0x61, 0xed, 0x46, 0xea, 0x12, 0x1a, 0x1c, 0xfc, 0x81,
])
const UPLOAD_CRC_SALT = Buffer.from('^j>WD3Kr?J2gLFjD4W2y@', 'utf8')
const UPLOAD_MD5_SALT = 'Qclm8MGWUv59TnrR0XPg'
const UPLOAD_UA = `Mozilla/5.0 115disk/${UPLOAD_APP_VERSION} 115Browser/${UPLOAD_APP_VERSION} 115wangpan_android/${UPLOAD_APP_VERSION}`
const UPLOAD_MAX_SUBTITLE_BYTES = 2 * 1024 * 1024

const CRC32_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let j = 0; j < 8; j += 1) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pkcs7Pad(data) {
  const pad = (16 - (data.length % 16)) % 16
  if (!pad) return data
  return Buffer.concat([data, Buffer.alloc(pad, pad)])
}

function pkcs7Unpad(data) {
  if (!data.length) return data
  const pad = data[data.length - 1]
  if (pad > 0 && pad < 16 && data.subarray(data.length - pad).every((byte) => byte === pad)) {
    return data.subarray(0, data.length - pad)
  }
  return data
}

function aesCbcEncrypt(data) {
  const cipher = crypto.createCipheriv('aes-128-cbc', UPLOAD_AES_KEY, UPLOAD_AES_IV)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(pkcs7Pad(Buffer.from(data))), cipher.final()])
}

function aesCbcDecrypt(data) {
  const raw = Buffer.from(data)
  const aligned = raw.subarray(0, raw.length - (raw.length % 16))
  if (!aligned.length) throw makeError('115 上传响应为空')
  const decipher = crypto.createDecipheriv('aes-128-cbc', UPLOAD_AES_KEY, UPLOAD_AES_IV)
  decipher.setAutoPadding(false)
  return pkcs7Unpad(Buffer.concat([decipher.update(aligned), decipher.final()]))
}

function lz4BlockDecompress(source) {
  const src = Buffer.from(source)
  let capacity = Math.max(1024, src.length * 4)
  let out = Buffer.alloc(capacity)
  let outLength = 0
  const ensure = (extra) => {
    if (outLength + extra <= capacity) return
    while (capacity < outLength + extra) capacity *= 2
    const next = Buffer.alloc(capacity)
    out.copy(next, 0, 0, outLength)
    out = next
  }
  let pos = 0
  while (pos < src.length) {
    const token = src[pos]
    pos += 1
    let literalLength = token >> 4
    if (literalLength === 15) {
      while (true) {
        if (pos >= src.length) throw makeError('115 上传响应 LZ4 损坏')
        const extra = src[pos]
        pos += 1
        literalLength += extra
        if (extra !== 255) break
      }
    }
    if (literalLength) {
      if (pos + literalLength > src.length) throw makeError('115 上传响应 LZ4 损坏')
      ensure(literalLength)
      src.copy(out, outLength, pos, pos + literalLength)
      outLength += literalLength
      pos += literalLength
    }
    if (pos >= src.length) break
    if (pos + 2 > src.length) throw makeError('115 上传响应 LZ4 损坏')
    const offset = src[pos] | (src[pos + 1] << 8)
    pos += 2
    let matchLength = token & 0x0f
    if (matchLength === 15) {
      while (true) {
        if (pos >= src.length) throw makeError('115 上传响应 LZ4 损坏')
        const extra = src[pos]
        pos += 1
        matchLength += extra
        if (extra !== 255) break
      }
    }
    matchLength += 4
    const start = outLength - offset
    if (start < 0) throw makeError('115 上传响应 LZ4 损坏')
    ensure(matchLength)
    for (let i = 0; i < matchLength; i += 1) out[outLength + i] = out[start + i]
    outLength += matchLength
  }
  return out.subarray(0, outLength)
}

function lz4Decompress(source) {
  const raw = Buffer.from(source)
  const out = []
  let pos = 0
  while (pos + 2 <= raw.length) {
    const blockLength = raw[pos] | (raw[pos + 1] << 8)
    pos += 2
    if (!blockLength) break
    if (pos + blockLength > raw.length) throw makeError('115 上传响应 LZ4 分块越界')
    out.push(lz4BlockDecompress(raw.subarray(pos, pos + blockLength)))
    pos += blockLength
  }
  return Buffer.concat(out)
}

function ecdhEncodeToken(timestamp) {
  const head = Buffer.concat([
    UPLOAD_AES_PUBKEY.subarray(0, 15),
    Buffer.from([0x00, 0x73, 0x00, 0x00, 0x00]),
    (() => {
      const value = Buffer.alloc(4)
      let stamp = Number(timestamp) >>> 0
      for (let i = 0; i < 4; i += 1) {
        value[i] = stamp & 0xff
        stamp >>>= 8
      }
      return value
    })(),
    UPLOAD_AES_PUBKEY.subarray(15),
    Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00]),
  ])
  const crc = Buffer.alloc(4)
  let crcValue = crc32(Buffer.concat([UPLOAD_CRC_SALT, head]))
  for (let i = 0; i < 4; i += 1) {
    crc[i] = crcValue & 0xff
    crcValue >>>= 8
  }
  return Buffer.concat([head, crc]).toString('base64')
}

function makeUploadPayload(payload = {}) {
  const merged = {
    sign_key: '',
    sign_val: '',
    appid: 0,
    topupload: 'true',
    appversion: UPLOAD_APP_VERSION,
    ...payload,
  }
  merged.t = Math.floor(Date.now() / 1000)
  const inner = crypto.createHash('sha1')
    .update(`${merged.userid}${merged.fileid}${merged.target}0`)
    .digest('hex')
  merged.sig = crypto.createHash('sha1')
    .update(`${merged.userkey}${inner}000000`)
    .digest('hex')
    .toUpperCase()
  const userIdMd5 = crypto.createHash('md5').update(String(merged.userid)).digest('hex')
  merged.token = crypto.createHash('md5')
    .update(`${UPLOAD_MD5_SALT}${merged.fileid}${merged.filesize}${merged.sign_key}${merged.sign_val}${merged.userid}${merged.t}${userIdMd5}${merged.appversion}`)
    .digest('hex')
  const encoded = new URLSearchParams(
    Object.keys(merged)
      .filter((key) => merged[key])
      .sort()
      .map((key) => [key, String(merged[key])]),
  ).toString()
  return {
    params: { k_ec: ecdhEncodeToken(merged.t) },
    data: aesCbcEncrypt(Buffer.from(encoded, 'latin1')),
    sign: merged.sig,
    token: merged.token,
    t: merged.t,
  }
}

function decodeUploadResponse(content) {
  const rawText = Buffer.from(content).toString('utf8').trim()
  if (rawText.startsWith('{')) {
    try {
      const direct = JSON.parse(rawText)
      if (direct && typeof direct === 'object') return direct
    } catch {
      /* continue with encrypted decode */
    }
  }
  const plain = aesCbcDecrypt(content)
  let textValue = ''
  try {
    textValue = lz4Decompress(plain).toString('utf8')
  } catch {
    // 少数网关会在响应尾部追加杂音或直接返回 JSON，LZ4 失败时退化为纯文本。
    textValue = plain.toString('utf8')
  }
  try {
    const payload = JSON.parse(textValue)
    return payload && typeof payload === 'object' ? payload : {}
  } catch {
    throw makeError('115 上传响应解析失败')
  }
}

function uploadStatusMessage(fields) {
  const status = Number(fields?.status)
  const code = Number(fields?.statuscode)
  const message = text(fields?.statusmsg || fields?.error || fields?.message)
  const parts = []
  if (message) parts.push(message)
  if (status) parts.push(`status=${status}`)
  if (code) parts.push(`code=${code}`)
  if (parts.length) return parts.join(' ')
  if (status === 7) return '115 账号开启了上传二次验证，暂无法自动上传'
  if (code === 402) return '115 上传参数无效'
  if (code === 405 || code === 429) return '115 上传接口限流，请稍后再试'
  return '115 上传失败，请稍后再试'
}

async function withUploadStage(label, task) {
  try {
    return await task()
  } catch (error) {
    if (error && !error.stage) {
      error.stage = label
      error.message = `[${label}] ${error.message}`
    }
    throw error
  }
}

const API = {
  QR_TOKEN: 'https://qrcodeapi.115.com/api/1.0/web/1.0/token',
  QR_STATUS: 'https://qrcodeapi.115.com/get/status/',
  QR_LOGIN: 'https://passportapi.115.com/app/1.0/web/1.0/login/qrcode/',
  QR_IMAGE: 'https://qrcodeapi.115.com/api/1.0/web/1.0/qrcode',
  PROFILE: 'https://webapi.115.com/user/profile',
  INDEX_INFO: 'https://webapi.115.com/files/index_info',
  FILES: 'https://webapi.115.com/files',
  SEARCH: 'https://webapi.115.com/files/search',
  FILE_INFO: 'https://webapi.115.com/files/get_info',
  DOWNLOAD: 'https://webapi.115.com/files/download',
  RB_DELETE: 'https://webapi.115.com/rb/delete',
  RB_LIST: 'https://webapi.115.com/rb',
  RB_REVERT: 'https://webapi.115.com/rb/revert',
  RB_CLEAN: 'https://webapi.115.com/rb/clean',
  OFFLINE_ADD: 'https://lixian.115.com/lixianssp/?ac=add_task_urls',
  OFFLINE_ADD_WEBAPI: 'https://webapi.115.com/offline/add_task_urls',
  OFFLINE_DEL: 'https://lixian.115.com/lixian/?ct=lixian&ac=task_del',
  OFFLINE_LIST: 'https://lixian.115.com/lixian/?ct=lixian&ac=task_lists',
  CLOUD_SIGN: 'https://115.com/?ct=clouddownload&ac=space',
  CLOUD_ADD: 'https://clouddownload.115.com/lixianssp/?ac=add_task_urls',
  CLOUD_ADD_SSP: 'https://clouddownload.115.com/lixianssp/',
  CLOUD_TASK_DEL: 'https://clouddownload.115.com/?ac=task_del',
  CLOUD_LIST: 'https://clouddownload.115.com/?ac=task_lists',
  CLOUD_DEL: 'https://clouddownload.115.com/?ac=del_task',
  CLOUD_WEB_LIST: 'https://115.com/web/?ct=clouddownload&ac=task_lists',
  CLOUD_WEB_ADD: 'https://115.com/web/?ct=clouddownload&ac=add_task_urls',
  CLOUD_WEB_DEL: 'https://115.com/web/?ct=clouddownload&ac=del_task',
  M3U8: 'https://115.com/api/video/m3u8/',
  M3U8_VOD: 'https://115vod.com/api/video/m3u8/',
  CHROME_DOWN: 'https://proapi.115.com/app/chrome/down',
  CHROME_DOWNURL: 'https://proapi.115.com/app/chrome/downurl',
  UPLOAD_INFO: 'https://proapi.115.com/app/uploadinfo',
  UPLOAD_INIT: 'https://uplb.115.com/4.0/initupload.php',
  UPLOAD_ENDPOINT: 'https://uplb.115.com/3.0/getuploadinfo.php',
}

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'mkv', 'avi', 'wmv', 'mov', 'm4v', 'flv', 'webm', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'rmvb', 'rm', 'vob', 'iso',
])
const AUDIO_EXTENSIONS = new Set(['mp3', 'flac', 'aac', 'm4a', 'wav', 'ape', 'ogg', 'wma', 'opus'])
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic'])
const SUBTITLE_EXTENSIONS = new Set(['srt', 'vtt', 'ass', 'ssa', 'sub'])

const STREAM_ALLOWED_SUFFIXES = [
  '115.com',
  '115cdn.net',
  '115vod.com',
  'proapi.115.com',
]

let serviceSingleton = null

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

function text(value) {
  return value === undefined || value === null ? '' : String(value).trim()
}

function num(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true'
}

function extensionOf(name) {
  const match = String(name || '').match(/\.([a-z0-9]{1,8})$/i)
  return match ? match[1].toLowerCase() : ''
}

function isVideoName(name) {
  return VIDEO_EXTENSIONS.has(extensionOf(name))
}

function isLikelyVideoEntry(item) {
  if (!item || item.isDir) return false
  if (item.isVideo) return true
  if (isVideoName(item.name)) return true
  // 115 的 type=4 是视频；有些条目没有扩展名但 type 会标记。
  return Number(item.type) === 4
}

function cleanCookie(cookie) {
  return String(cookie || '')
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/;\s*;/g, ';')
    .replace(/\s*;\s*$/, '')
    .trim()
}

function cookieToHeader(payload) {
  if (typeof payload === 'string') return cleanCookie(payload)
  if (!payload || typeof payload !== 'object') return ''
  return Object.entries(payload)
    .map(([key, value]) => [text(key), text(value)])
    .filter(([key, value]) => key && value)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    /* Windows may ignore POSIX modes */
  }
  fs.renameSync(tmp, file)
}

function parseSize(value) {
  if (value && typeof value === 'object') {
    return num(value.size ?? value.value ?? value.bytes, 0)
  }
  return num(value, 0)
}

function parseTime(value) {
  if (value === undefined || value === null || value === '') return 0
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000
  const n = Number(value)
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

function qualityFromName(name) {
  const raw = String(name || '').toUpperCase()
  if (/8K|4320P/.test(raw)) return '8K'
  if (/4K|2160P|UHD/.test(raw)) return '4K'
  if (/1080P|FHD/.test(raw)) return '1080P'
  if (/720P|HD/.test(raw)) return '720P'
  if (/480P|SD/.test(raw)) return '480P'
  return ''
}

function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function codeVariants(code) {
  const raw = String(code || '').trim()
  if (!raw) return []
  const compact = raw.replace(/[\s._-]+/g, '')
  const dash = raw.replace(/[\s._]+/g, '-').replace(/-+/g, '-')
  const noDash = raw.replace(/[\s._-]+/g, '')
  const upper = raw.toUpperCase()
  return [...new Set([raw, upper, dash.toUpperCase(), compact.toUpperCase(), noDash.toUpperCase()])].filter(Boolean)
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function fileCodeMatch(name, code) {
  const raw = String(code || '').trim()
  const target = normalizeCode(raw)
  if (!target) return false
  const stem = String(name || '').replace(/\.[a-z0-9]{1,8}$/i, '')

  // FC2 特殊：FC2-PPV-1234567 与 FC2-1234567 都可匹配。
  const fc2 = raw.match(/^FC2(?:[-_ ]?PPV)?[-_ ]?(\d{4,})$/i)
  if (fc2) {
    // 左侧边界用 [^A-Za-z] 而不是 [^A-Za-z0-9]：片名常把站名/编号直接粘在番号前，
    // 例如「www.98T.la@h_422sero00127」里 SERO 前面是数字 2，旧规则会漏掉。
    const re = new RegExp(`(?:^|[^A-Za-z])FC2[-_ ]?(?:PPV[-_ ]?)?0*${escapeRegExp(fc2[1])}(?=$|[^0-9])`, 'i')
    if (re.test(stem)) return true
  }

  // SSIS-001 不能匹配 SSIS-00123；允许 SSIS-001_60fps 这类后缀。
  const parts = raw.match(/^([A-Za-z]+)[-_ ]?(\d+)$/)
  if (parts) {
    const [, prefix, digits] = parts
    const numeric = Number(digits)
    // 前导零按「数值」比较，而不是拼进正则：
    //   番号 SERO-0127（数字段 0127）↔ 文件名 sero00127（数字段 00127）
    // 两者数值都是 127，属于同一部片；旧写法 0*0127 要求文件名里出现 "0127"
    // 这段字面量，于是 sero00127 里截出来的是 "00127"，反而匹配不上。
    // 左侧边界放宽到 [^A-Za-z]（允许数字紧邻），右侧仍要求后面不是数字，
    // 这样 SERO-0127 不会误匹配 SERO-01270。
    const re = new RegExp(`(?:^|[^A-Za-z])${escapeRegExp(prefix)}[-_ ]?(\\d+)(?=$|[^0-9])`, 'gi')
    let hit = re.exec(stem)
    while (hit) {
      // 数字段按数值比：127 === 00127，但 127 !== 1270。
      if (Number(hit[1]) === numeric) return true
      // 必须带 g 标志，lastIndex 才会生效；否则 exec 永远从头开始 → 死循环。
      re.lastIndex = hit.index + hit[0].length
      hit = re.exec(stem)
    }
  }

  const normalized = normalizeCode(stem)
  if (!normalized) return false
  let at = normalized.indexOf(target)
  while (at >= 0) {
    const next = normalized[at + target.length] || ''
    if (!/\d/.test(next)) return true
    at = normalized.indexOf(target, at + 1)
  }
  return false
}

function isAllowedStreamHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return STREAM_ALLOWED_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix))
}

function buildSubtitleFileName(videoName, format = 'srt') {
  const requested = String(format || '').toLowerCase().replace(/^\./, '')
  const ext = SUBTITLE_EXTENSIONS.has(requested) ? requested : 'srt'
  const name = text(videoName)
  if (!name) return `subtitle.${ext}`
  const base = name.replace(/\.[a-z0-9]{1,8}$/i, '')
  return `${base}.${ext}`
}

function isSubtitleName(name) {
  return SUBTITLE_EXTENSIONS.has(extensionOf(name))
}

function extractUrls(value, out = []) {
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    value.forEach((item) => extractUrls(item, out))
    return out
  }
  if (!value || typeof value !== 'object') return out
  for (const key of ['file_url', 'url', 'download_url', 'download_url_web', 'download_url_web2']) {
    extractUrls(value[key], out)
  }
  for (const key of ['data', 'urls', 'result', 'info']) {
    extractUrls(value[key], out)
  }
  for (const child of Object.values(value)) {
    if (child && (typeof child === 'object' || typeof child === 'string')) extractUrls(child, out)
  }
  return out
}

function firstDownloadUrl(payload) {
  const directCandidates = [
    payload?.file_url,
    payload?.data?.file_url,
    payload?.url,
    payload?.data?.url,
    payload?.file_url_302,
    payload?.data?.file_url_302,
  ]
  for (const candidate of directCandidates) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) return candidate
  }
  const urls = extractUrls(payload)
  return urls.find((url) => !/\/app\/chrome\/(?:down|downurl)/i.test(url)) || urls[0] || ''
}

function parseCookiePairs(payload) {
  if (typeof payload === 'string') return cleanCookie(payload)
  if (!payload || typeof payload !== 'object') return ''
  return Object.entries(payload)
    .map(([key, value]) => [text(key), text(value)])
    .filter(([key, value]) => key && value)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ')
}

function collectResponseCookies(response) {
  if (!response?.headers) return ''
  let values = []
  try {
    if (typeof response.headers.getSetCookie === 'function') values = response.headers.getSetCookie()
  } catch {
    /* ignore */
  }
  if (!values.length) {
    const raw = response.headers.get('set-cookie')
    if (raw) values = [raw]
  }
  return values
    .map((value) => String(value || '').split(';')[0].trim())
    .filter(Boolean)
    .join('; ')
}

function mapStatusLabel(status) {
  const n = Number(status)
  if (n === 0) return 'waiting'
  if (n === 1) return 'running'
  if (n === 2) return 'done'
  if (n === -1 || n === 9 || n === 10) return 'failed'
  return 'unknown'
}

function mapTaskStatus(status) {
  const n = Number(status)
  if (n === 0) return 'waiting'
  if (n === 1) return 'running'
  if (n === 2) return 'done'
  if (n === -1) return 'failed'
  return 'unknown'
}

function normalizeFile(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const rawFid = text(source.fid ?? source.file_id ?? source.id)
  const fid = rawFid === '0' ? '' : rawFid
  const cid = text(source.cid ?? source.parent_id ?? source.pid)
  const isDir = !fid && Boolean(cid)
  const name = text(source.n ?? source.name ?? source.file_name)
  const fileId = fid || cid
  const pickCode = text(source.pc ?? source.pick_code ?? source.pickcode)
  const size = parseSize(source.s ?? source.size ?? source.file_size)
  const type = Number(source.type ?? 0)
  const updatedAt = parseTime(source.user_utime ?? source.utime ?? source.t ?? source.create_time)
  return {
    fileId,
    parentId: cid,
    isDir,
    name,
    pickCode,
    size,
    sha1: text(source.sha ?? source.sha1),
    type,
    isVideo: !isDir && (type === 4 || isVideoName(name)),
    updatedAt,
    quality: qualityFromName(name),
  }
}

function normalizeTask(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const infoHash = text(source.info_hash ?? source.infoHash ?? source.hash ?? source.infoHashV2).toLowerCase()
  const status = Number(source.status ?? 0)
  return {
    infoHash,
    name: text(source.name ?? source.file_name ?? source.title),
    url: text(source.url),
    size: parseSize(source.size ?? source.file_size),
    status,
    statusText: text(source.status_text ?? source.statusText),
    percent: Math.max(0, Math.min(100, num(source.percentDone ?? source.percent ?? source.progress, 0))),
    fileId: text(source.file_id ?? source.fileId),
    deleteFileId: text(source.delete_file_id ?? source.deleteFileId),
    // 115 云下载完成后 file_id 常为 "0"，真正的落盘文件 id 在 delete_file_id。
    savedFileId: (() => {
      const deleteId = text(source.delete_file_id ?? source.deleteFileId)
      if (deleteId && deleteId !== '0') return deleteId
      const fileId = text(source.file_id ?? source.fileId)
      return fileId && fileId !== '0' ? fileId : ''
    })(),
    savedPath: text(source.del_path ?? source.delPath),
    parentId: text(source.wp_path_id ?? source.parent_id ?? source.cid),
    addedAt: parseTime(source.add_time ?? source.added_at ?? source.create_time),
    leftTime: num(source.left_time ?? source.leftTime, 0),
    error: text(source.error ?? source.error_msg ?? source.message),
  }
}

/**
 * 从文件名/磁力标题里识别番号。云下载任务名经常带站名、分辨率、_restored 等后缀，
 * 直接拿整串当字幕搜索词命中率很差，所以优先抽番号。
 */
function detectMovieCodeFromName(value) {
  const title = String(value || '')
  if (!title) return ''
  const fc2 = title.match(/FC2(?:[-_ ]?PPV)?[-_ ]?(\d{4,})/i)
  if (fc2) return 'FC2-' + fc2[1]
  const excludeWords = /^(HD|FULL|FULLHD|UNCENSORED|CENSORED|LEAK|CHINESE|JAPANESE|SUBTITLE|SUB|MP4|WEB|DL|RIP|HDRIP|DVD|BLURAY|1080P|720P|480P|360P|4K|2K|K|HD)$/i
  const patterns = [/[A-Za-z]{2,6}[-_]\d{2,5}/g, /\b([A-Za-z]{2,6})(\d{3,5})\b/g]
  for (const pattern of patterns) {
    let match
    while ((match = pattern.exec(title)) !== null) {
      const code = match[0]
      const letterPart = (code.match(/^[A-Za-z]+/) || [''])[0]
      const numberPart = (code.match(/\d+$/) || [''])[0]
      if (!letterPart || letterPart.length < 2 || !numberPart || numberPart.length < 3) continue
      if (excludeWords.test(letterPart)) continue
      return letterPart.toUpperCase() + '-' + numberPart
    }
  }
  return ''
}

function stripVideoExtension(value) {
  return String(value || '').replace(/\.[a-z0-9]{1,8}$/i, '').trim()
}

function normalizeCloudTaskResponse(payload) {
  const source = payload && typeof payload === 'object' ? payload : {}
  const candidates = [
    source.tasks,
    source.data?.tasks,
    source.data?.list,
    Array.isArray(source.data) ? source.data : null,
    source.result,
  ]
  const list = candidates.find((item) => Array.isArray(item)) || []
  return {
    items: list.map(normalizeTask).filter((item) => item.infoHash || item.name || item.url),
    total: num(source.total ?? source.count, list.length),
    page: num(source.page, 1),
    pageCount: num(source.page_count ?? source.pageCount, 1),
    quota: source.quota ?? source.data?.quota ?? null,
  }
}

function makeError(message, options = {}) {
  const error = new Error(String(message || '115 请求失败'))
  error.status = options.status || 502
  error.code = options.code || ''
  error.payload = options.payload
  return error
}

/**
 * 把 115 的非 JSON 响应翻译成能指导用户下一步的提示。
 * 原实现一律回「115 返回非 JSON（HTTP xxx）」，用户完全不知道该怎么办。
 */
function describeNonJson(raw, httpStatus) {
  const body = String(raw || '').trim()
  const lower = body.toLowerCase()
  if (/decode\s*fail/i.test(lower)) {
    return '115 拒绝了这次云下载提交（载荷无法解密），请重新扫码登录后重试'
  }
  if (httpStatus === 308 || httpStatus === 301 || httpStatus === 302) {
    return `115 接口已迁移（HTTP ${httpStatus}），该线路失效`
  }
  if (httpStatus === 404) {
    return '115 云下载接口不存在（HTTP 404），该线路可能已下线'
  }
  if (httpStatus === 403 || httpStatus === 429) {
    return '115 风控拦截（HTTP ' + httpStatus + '），请稍后再试或换个网络'
  }
  if (/验证|verify|captcha|安全|滑块/i.test(body)) {
    return '115 要求人工验证，请先在浏览器里打开 115 完成验证'
  }
  if (/<html|<!doctype/i.test(lower)) {
    return `115 返回了网页而不是数据（HTTP ${httpStatus}），通常是登录态失效或需要验证`
  }
  return `115 返回了无法解析的内容（HTTP ${httpStatus}）：${body.slice(0, 80) || '空响应'}`
}

// 115 表示「会话本身无效」的语义码。只有这些才允许清掉本地登录态。
// 99 / 990001 = 请重新登录 / 登录超时；40101032 = 账号异常。
const AUTH_FAIL_CODES = new Set(['99', '990001', '40101032'])

function isAuthError(error) {
  const message = String(error?.message || error || '')
  const payload = error?.payload
  const code = String(error?.code || payload?.errno || payload?.errNo || payload?.code || '')
  if (AUTH_FAIL_CODES.has(code)) return true
  if (error?.status === 401) return true
  // ⚠️ 403 与「消息里含登录二字」都不再算会话失效：
  // 115 的风控/限流页、CDN 403、以及我们自己的提示文案都可能命中，
  // 原实现因此会在一次网络抖动后把 Cookie 删掉（用户看到的就是「一会就掉线」）。
  return /请重新登录|登录超时|未登录|账号异常/i.test(message)
}

// 响应是否属于「服务端明确说会话无效」，用来决定要不要清登录态。
function isSessionRejected(payload) {
  if (!payload || typeof payload !== 'object') return false
  const code = String(payload.errno || payload.errNo || payload.errcode || payload.code || '')
  if (AUTH_FAIL_CODES.has(code)) return true
  const message = String(payload.error || payload.error_msg || payload.msg || payload.message || '')
  return /请重新登录|登录超时|未登录|账号异常/i.test(message)
}

function errorFromPayload(payload, fallback = '115 请求失败') {
  const source = payload && typeof payload === 'object' ? payload : {}
  const message =
    text(source.error) ||
    text(source.msg) ||
    text(source.message) ||
    text(source.error_msg) ||
    text(source.statusmsg) ||
    fallback
  return makeError(message, {
    status: 502,
    code: String(source.errno ?? source.errcode ?? source.code ?? ''),
    payload: source,
  })
}

function isOkPayload(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (payload.state === true || payload.state === 1 || payload.state === 'true') return true
  if (payload.success === true || payload.success === 1) return true
  if (payload.errno === 0 || payload.errcode === 0) return true
  return false
}

function isDuplicatePayload(payload) {
  if (!payload || typeof payload !== 'object') return false
  const code = String(payload.errno ?? payload.errcode ?? payload.code ?? '')
  const message = String(payload.error || payload.msg || payload.message || payload.error_msg || '')
  return code === '10008' || /任务已存在|已存在|重复/.test(message)
}

export class Drive115Service {
  constructor(options = {}) {
    // 扩展没有真实文件系统：runtime/node-shim.js 提供内存 FS + chrome.storage 落盘
    this.dataDir = options.dataDir || '/.data'
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.sessionFile = path.join(this.dataDir, '115-session.json')
    this.settingsFile = path.join(this.dataDir, '115-settings.json')
    this.tasksFile = path.join(this.dataDir, '115-task-links.json')
    this.autoSubtitleFile = path.join(this.dataDir, '115-auto-subtitle.json')
    this.session = readJson(this.sessionFile, {})
    // 构造函数可能在 node-shim 的 hydrate() 之前执行（MV3 的 SW 重启不会再触发
    // install/activate，hydrate 只在 sw.js 的延迟加载里跑）。记下「本次是否真读到会话」，
    // 读取时若为空就再试一次，避免一次时序问题导致整个进程生命周期内都处于未登录。
    this.sessionLoaded = Boolean(this.session && this.session.cookie)
    this.settings = {
      rootCid: '0',
      defaultSaveCid: '0',
      autoCleanDays: 0,
      autoSubtitle: true,
      ...readJson(this.settingsFile, {}),
    }
    this.taskLinks = readJson(this.tasksFile, {})
    this.autoSubtitleJobs = readJson(this.autoSubtitleFile, {})
    this.autoSubtitlePromise = null
    this.autoSubtitleKickTimer = null
    this.autoSubtitleLoopTimer = null
    this.searchSubtitlesFn = typeof options.searchSubtitles === 'function' ? options.searchSubtitles : searchSubtitles
    this.fetchSubtitleFn = typeof options.fetchSubtitle === 'function' ? options.fetchSubtitle : fetchSubtitleByToken
    this.qrSessions = new Map()
    this.cache = new Map()
    this.downloadCookies = new Map()
    this.uploadUserCache = new Map()
    this.uploadEndpointCache = null
    this.lastUploadDebug = null
    this.tokenFile = path.join(this.dataDir, '115-token-secret')
    this.tokenSecret = this.loadTokenSecret()
    this.startAutoSubtitleLoop()
  }

  // token 密钥同样要「读不到就再试」：若构造时 hydrate 还没完成，
  // 原实现会新生成一个随机密钥并覆盖写盘，导致之前签发的播放 token 全部失效。
  loadTokenSecret() {
    try {
      const stored = fs.readFileSync(this.tokenFile, 'utf8').trim()
      if (/^[0-9a-f]{64}$/i.test(stored)) return Buffer.from(stored, 'hex')
    } catch {
      /* 落盘里还没有，下面生成 */
    }
    const secret = crypto.randomBytes(32)
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      fs.writeFileSync(this.tokenFile, secret.toString('hex'), { encoding: 'utf8', mode: 0o600 })
    } catch {
      /* ephemeral fallback */
    }
    return secret
  }

  // 惰性补读：只有「构造时没读到会话」才会再读盘，读到就停。
  ensureSession() {
    if (this.sessionLoaded) return
    const loaded = readJson(this.sessionFile, {})
    if (loaded && loaded.cookie) {
      this.session = loaded
      this.sessionLoaded = true
      // 密钥也要跟着补读（构造时可能读到空，误生成过新密钥）
      try {
        const stored = fs.readFileSync(this.tokenFile, 'utf8').trim()
        if (/^[0-9a-f]{64}$/i.test(stored)) this.tokenSecret = Buffer.from(stored, 'hex')
      } catch {
        /* 保留当前密钥 */
      }
    }
  }

  get cookie() {
    this.ensureSession()
    return cleanCookie(this.session?.cookie)
  }

  get loggedIn() {
    return Boolean(this.cookie)
  }

  getUserId() {
    const match = this.cookie.match(/(?:^|;\s*)UID=([^;]+)/i)
    return match ? text(match[1]).split('_')[0] : ''
  }

  reloadSessionFromDisk() {
    const loaded = readJson(this.sessionFile, {})
    if (!loaded || !loaded.cookie) return false
    const before = this.cookie
    this.session = loaded
    this.uploadUserCache.clear()
    this.uploadEndpointCache = null
    return this.cookie !== before || Boolean(this.cookie)
  }


  cacheGet(key) {
    const entry = this.cache.get(key)
    if (!entry) return undefined
    if (entry.expires <= Date.now()) {
      this.cache.delete(key)
      return undefined
    }
    return entry.value
  }

  cacheSet(key, value, ttlMs) {
    this.cache.set(key, { value, expires: Date.now() + ttlMs })
    if (this.cache.size > 200) {
      const first = this.cache.keys().next().value
      if (first !== undefined) this.cache.delete(first)
    }
  }

  clearCache(prefix = '') {
    for (const key of [...this.cache.keys()]) {
      if (!prefix || key.startsWith(prefix)) this.cache.delete(key)
    }
  }

  /**
   * 全局串行限速：两次 115 请求之间至少间隔 MIN_REQUEST_GAP_MS。
   *
   * 115 的风控会按「短时间内的请求密度」判定，命中后直接让会话失效（errno 99），
   * 表现就是「登录一会儿就掉线」。原实现对 115 没有任何节流：
   * 详情页 6 秒轮询 + 每次 findMatches 打 1~6 次 search，密度很容易超标。
   *
   * 实现用 Promise 链而不是「读时间戳再写」：后者在并发调用时会同时读到同一个
   * nextRequestAt，全部立即放行，限速形同虚设（已实测 4 个并发只花 404ms）。
   * 串成链后每个调用都要等前一个走完，才是真正的串行。
   */
  throttle() {
    const run = async () => {
      const wait = (this.nextRequestAt || 0) - Date.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      this.nextRequestAt = Date.now() + MIN_REQUEST_GAP_MS
    }
    // 前一个任务无论成功失败都要继续排队，避免一次异常把队列卡死。
    this.throttleChain = (this.throttleChain || Promise.resolve()).then(run, run)
    return this.throttleChain
  }

  async requestRaw(target, options = {}) {
    await this.throttle()
    const method = String(options.method || 'GET').toUpperCase()
    const headers = {
      'user-agent': UA_115,
      referer: options.referer || REFERER_115,
      origin: options.origin || ORIGIN_115,
      accept: options.accept || 'application/json, text/plain, */*',
      'accept-language': 'zh-CN,zh;q=0.9',
      ...(options.headers || {}),
    }
    const cookie = options.cookie !== undefined ? cleanCookie(options.cookie) : this.cookie
    if (cookie && options.withCookie !== false) headers.cookie = cookie
    let body
    if (options.form || options.formPairs) {
      const usp = new URLSearchParams()
      for (const [key, value] of Object.entries(options.form || {})) {
        if (value === undefined || value === null) continue
        if (Array.isArray(value)) {
          value.forEach((item, index) => {
            if (item !== undefined && item !== null) usp.append(`${key}[${index}]`, String(item))
          })
        } else {
          usp.append(key, String(value))
        }
      }
      for (const [key, value] of options.formPairs || []) {
        if (value !== undefined && value !== null) usp.append(String(key), String(value))
      }
      body = usp.toString()
      headers['content-type'] = 'application/x-www-form-urlencoded'
    } else if (options.body !== undefined) {
      body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
      if (!headers['content-type']) headers['content-type'] = 'application/json'
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(3000, options.timeoutMs || 30000))
    try {
      // 浏览器禁止 fetch 设置 cookie / referer / origin：
      // fetchWithHeaders 会用 DNR 会话规则临时注入这三者，其余头照常传。
      const response = await fetchWithHeaders(target, {
        method,
        headers,
        body,
        redirect: options.redirect || 'follow',
        cache: 'no-store',
        signal: controller.signal,
      })
      // Cookie 滚动续期：115 会在响应里回写新的 SEID / KID / UID。
      // 原实现完全忽略 Set-Cookie，会话只能按登录时那一次的固定期限过期 ——
      // 这是「登录一会儿就掉」的第二个原因（即使时序修好了也仍会到点失效）。
      if (options.withCookie !== false) this.absorbSetCookie(response, cookie)
      return response
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 把响应 Set-Cookie 里的登录相关字段合并进当前会话并落盘。
   * 只在「已有会话」时生效：登录流程自己会 saveSession，不需要这里插手。
   */
  absorbSetCookie(response, sentCookie) {
    if (!sentCookie || !this.session?.cookie) return
    let pairs = []
    try {
      pairs = typeof response?.headers?.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : []
    } catch {
      pairs = []
    }
    if (!pairs.length) return
    const WANTED = new Set(['UID', 'CID', 'SEID', 'KID'])
    const merged = new Map()
    for (const part of String(sentCookie).split(';')) {
      const at = part.indexOf('=')
      if (at <= 0) continue
      merged.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
    }
    let changed = false
    for (const raw of pairs) {
      const first = String(raw || '').split(';')[0]
      const at = first.indexOf('=')
      if (at <= 0) continue
      const name = first.slice(0, at).trim()
      const value = first.slice(at + 1).trim()
      if (!WANTED.has(name) || !value) continue
      if (merged.get(name) !== value) {
        merged.set(name, value)
        changed = true
      }
    }
    if (!changed) return
    const next = [...merged.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
    this.session = { ...this.session, cookie: next, savedAt: Date.now() }
    writeJson(this.sessionFile, this.session)
  }

  async readPayload(response, limit = 2 * 1024 * 1024) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > limit) throw makeError('115 响应过大')
    const raw = buffer.toString('utf8')
    try {
      return raw ? JSON.parse(raw) : {}
    } catch {
      // 非 JSON 不代表「业务失败」：115 的 lixianssp 在密文解不开时返回纯文本
      // "decode fail!"，风控时返回 HTML 验证页，308/404 时返回 HTML。
      // 这里把原文带出去，由调用方翻译成用户能看懂的提示（见 describeNonJson）。
      return {
        state: false,
        nonJson: true,
        httpStatus: response.status,
        raw: raw.slice(0, 400),
        error: describeNonJson(raw, response.status),
      }
    }
  }

  async requestJson(target, options = {}) {
    const response = await this.requestRaw(target, options)
    const payload = await this.readPayload(response, options.maxBytes || 2 * 1024 * 1024)
    if (!response.ok) {
      // 只有 401 才代表会话无效；403 多为风控 / 防盗链，不能据此清登录态。
      if (response.status === 401) {
        throw makeError('115 登录已失效，请重新扫码', { status: 401, code: String(payload?.errno || ''), payload })
      }
      throw makeError(payload?.error || payload?.msg || `115 HTTP ${response.status}`, { status: response.status, payload })
    }
    if (payload?.state === false || payload?.success === false) throw errorFromPayload(payload)
    return payload
  }

  async requestJsonAllowFailure(target, options = {}) {
    const response = await this.requestRaw(target, options)
    const payload = await this.readPayload(response, options.maxBytes || 2 * 1024 * 1024)
    if (!response.ok) {
      return { ok: false, status: response.status, payload, error: payload?.error || payload?.msg || `HTTP ${response.status}` }
    }
    return { ok: isOkPayload(payload) || isDuplicatePayload(payload), status: response.status, payload, error: payload?.error || payload?.msg || payload?.message || '' }
  }

  async getProfile() {
    try {
      const payload = await this.requestJson(API.PROFILE, { timeoutMs: 15000 })
      return payload?.data && typeof payload.data === 'object' ? payload.data : {}
    } catch (error) {
      if (isAuthError(error)) throw error
      // 部分账号/版本没有 user/profile 时回退到 user/info。
      const payload = await this.requestJson('https://webapi.115.com/user/info', { timeoutMs: 15000 })
      return payload?.data && typeof payload.data === 'object' ? payload.data : {}
    }
  }

  async getSpaceInfo() {
    const payload = await this.requestJson(API.INDEX_INFO, { timeoutMs: 15000 })
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
    const info = data.space_info && typeof data.space_info === 'object' ? data.space_info : data
    return {
      total: parseSize(info.all_total ?? info.total ?? info.all_size),
      used: parseSize(info.all_use ?? info.use ?? info.used),
      remain: parseSize(info.all_remain ?? info.remain ?? info.free),
    }
  }

  async getStatus(force = false) {
    const cached = !force && this.cacheGet('status')
    if (cached) return cached
    if (!this.cookie) {
      const empty = { loggedIn: false, hasCookie: false }
      this.cacheSet('status', empty, 5000)
      return empty
    }
    try {
      // index_info 是登录态的可靠探针；user/profile 失败时仍保留空间信息。
      const space = await this.getSpaceInfo()
      const profile = await this.getProfile().catch(() => ({}))
      const account = {
        userId: text(profile.user_id ?? profile.uid ?? profile.userId),
        nickname: text(profile.nickname ?? profile.nick_name ?? profile.user_name ?? profile.uname ?? profile.name) || '115 用户',
        vip: text(profile.vip_info?.vip_name ?? profile.vip_name ?? profile.vipName ?? profile.vip ?? ''),
        avatar: text(profile.avatar ?? profile.face ?? ''),
      }
      const data = { loggedIn: true, hasCookie: true, account, space }
      this.cacheSet('status', data, 20000)
      return data
    } catch (error) {
      // 只有服务端明确判定「会话无效」才清本地 Cookie。
      // 网络超时 / 风控 403 / 5xx 一律保留登录态，避免一次抖动把用户踢下线。
      if (isSessionRejected(error?.payload) || (isAuthError(error) && error?.status === 401)) {
        this.clearSession()
        const data = { loggedIn: false, hasCookie: false, expired: true, error: '115 登录已失效，请重新扫码' }
        this.cacheSet('status', data, 5000)
        return data
      }
      // 探测失败但 Cookie 还在：告诉界面「暂时没连上」，而不是「未登录」。
      const data = {
        loggedIn: Boolean(this.cookie),
        hasCookie: Boolean(this.cookie),
        stale: true,
        error: (error && error.message) || '115 暂时无法连接，稍后会自动重试',
      }
      this.cacheSet('status', data, 8000)
      return data
    }
  }

  saveSession(cookie, account) {
    const normalized = cleanCookie(cookie)
    if (!normalized) throw makeError('115 Cookie 为空', { status: 400 })
    this.session = { cookie: normalized, account: account || null, savedAt: Date.now() }
    this.sessionLoaded = true
    writeJson(this.sessionFile, this.session)
    this.clearCache('')
  }

  clearSession() {
    this.session = {}
    // 标记为「已读过且确实为空」，防止 ensureSession 又把刚清掉的会话读回来。
    this.sessionLoaded = true
    try {
      fs.rmSync(this.sessionFile, { force: true })
    } catch {
      /* ignore */
    }
    this.clearCache('')
  }

  async startQrLogin() {
    this.pruneQrSessions()
    const payload = await this.requestJson(API.QR_TOKEN, { timeoutMs: 15000, withCookie: false })
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
    const uid = text(data.uid)
    const time = data.time
    const sign = text(data.sign)
    if (!uid || !sign || !time) throw makeError('115 二维码接口返回异常，请稍后重试')
    const sessionId = crypto.randomBytes(18).toString('hex')
    const record = {
      sessionId,
      uid,
      time,
      sign,
      app: 'web',
      createdAt: Date.now(),
      expiresAt: Date.now() + 2 * 60 * 1000,
      status: 'waiting',
    }
    this.qrSessions.set(sessionId, record)
    let qrDataUrl = ''
    try {
      qrDataUrl = await this.fetchQrImage(uid)
    } catch {
      qrDataUrl = ''
    }
    return {
      sessionId,
      qrDataUrl,
      qrText: text(data.qrcode),
      expiresAt: record.expiresAt,
      app: record.app,
    }
  }

  async fetchQrImage(uid) {
    const target = `${API.QR_IMAGE}?uid=${encodeURIComponent(uid)}`
    const response = await this.requestRaw(target, {
      timeoutMs: 15000,
      withCookie: false,
      accept: 'image/*,*/*;q=0.8',
      headers: { referer: 'https://115.com/' },
    })
    if (!response.ok) throw makeError(`二维码图片 HTTP ${response.status}`)
    const type = text(response.headers.get('content-type')).split(';')[0] || 'image/png'
    if (!type.includes('image')) throw makeError('二维码图片格式异常')
    const buffer = Buffer.from(await response.arrayBuffer())
    if (!buffer.length) throw makeError('二维码图片为空')
    return `data:${type};base64,${buffer.toString('base64')}`
  }

  pruneQrSessions() {
    const now = Date.now()
    for (const [id, record] of this.qrSessions) {
      if (record.expiresAt <= now) this.qrSessions.delete(id)
    }
  }

  async pollQrLogin(sessionId) {
    this.pruneQrSessions()
    const record = this.qrSessions.get(sessionId)
    if (!record) return { status: 'expired', message: '二维码已过期，请刷新' }
    if (record.expiresAt <= Date.now()) {
      this.qrSessions.delete(sessionId)
      return { status: 'expired', message: '二维码已过期，请刷新' }
    }
    const target = `${API.QR_STATUS}?uid=${encodeURIComponent(record.uid)}&time=${encodeURIComponent(record.time)}&sign=${encodeURIComponent(record.sign)}&_=${Date.now()}`
    let payload
    try {
      // 115 这个端点可能长轮询，未扫码时长时间不返回；超时按“等待中”处理，不把它当成错误。
      payload = await this.requestJson(target, { timeoutMs: 12000, withCookie: false })
    } catch (error) {
      const message = String(error?.message || error || '')
      if (error?.name === 'AbortError' || /abort|timed out|timeout|超时/i.test(message)) {
        return { status: 'waiting' }
      }
      throw error
    }
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
    const status = num(data.status, -99)
    if (status === 0) return { status: 'waiting' }
    if (status === 1) return { status: 'scanned' }
    if (status === -1) {
      this.qrSessions.delete(sessionId)
      return { status: 'expired' }
    }
    if (status === -2) {
      this.qrSessions.delete(sessionId)
      return { status: 'canceled' }
    }
    if (status !== 2) return { status: 'waiting', rawStatus: status }
    const login = await this.requestJson(API.QR_LOGIN, {
      method: 'POST',
      form: { app: record.app, account: record.uid },
      timeoutMs: 20000,
      withCookie: false,
    })
    const cookie = parseCookiePairs(login?.data?.cookie ?? login?.cookie)
    if (!cookie) throw makeError('115 扫码成功但没有返回 Cookie，请重试')
    this.saveSession(cookie, null)
    const statusData = await this.getStatus(true)
    if (statusData.account) this.saveSession(cookie, statusData.account)
    this.qrSessions.delete(sessionId)
    return { status: 'success', account: statusData.account || null, space: statusData.space || null }
  }

  async importCookie(cookie) {
    const normalized = cleanCookie(cookie)
    if (!normalized) throw makeError('Cookie 为空', { status: 400 })
    // 备份内存与磁盘：getStatus 在判定会话无效时会 clearSession() 删文件，
    // 若新 Cookie 是错的，必须把旧登录态完整还原回去（包括磁盘）。
    const old = { ...this.session }
    const oldLoaded = this.sessionLoaded
    let oldFile = ''
    try {
      oldFile = fs.readFileSync(this.sessionFile, 'utf8')
    } catch {
      oldFile = ''
    }
    this.session = { cookie: normalized, account: null, savedAt: Date.now() }
    this.sessionLoaded = true
    this.clearCache('')
    try {
      const status = await this.getStatus(true)
      if (!status.loggedIn) throw makeError('Cookie 无效或已过期', { status: 401 })
      this.saveSession(normalized, status.account)
      return status
    } catch (error) {
      this.session = old
      this.sessionLoaded = oldLoaded
      try {
        if (oldFile) fs.writeFileSync(this.sessionFile, oldFile, 'utf8')
      } catch {
        /* 还原失败就保留内存态 */
      }
      this.clearCache('')
      throw error
    }
  }

  /**
   * 封面墙：把视频库文件与本地足迹按番号匹配，返回带封面的列表。
   *
   * 两段式设计（重要）：
   *   ① **扫描段**：递归列 115 目录，收集视频文件并提取番号 → **持久化到磁盘**。
   *      只有手动点「扫描」才会重跑（scan=true）。日常进入封面墙直接读磁盘，0 请求。
   *   ② **匹配段**：拿扫描结果与传入的足迹按番号比对 → 每次实时算，不缓存。
   *
   * 为什么这么分：扫描要打 N 次 115 文件接口（每次 500ms 限速），很慢；
   * 而匹配是纯 CPU，几毫秒。分开之后，看了新片（足迹变化）也能立刻反映到封面墙，
   * 不需要为了更新封面而重新扫一遍网盘。
   *
   * 全程不请求 JavDB —— 只用本地足迹里的番号，避免风控。
   */
  async buildCoverWall(opts = {}) {
    const library = Array.isArray(opts.library) ? opts.library : []
    const scan = opts.scan === true
    const snapshot = scan
      ? await this.scanWallSnapshot(opts)
      : this.loadWallSnapshot()

    // 番号 → 足迹条目。同番号多条足迹时取第一条（library 已按时间倒序，即最新的）。
    const byCode = new Map()
    for (const item of library) {
      const code = text(item?.code).toUpperCase()
      if (!code || byCode.has(code)) continue
      byCode.set(code, item)
    }

    const files = snapshot.files || []
    const items = []
    let matched = 0
    for (const file of files) {
      const hit = byCode.get(file.code)
      if (!hit) continue
      matched += 1
      items.push({
        fileId: file.fileId,
        pickCode: file.pickCode,
        fileName: file.fileName,
        size: file.size,
        updatedAt: file.updatedAt,
        code: file.code,
        // 详情页需要的种子信息
        movieId: text(hit.id),
        title: text(hit.title),
        thumb: text(hit.thumb),
        cover: text(hit.cover),
        duration: hit.duration || 0,
        releaseDate: text(hit.releaseDate),
        score: hit.score || 0,
      })
    }

    // 按更新时间倒序：最近存的排前面，符合「最近下了什么」的查看习惯。
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    return {
      items,
      total: files.length,
      matched,
      scanned: snapshot.scanned || 0,
      // 有视频文件但番号没在足迹里找到 —— 前端提示「还有 N 个未匹配」
      unmatched: Math.max(0, files.length - matched),
      // 快照信息：前端用它显示「上次扫描时间 / 还没扫描过」
      snapshotAt: snapshot.at || 0,
      hasSnapshot: files.length > 0 || Boolean(snapshot.at),
      scanning: false,
    }
  }

  /** 读磁盘上的扫描快照（不存在则返回空快照）。 */
  loadWallSnapshot() {
    const file = path.join(this.dataDir, '115-wall.json')
    const data = readJson(file, null)
    if (!data || !Array.isArray(data.files)) return { files: [], at: 0, scanned: 0 }
    return { files: data.files, at: Number(data.at) || 0, scanned: Number(data.scanned) || 0 }
  }

  /**
   * 真正去扫 115 目录，生成并落盘快照。
   * 只有手动扫描（scan=true）才会走到这里。
   */
  async scanWallSnapshot(opts = {}) {
    const cid = String(opts.cid || '0')
    const limit = Math.max(1, Math.min(2000, num(opts.limit, 1200)))
    const maxScan = limit
    // 递归扫描目录收集视频文件。深度限制 4，避免超大目录树把请求拖死。
    const files = []
    const queue = [{ cid, depth: 0 }]
    const visited = new Set()
    let failedDirs = 0
    while (queue.length && files.length < maxScan) {
      const { cid: current, depth } = queue.shift()
      if (visited.has(current) || depth > 4) continue
      visited.add(current)
      let page
      try {
        page = await this.listFiles(current, 0, 200)
        this.lastScanError = ''
      } catch (error) {
        failedDirs += 1
        this.lastScanError = error?.message || String(error)
        continue
      }
      for (const item of page.items || []) {
        if (item.isDir) {
          if (item.fileId) queue.push({ cid: item.fileId, depth: depth + 1 })
          continue
        }
        if (!isLikelyVideoEntry(item)) continue
        // 番号在扫描阶段就提取好并落盘：匹配阶段就不用再算，也便于排查。
        const code = detectMovieCodeFromName(item.name)
        files.push({
          fileId: item.fileId,
          pickCode: item.pickCode,
          fileName: item.name,
          size: item.size,
          updatedAt: item.updatedAt,
          code: code ? code.toUpperCase() : '',
        })
        if (files.length >= maxScan) break
      }
    }
    // 所有目录都拉取失败 → 明确报错，不要写入空快照。
    // 否则前端会看到 hasSnapshot=true 但 0 张卡，表现成「点了扫描没反应」。
    if (!visited.size || (failedDirs >= visited.size && !files.length)) {
      const reason = this.lastScanError ? '：' + this.lastScanError : ''
      const error = new Error('扫描失败，没能读取 115 目录' + reason)
      error.javdbBadRequest = false
      throw error
    }
    const snapshot = { files, at: Date.now(), scanned: visited.size, failedDirs }
    try {
      writeJson(path.join(this.dataDir, '115-wall.json'), snapshot)
    } catch (error) {
      console.error('[115] 保存封面墙快照失败：' + (error?.message || error))
    }
    return snapshot
  }

  async listFiles(cid = '0', offset = 0, limit = 100) {
    const params = new URLSearchParams({
      aid: '1',
      cid: String(cid || '0'),
      offset: String(Math.max(0, num(offset, 0))),
      limit: String(Math.max(1, Math.min(500, num(limit, 100)))),
      show_dir: '1',
      count_folders: '1',
      cur: '0',
      format: 'json',
      record_open_time: '1',
      o: 'file_name',
      asc: '1',
      natsort: '1',
    })
    const payload = await this.requestJson(`${API.FILES}?${params.toString()}`, { timeoutMs: 30000 })
    const items = Array.isArray(payload?.data) ? payload.data.map(normalizeFile).filter((item) => item.fileId && item.name) : []
    return {
      cid: String(cid || '0'),
      items,
      count: num(payload?.count ?? payload?.total, items.length),
      offset: Math.max(0, num(offset, 0)),
      hasMore: items.length >= Math.max(1, Math.min(500, num(limit, 100))),
    }
  }

  async searchFiles(keyword, offset = 0, limit = 100, cid = '0') {
    const runSearch = async (aid) => {
      const params = new URLSearchParams({
        aid: String(aid),
        cid: String(cid || '0'),
        search_value: String(keyword || ''),
        offset: String(Math.max(0, num(offset, 0))),
        limit: String(Math.max(1, Math.min(500, num(limit, 100)))),
        format: 'json',
      })
      return this.requestJson(`${API.SEARCH}?${params.toString()}`, { timeoutMs: 30000 })
    }
    let payload = await runSearch('1')
    if (!Array.isArray(payload?.data) || !payload.data.length) {
      try {
        const alternate = await runSearch('7')
        if (Array.isArray(alternate?.data) && alternate.data.length) payload = alternate
      } catch {
        /* keep aid=1 result */
      }
    }
    const items = Array.isArray(payload?.data) ? payload.data.map(normalizeFile).filter((item) => item.fileId && item.name) : []
    return {
      items,
      count: num(payload?.count ?? payload?.total, items.length),
      hasMore: items.length >= Math.max(1, Math.min(500, num(limit, 100))),
    }
  }

  async getFileInfo(fileId) {
    const id = text(fileId)
    if (!id) throw makeError('缺少 fileId', { status: 400 })
    const payload = await this.requestJson(`${API.FILE_INFO}?file_id=${encodeURIComponent(id)}`, { timeoutMs: 20000 })
    const raw = Array.isArray(payload?.data) ? payload.data : (payload?.data && typeof payload.data === 'object' ? [payload.data] : [])
    const found = raw.map(normalizeFile).find((item) => item.fileId === id || item.pickCode === id)
    if (!found) throw makeError('115 文件不存在或已删除', { status: 404 })
    return found
  }

  // ===== 上传：userkey / OSS token =====

  async getUploadUserInfo(force = false) {
    const cookie = this.cookie
    if (!cookie) throw makeError('115 未登录', { status: 401 })
    const now = Date.now()
    const cached = this.uploadUserCache.get(cookie)
    if (!force && cached && cached.expires > now) return cached.value
    const response = await this.requestRaw(API.UPLOAD_INFO, {
      timeoutMs: 20000,
      headers: { 'user-agent': UPLOAD_UA, referer: 'https://115.com/' },
    })
    const payload = await this.readPayload(response)
    if (!response.ok) throw makeError(payload?.error || `115 上传信息 HTTP ${response.status}`, { status: response.status })
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
    const userid = Number(data?.user_id ?? data?.userid ?? 0)
    const userkey = text(data?.userkey ?? data?.user_key)
    if (!userid || !userkey) {
      if (/登录|login/i.test(text(payload?.error))) throw makeError('115 登录已失效，请重新扫码', { status: 401 })
      throw makeError('115 上传信息获取失败，请重新登录', { status: 401 })
    }
    const value = { userid, userkey }
    this.uploadUserCache.set(cookie, { value, expires: now + 6 * 60 * 60 * 1000 })
    return value
  }

  async getUploadEndpoint(force = false) {
    const now = Date.now()
    if (!force && this.uploadEndpointCache && this.uploadEndpointCache.expires > now) {
      return this.uploadEndpointCache.value
    }
    const response = await this.requestRaw(API.UPLOAD_ENDPOINT, {
      timeoutMs: 20000,
      headers: { 'user-agent': UPLOAD_UA, referer: 'https://115.com/' },
    })
    const payload = await this.readPayload(response)
    if (!response.ok) throw makeError(payload?.error || `115 上传端点 HTTP ${response.status}`, { status: response.status })
    const endpoint = text(payload?.endpoint)
    const rawTokenUrl = text(payload?.gettokenurl)
    if (!endpoint || !rawTokenUrl) throw makeError('115 上传端点获取失败')
    let tokenUrl = rawTokenUrl
    try { tokenUrl = new URL(rawTokenUrl, API.UPLOAD_ENDPOINT).toString() } catch { /* keep raw */ }
    const value = { endpoint, tokenUrl }
    this.uploadEndpointCache = { value, expires: now + 60 * 60 * 1000 }
    return value
  }

  async getOssToken(endpointInfo) {
    const response = await this.requestRaw(endpointInfo.tokenUrl, {
      timeoutMs: 20000,
      headers: { 'user-agent': UPLOAD_UA, referer: 'https://115.com/' },
    })
    const payload = await this.readPayload(response)
    if (!response.ok) throw makeError(payload?.error || `115 OSS 凭证 HTTP ${response.status}`, { status: response.status })
    if (!payload?.AccessKeyId || !payload?.AccessKeySecret || !payload?.SecurityToken) {
      throw makeError(payload?.error || '115 OSS 凭证获取失败')
    }
    return payload
  }

  // Aliyun OSS V1 (HMAC-SHA1) 签名。
  ossSign(token, method, url, extraHeaders = {}) {
    const parsed = new URL(url)
    const bucket = parsed.hostname.split('.')[0]
    const headers = {}
    for (const [key, value] of Object.entries(extraHeaders || {})) {
      if (value !== undefined && value !== null) headers[String(key).toLowerCase()] = String(value)
    }
    headers['x-oss-security-token'] = String(token.SecurityToken)
    // 浏览器里 Date 是 forbidden header，改用 OSS 官方支持的 x-oss-date（两者同时存在时以 x-oss-date 为准）。
    const requestDate = new Date().toUTCString()
    headers['x-oss-date'] = requestDate
    const subKeys = new Set(['uploads', 'sequential', 'partNumber', 'uploadId', 'x-oss-process'])
    const query = [...parsed.searchParams.entries()]
      .filter(([key]) => subKeys.has(key))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&')
    const canonical = [
      method.toUpperCase(),
      headers['content-md5'] || '',
      headers['content-type'] || '',
      requestDate,
      ...Object.keys(headers).filter((key) => key.startsWith('x-oss-')).sort().map((key) => `${key}:${headers[key]}`),
      `/${bucket}${parsed.pathname || '/'}${query ? '?' + query : ''}`,
    ].join('\n')
    const signature = crypto.createHmac('sha1', String(token.AccessKeySecret)).update(canonical).digest('base64')
    headers.authorization = `OSS ${token.AccessKeyId}:${signature}`
    return headers
  }

  async ossPutObject(token, bucket, endpoint, object, buffer, callback) {
    const endpointText = String(endpoint || '').trim()
    const scheme = /^http:\/\//i.test(endpointText) ? 'http' : 'https'
    const host = endpointText.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
    if (!host) throw makeError('115 OSS 地址为空')
    const objectPath = String(object || '').replace(/^\/+/, '').split('/').map((part) => encodeURIComponent(part)).join('/')
    const target = `${scheme}://${bucket}.${host}/${objectPath}`
    const callbackInfo = callback && typeof callback === 'object' ? callback : {}
    const headers = this.ossSign(token, 'PUT', target, {
      'content-type': 'application/octet-stream',
      'x-oss-callback': Buffer.from(String(callbackInfo.callback || ''), 'utf8').toString('base64'),
      'x-oss-callback-var': Buffer.from(String(callbackInfo.callback_var || ''), 'utf8').toString('base64'),
    })
    // 同上：浏览器自动加的 chrome-extension:// Origin 交给 DNR 改写。
    headers.origin = 'https://115.com'
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 120000)
    let response
    try {
      response = await fetchWithHeaders(target, { method: 'PUT', headers, body: buffer, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
    const raw = Buffer.from(await response.arrayBuffer())
    const bodyText = raw.toString('utf8').trim()
    let payload = null
    try { payload = bodyText ? JSON.parse(bodyText) : null } catch { payload = null }
    if (!response.ok || response.status === 203 || payload?.state === false || payload?.success === false) {
      throw makeError(
        payload?.error || payload?.message || payload?.msg || (bodyText.slice(0, 160) || `115 OSS 上传失败 HTTP ${response.status}`),
      )
    }
    return payload || {}
  }

  async initUploadFile({ filename, filesize, sha1, parentId, signKey = '', signVal = '' }) {
    const { userid, userkey } = await this.getUploadUserInfo()
    const payload = {
      userid,
      userkey,
      fileid: String(sha1).toUpperCase(),
      filename,
      filesize,
      target: `U_1_${text(parentId) || '0'}`,
      path: '',
      sign_key: signKey,
      sign_val: signVal,
      appid: 0,
      topupload: 'true',
      appversion: UPLOAD_APP_VERSION,
    }
    const packed = makeUploadPayload(payload)
    const target = `${API.UPLOAD_INIT}?${new URLSearchParams(packed.params).toString()}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60000)
    let response
    try {
      // 浏览器里 cookie / user-agent / referer 都是禁改头，必须走 DNR 注入。
      response = await fetchWithHeaders(target, {
        method: 'POST',
        headers: {
          cookie: this.cookie,
          'user-agent': UPLOAD_UA,
          'content-type': 'application/x-www-form-urlencoded',
          referer: 'https://115.com/',
          // 浏览器会给跨域 POST 自动加 Origin: chrome-extension://...，
          // 115 的 initupload 会因此返回 status=4/code=403 request invalid。
          // 必须用 DNR 改写成 115 自己的 Origin。
          origin: 'https://115.com',
        },
        body: packed.data,
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!response.ok) throw makeError(`115 上传初始化 HTTP ${response.status}`)
    const raw = Buffer.from(await response.arrayBuffer())
    return decodeUploadResponse(raw)
  }

  async initUploadFileWithRetry(params) {
    this.lastUploadAttempts = []
    let fields = null
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        fields = await this.initUploadFile(params)
      } catch (error) {
        this.lastUploadAttempts.push({ attempt, error: error?.message || String(error) })
        if (attempt >= 3) throw error
        await new Promise((resolve) => setTimeout(resolve, 700 * attempt))
        continue
      }
      const status = Number(fields?.status)
      const code = Number(fields?.statuscode)
      this.lastUploadAttempts.push({
        attempt,
        status,
        code,
        statusmsg: text(fields?.statusmsg || fields?.error || fields?.message),
        filename: params.filename,
        filesize: params.filesize,
        target: params.target,
        fileid: params.fileid,
        appversion: params.appversion,
      })
      if (status === 4 && (code === 400 || code === 402 || code === 403) && attempt < 3) {
        // 403 常见于会话/UA 风控：先尝试从磁盘重读登录态，再刷新 userkey 重试。
        if (code === 403) this.reloadSessionFromDisk()
        this.uploadUserCache.clear()
        await new Promise((resolve) => setTimeout(resolve, 900 * attempt))
        continue
      }
      return fields
    }
    return fields
  }

  async uploadFileBuffer(filename, buffer, parentId = '0') {
    const content = Buffer.from(buffer)
    const sha1 = crypto.createHash('sha1').update(content).digest('hex').toUpperCase()
    let fields = await withUploadStage('初始化上传', () => this.initUploadFileWithRetry({
      filename,
      filesize: content.length,
      sha1,
      parentId,
    }))
    let status = Number(fields?.status)
    if (status === 7) {
      const signKey = text(fields.sign_key)
      const match = text(fields.sign_check).match(/^(\d+)-(\d+)$/)
      if (!signKey || !match) throw makeError(uploadStatusMessage(fields))
      const start = Number(match[1])
      const end = Number(match[2])
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end >= content.length) {
        throw makeError('115 上传二次验证范围无效')
      }
      const signVal = crypto.createHash('sha1').update(content.subarray(start, end + 1)).digest('hex').toUpperCase()
      fields = await withUploadStage('初始化上传（二次验证）', () => this.initUploadFileWithRetry({ filename, filesize: content.length, sha1, parentId, signKey, signVal }))
      status = Number(fields?.status)
    }
    if (status === 2) {
      return { pickCode: text(fields?.pickcode ?? fields?.pick_code), rapid: true, sha1, size: content.length }
    }
    if (status !== 1) throw makeError(uploadStatusMessage(fields))
    const bucket = text(fields?.bucket) || 'fhnfile'
    const object = text(fields?.object)
    if (!object) throw makeError('115 上传配置缺失（object 为空）')
    const endpointInfo = await withUploadStage('获取 OSS 地址', () => this.getUploadEndpoint())
    const token = await withUploadStage('获取 OSS 凭证', () => this.getOssToken(endpointInfo))
    let callback = fields?.callback
    if (typeof callback === 'string') {
      try { callback = JSON.parse(callback) } catch { callback = {} }
    }
    const uploadResult = await withUploadStage('上传到 OSS', () => this.ossPutObject(token, bucket, endpointInfo.endpoint, object, content, callback || {}))
    const info = uploadResult?.data && typeof uploadResult.data === 'object' ? uploadResult.data : uploadResult
    return {
      pickCode: text(info?.pick_code ?? info?.pickcode ?? fields?.pickcode),
      rapid: false,
      sha1,
      size: content.length,
    }
  }

  async findFileByName(parentId, name) {
    const cid = text(parentId) || '0'
    const wanted = text(name)
    if (!wanted) return null
    const keyword = wanted.replace(/\.[a-z0-9]{1,8}$/i, '') || wanted
    try {
      const result = await this.searchFiles(keyword, 0, 100, cid)
      const hit = (result.items || []).find((item) => !item.isDir && item.name === wanted && (!item.parentId || item.parentId === cid))
      if (hit) return hit
    } catch {
      /* fall through to directory listing */
    }
    let offset = 0
    for (let page = 0; page < 10; page += 1) {
      const result = await this.listFiles(cid, offset, 500)
      const hit = (result.items || []).find((item) => !item.isDir && item.name === wanted && (!item.parentId || item.parentId === cid))
      if (hit) return hit
      if (!result.hasMore || !result.items.length) break
      offset += result.items.length
    }
    return null
  }

  /**
   * 把字幕保存到视频所在目录：
   * - 目标文件名 = 视频文件名（去扩展名）+ 字幕扩展名；
   * - 同目录已有完全相同的字幕 → 直接复用；
   * - 同目录已有同名但内容不同的字幕 → 旧文件移入回收站后上传新文件（避免 115
   *   对同名不同内容生成多个同名文件）。
   */
  async saveSubtitle(fileId, content, format = 'srt', parentIdHint = '') {
    const debug = {
      startedAt: new Date().toISOString(),
      fileId: text(fileId),
      parentIdHint: text(parentIdHint),
      stage: '开始',
      steps: [],
    }
    this.lastUploadDebug = debug
    const mark = (stage) => {
      debug.stage = stage
      debug.steps.push({ at: Date.now(), stage })
    }
    try {
      mark('读取视频信息')
      const info = await withUploadStage('读取视频信息', () => this.getFileInfo(fileId))
      debug.fileName = info.name
      if (info.isDir || !isLikelyVideoEntry(info)) throw makeError('该文件不是 115 视频', { status: 400 })
      const raw = String(content || '')
      if (!raw.trim()) throw makeError('字幕内容为空', { status: 400 })
      if (Buffer.byteLength(raw, 'utf8') > UPLOAD_MAX_SUBTITLE_BYTES) throw makeError('字幕文件过大（上限 2MB）', { status: 413 })
      const targetName = buildSubtitleFileName(info.name, format)
      debug.targetName = targetName
      let buffer = Buffer.from(raw.replace(/^\uFEFF/, ''), 'utf8')
      if (!buffer.length) throw makeError('字幕内容为空', { status: 400 })
      // UTF-8 BOM 让 115 的 Windows 播放器更容易正确识别中文字幕编码。
      buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buffer])
      const sha1 = crypto.createHash('sha1').update(buffer).digest('hex').toUpperCase()
      const parentId = info.parentId || text(parentIdHint) || '0'
      debug.parentId = parentId
      mark('查找同名字幕')
      const existing = await withUploadStage('查找同名字幕', () => this.findFileByName(parentId, targetName))
      if (existing) {
        debug.existing = { fileId: existing.fileId, name: existing.name, sha1: existing.sha1 }
        if (text(existing.sha1).toUpperCase() === sha1) {
          debug.finishedAt = new Date().toISOString()
          return { name: targetName, parentId, fileId: existing.fileId, skipped: true, message: '同名字幕已存在' }
        }
        if (!isSubtitleName(existing.name)) throw makeError('目标位置已有同名非字幕文件，无法自动保存', { status: 409 })
      }
      mark('上传字幕')
      const uploaded = await withUploadStage('上传字幕', () => this.uploadFileBuffer(targetName, buffer, parentId))
      debug.uploaded = uploaded
      let warning = ''
      if (existing) {
        // 先上传成功再清理旧字幕，避免上传失败时把用户原来的字幕弄丢。
        try {
          await this.deleteFiles([existing.fileId])
        } catch (error) {
          warning = '旧字幕移入回收站失败：' + (error?.message || error)
          debug.deleteOldError = warning
        }
      }
      this.clearCache('files:')
      this.clearCache('matches:')
      debug.finishedAt = new Date().toISOString()
      debug.stage = '完成'
      return {
        name: targetName,
        parentId,
        replaced: Boolean(existing),
        warning,
        ...uploaded,
      }
    } catch (error) {
      debug.finishedAt = new Date().toISOString()
      debug.stage = error?.stage || debug.stage
      debug.error = {
        stage: error?.stage || '',
        message: error?.message || String(error),
        status: error?.status || 0,
        code: error?.code || '',
        payload: error?.payload || null,
      }
      debug.attempts = this.lastUploadAttempts || []
      try {
        fs.writeFileSync(this.dataDir + '/115-upload-debug.json', JSON.stringify(debug, null, 2), 'utf8')
      } catch {
        /* ignore */
      }
      throw error
    }
  }

  async getSubtitleForVideo(fileId) {
    const info = await this.getFileInfo(fileId)
    if (info.isDir || !isLikelyVideoEntry(info)) throw makeError('该文件不是 115 视频', { status: 400 })
    const parentId = info.parentId || '0'
    let subtitle = null
    // 自动字幕固定是 .srt；同时兼容用户手动放到同目录的 .vtt。
    for (const format of ['srt', 'vtt']) {
      subtitle = await this.findFileByName(parentId, buildSubtitleFileName(info.name, format))
      if (subtitle) break
    }
    if (!subtitle) return { subtitle: null }
    if (!subtitle.pickCode) throw makeError('115 字幕文件缺少 pickcode，无法读取', { status: 404 })
    if (num(subtitle.size, 0) > UPLOAD_MAX_SUBTITLE_BYTES) throw makeError('字幕文件过大（上限 2MB）', { status: 413 })
    const download = await this.getDownloadInfo(subtitle.pickCode)
    if (!download.url) throw makeError('115 字幕下载地址获取失败')
    const cookie = [this.cookie, download.cookie].filter(Boolean).join('; ')
    const response = await this.fetch115Follow(download.url, {
      timeoutMs: 30000,
      cookie,
      headers: { accept: 'text/plain,application/x-subrip,*/*' },
    })
    if (!response.ok) throw makeError(`115 字幕下载 HTTP ${response.status}`)
    const raw = Buffer.from(await response.arrayBuffer())
    if (raw.length > UPLOAD_MAX_SUBTITLE_BYTES) throw makeError('字幕文件过大（上限 2MB）', { status: 413 })
    const content = raw.toString('utf8').replace(/^﻿/, '')
    if (!content.trim()) throw makeError('115 字幕内容为空', { status: 502 })
    return {
      subtitle: {
        content,
        name: subtitle.name,
        format: extensionOf(subtitle.name) || 'srt',
        fileId: subtitle.fileId,
        parentId,
        size: subtitle.size,
      },
    }
  }

  async findMatches(code) {
    const normalized = text(code)
    if (!normalized) return { code: '', items: [] }
    // 番号匹配要打 1~6 次 files/search，是最容易触发风控的调用。
    // 加 5 分钟结果缓存：详情页每次重新渲染、轮询、以及反复开关面板都会重复问同一个番号。
    const cacheKey = 'match:' + normalized.toUpperCase()
    const cached = this.cacheGet(cacheKey)
    if (cached) return cached
    const seen = new Set()
    const items = []
    const variants = codeVariants(normalized)
    for (const variant of variants) {
      let result
      try {
        result = await this.searchFiles(variant, 0, 100, this.settings.rootCid || '0')
      } catch (error) {
        if (isAuthError(error)) throw error
        continue
      }
      for (const item of result.items) {
        if (seen.has(item.fileId)) continue
        if (!isLikelyVideoEntry(item)) continue
        if (!fileCodeMatch(item.name, normalized)) continue
        seen.add(item.fileId)
        items.push(item)
      }
      if (items.length) break
    }
    // 115 的文件搜索经常不识别带分隔符的完整番号，回退用字母前缀搜索后在本地精确过滤。
    if (!items.length) {
      const prefix = normalized.match(/^[A-Z]+/i)?.[0] || ''
      const digits = normalized.slice(prefix.length).replace(/[^0-9]/g, '')
      // 除了纯前缀，再试几种常见的拼接形态：
      //   SERO + 00127（文件名把前导零补到 5 位）
      //   SERO + 127（文件名不带前导零）
      // 服务端搜索是「文件名包含关键词」，多给几种写法能显著提高命中率。
      const keywords = []
      if (prefix.length >= 2) keywords.push(prefix)
      if (prefix && digits) {
        keywords.push(prefix + digits)                       // SERO0127
        keywords.push(prefix + digits.padStart(5, '0'))      // SERO00127
        keywords.push(prefix + digits.replace(/^0+/, ''))    // SERO127（去前导零）
      }
      for (const keyword of [...new Set(keywords)].filter(Boolean)) {
        if (items.length) break
        try {
          const result = await this.searchFiles(keyword, 0, 200, this.settings.rootCid || '0')
          for (const item of result.items) {
            if (seen.has(item.fileId)) continue
            if (!isLikelyVideoEntry(item)) continue
            if (!fileCodeMatch(item.name, normalized)) continue
            seen.add(item.fileId)
            items.push(item)
          }
        } catch (error) {
          if (isAuthError(error)) throw error
        }
      }
    }
    items.sort((a, b) => {
      const qa = ['8K', '4K', '1080P', '720P', '480P'].indexOf(a.quality)
      const qb = ['8K', '4K', '1080P', '720P', '480P'].indexOf(b.quality)
      if (qa !== qb) return (qa < 0 ? 99 : qa) - (qb < 0 ? 99 : qb)
      return (b.size || 0) - (a.size || 0)
    })
    const payload = { code: normalized, items: items.slice(0, 20) }
    // 命中也缓存：空结果同样值得记 5 分钟，否则每次都会把变体全试一遍。
    this.cacheSet(cacheKey, payload, 5 * 60 * 1000)
    return payload
  }

  async getM3u8Url(pickCode) {
    const pcode = text(pickCode)
    if (!pcode) return ''
    for (const base of [API.M3U8, API.M3U8_VOD]) {
      const target = `${base}${encodeURIComponent(pcode)}.m3u8`
      try {
        const response = await this.requestRaw(target, {
          timeoutMs: 20000,
          accept: 'application/vnd.apple.mpegurl,text/plain,*/*',
        })
        if (!response.ok) continue
        const body = await response.text()
        if (body.trimStart().startsWith('#EXTM3U')) return target
      } catch {
        /* try next gateway */
      }
    }
    return ''
  }

  async getDownloadInfo(pickCode) {
    const pcode = text(pickCode)
    if (!pcode) return { url: '', cookie: '' }
    const cacheKey = `download-info:${pcode}`
    const cached = this.cacheGet(cacheKey)
    if (cached) return cached
    const readInfo = async (response) => {
      const payload = await this.readPayload(response)
      if (!response.ok || payload?.state === false || payload?.success === false) return null
      const url = firstDownloadUrl(payload)
      return url ? { url, cookie: collectResponseCookies(response) } : null
    }
    let info = null
    try {
      const response = await this.requestRaw(`${API.DOWNLOAD}?pickcode=${encodeURIComponent(pcode)}`, { timeoutMs: 30000 })
      info = await readInfo(response)
    } catch {
      /* try chrome down */
    }
    if (!info) {
      try {
        const target = `${API.CHROME_DOWN}?method=get_file_url&pickcode=${encodeURIComponent(pcode)}`
        const response = await this.requestRaw(target, { timeoutMs: 30000 })
        info = await readInfo(response)
      } catch {
        /* try encrypted chrome downurl */
      }
    }
    if (!info) {
      try {
        const key = crypto.randomBytes(16)
        const data = m115EncodeLegacy(JSON.stringify({ pickcode: pcode }), key)
        const response = await this.requestRaw(`${API.CHROME_DOWNURL}?t=${nowSeconds()}`, {
          method: 'POST',
          form: { data },
          timeoutMs: 60000,
        })
        const payload = await this.readPayload(response)
        if (response.ok && payload?.state !== false && typeof payload?.data === 'string') {
          const decoded = JSON.parse(m115DecodeLegacy(payload.data, key))
          const url = firstDownloadUrl(decoded)
          if (url) info = { url, cookie: collectResponseCookies(response) }
        }
      } catch {
        /* ignore */
      }
    }
    if (info?.url) this.cacheSet(cacheKey, info, 20 * 1000)
    return info || { url: '', cookie: '' }
  }

  async getDownloadUrl(pickCode) {
    const info = await this.getDownloadInfo(pickCode)
    return info.url || ''
  }

  async resolvePlayback(fileId) {
    const info = await this.getFileInfo(fileId)
    if (!info.pickCode) throw makeError('115 文件缺少 pickcode，无法播放', { status: 404 })
    const ext = extensionOf(info.name)
    const browserSafe = ['mp4', 'm4v', 'webm', 'mov'].includes(ext)
    // 小文件原文件直链更快；大文件优先走 115 转码 HLS，避免浏览器读取末尾 moov / 大 MP4 时黑屏。
    const preferHls = (info.size || 0) >= 2 * 1024 * 1024 * 1024
    if (browserSafe && !preferHls) {
      const directInfo = await this.getDownloadInfo(info.pickCode)
      if (directInfo.url) {
        return {
          kind: 'mp4',
          title: info.name,
          fileId: info.fileId,
          pickCode: info.pickCode,
        }
      }
    }
    const m3u8 = await this.getM3u8Url(info.pickCode)
    if (m3u8) {
      return {
        kind: 'hls',
        title: info.name,
        fileId: info.fileId,
        pickCode: info.pickCode,
      }
    }
    if (preferHls) {
      throw makeError('115 正在转码这个大文件，请稍后再试；若长时间没有变化，请先在 115 客户端打开该视频一次触发转码')
    }
    const direct = await this.getDownloadUrl(info.pickCode)
    if (!direct) {
      throw makeError('115 暂未生成可播放的转码地址，请稍后再试或用 115 官方播放器打开')
    }
    if (!browserSafe) {
      throw makeError(`浏览器不支持 ${ext.toUpperCase()} 原文件，请等待 115 转码或使用外部播放器`)
    }
    return {
      kind: 'mp4',
      title: info.name,
      fileId: info.fileId,
      pickCode: info.pickCode,
    }
  }

  signToken(payload, ttlMs = 6 * 60 * 60 * 1000) {
    const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs }), 'utf8').toString('base64url')
    const sig = crypto.createHmac('sha256', this.tokenSecret).update(body).digest('base64url')
    return `${body}.${sig}`
  }

  verifyToken(token) {
    const raw = text(token)
    const dot = raw.lastIndexOf('.')
    if (dot <= 0) throw makeError('播放令牌无效', { status: 403 })
    const body = raw.slice(0, dot)
    const sig = raw.slice(dot + 1)
    const expected = crypto.createHmac('sha256', this.tokenSecret).update(body).digest('base64url')
    const a = Buffer.from(sig)
    const b = Buffer.from(expected)
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw makeError('播放令牌校验失败', { status: 403 })
    let payload
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    } catch {
      throw makeError('播放令牌解析失败', { status: 403 })
    }
    if (!payload || num(payload.exp, 0) < Date.now()) throw makeError('播放令牌已过期', { status: 403 })
    return payload
  }

  async fetch115Follow(target, options = {}) {
    let current = String(target)
    for (let i = 0; i < 5; i += 1) {
      let parsed
      try {
        parsed = new URL(current)
      } catch {
        throw makeError('非法 115 地址', { status: 400 })
      }
      if (!/^https?:$/.test(parsed.protocol) || !isAllowedStreamHost(parsed.hostname)) {
        throw makeError('115 流地址不在白名单', { status: 403 })
      }
      const response = await this.requestRaw(current, { ...options, redirect: 'manual' })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location) return response
        current = new URL(location, current).toString()
        continue
      }
      return response
    }
    throw makeError('115 流重定向次数过多')
  }

  async pipeUpstream(req, res, target, extraCookie = '') {
    const headers = {
      accept: req.headers?.accept || '*/*',
      range: req.headers?.range || '',
    }
    if (!headers.range) delete headers.range
    const cookie = [this.cookie, extraCookie].filter(Boolean).join('; ')
    const upstream = await this.fetch115Follow(target, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      timeoutMs: 90000,
      headers,
      cookie,
    })
    if (upstream.status >= 400 && upstream.status !== 416) {
      const message = await upstream.text().catch(() => '')
      if (!res.headersSent) {
        res.writeHead(upstream.status, { 'content-type': 'text/plain; charset=utf-8' })
      }
      res.end(message.slice(0, 200) || `stream upstream ${upstream.status}`)
      return
    }
    const out = {
      'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
      'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes',
      'cache-control': 'private, max-age=30',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'content-length, content-range, accept-ranges',
    }
    for (const key of ['content-length', 'content-range', 'etag', 'last-modified']) {
      const value = upstream.headers.get(key)
      if (value) out[key] = value
    }
    res.writeHead(upstream.status, out)
    if (req.method === 'HEAD' || !upstream.body) {
      res.end()
      return
    }
    const reader = upstream.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && !res.write(Buffer.from(value))) {
          await new Promise((resolve) => res.once('drain', resolve))
        }
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* ignore */
      }
    }
    res.end()
  }

  isM3u8Url(value) {
    try {
      const parsed = new URL(value)
      return /\.m3u8?$/i.test(parsed.pathname) || /\.m3u8?(?:$|&)/i.test(parsed.search)
    } catch {
      return /\.m3u8?(?:$|[?#])/i.test(String(value || ''))
    }
  }

  hlsChildToken(absUrl, pcode) {
    return this.signToken({
      u: absUrl,
      pcode,
      kind: this.isM3u8Url(absUrl) ? 'hls-child' : 'segment',
    }, 6 * 60 * 60 * 1000)
  }

  async handleHlsPlaylist(req, res, target, pcode) {
    const upstream = await this.fetch115Follow(target, {
      timeoutMs: 30000,
      headers: { accept: 'application/vnd.apple.mpegurl,text/plain,*/*' },
    })
    if (!upstream.ok) throw makeError(`115 HLS HTTP ${upstream.status}`)
    const playlist = await upstream.text()
    // 以最终重定向地址为 base，避免相对子 playlist 解析到本地 token URL。
    const base = new URL(upstream.url || target)
    const rewritten = playlist
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim()
        if (!trimmed) return line
        if (trimmed.startsWith('#')) {
          return trimmed.replace(/URI="([^"]+)"/g, (_match, inner) => {
            try {
              const abs = new URL(inner, base).toString()
              if (!isAllowedStreamHost(new URL(abs).hostname)) return inner
              const child = this.hlsChildToken(abs, pcode)
              return `URI="${STREAM_PREFIX}?token=${encodeURIComponent(child)}"`
            } catch {
              return inner
            }
          })
        }
        try {
          const abs = new URL(trimmed, base).toString()
          if (!isAllowedStreamHost(new URL(abs).hostname)) return trimmed
          const child = this.hlsChildToken(abs, pcode)
          return `${STREAM_PREFIX}?token=${encodeURIComponent(child)}`
        } catch {
          return trimmed
        }
      })
      .join('\n')
    res.writeHead(200, {
      'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
    })
    return res.end(rewritten)
  }

  async handleStream(req, res, url) {
    const token = url.searchParams.get('token')
    if (!token) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('missing token')
    }
    let payload
    try {
      payload = this.verifyToken(token)
    } catch (error) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end(error.message)
    }
    try {
      if (payload.u) {
        if (payload.kind === 'hls-child' || this.isM3u8Url(payload.u)) {
          return await this.handleHlsPlaylist(req, res, payload.u, payload.pcode)
        }
        return await this.pipeUpstream(req, res, payload.u)
      }
      if (payload.kind === 'hls') {
        const target = await this.getM3u8Url(payload.pcode)
        if (!target) throw makeError('115 未生成 HLS 播放地址')
        return await this.handleHlsPlaylist(req, res, target, payload.pcode)
      }
      if (payload.kind === 'mp4') {
        const info = await this.getDownloadInfo(payload.pcode)
        if (!info.url) throw makeError('115 原文件下载地址获取失败')
        return await this.pipeUpstream(req, res, info.url, info.cookie)
      }
      throw makeError('未知播放类型')
    } catch (error) {
      this.log(`[115] stream error: ${error?.message || error}`)
      if (!res.headersSent) {
        res.writeHead(error?.status || 502, { 'content-type': 'text/plain; charset=utf-8' })
      }
      res.end(error?.message || '115 stream error')
    }
  }

  async deleteFiles(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).map(text).filter(Boolean)
    if (!list.length) throw makeError('请选择要删除的文件', { status: 400 })
    const payload = await this.requestJson(API.RB_DELETE, {
      method: 'POST',
      form: { fid: list },
      timeoutMs: 30000,
    })
    this.clearCache('files:')
    this.clearCache('matches:')
    return { ids: list, response: payload }
  }

  async listRecycle(offset = 0, limit = 100) {
    const params = new URLSearchParams({
      aid: '7',
      cid: '0',
      format: 'json',
      offset: String(Math.max(0, num(offset, 0))),
      limit: String(Math.max(1, Math.min(500, num(limit, 100)))),
    })
    const payload = await this.requestJson(`${API.RB_LIST}?${params.toString()}`, { timeoutMs: 30000 })
    const list = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload?.items) ? payload.items : [])
    return {
      items: list.map((item) => ({
        rid: text(item.id ?? item.rid),
        name: text(item.file_name ?? item.name),
        size: parseSize(item.file_size ?? item.size),
        deletedAt: parseTime(item.dtime ?? item.delete_time),
        parentName: text(item.parent_name ?? item.parentName),
      })).filter((item) => item.rid),
    }
  }

  async restoreRecycle(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).map(text).filter(Boolean)
    if (!list.length) throw makeError('请选择要还原的文件', { status: 400 })
    return this.requestJson(API.RB_REVERT, { method: 'POST', form: { rid: list }, timeoutMs: 30000 })
  }

  async cleanRecycle(ids, password = DEFAULT_SECURITY_KEY) {
    const list = (Array.isArray(ids) ? ids : [ids]).map(text).filter(Boolean)
    if (!list.length) throw makeError('请选择要彻底删除的文件', { status: 400 })
    const payload = await this.requestJson(API.RB_CLEAN, {
      method: 'POST',
      form: { rid: list, password: text(password) || DEFAULT_SECURITY_KEY },
      timeoutMs: 30000,
    })
    this.clearCache('status')
    return payload
  }

  async listCloudTasks(limit = 50) {
    const pageSize = Math.max(1, Math.min(100, limit))
    // 线路顺序按 2026-11-19 实测调整：
    //   - clouddownload.115.com 两个前缀都返回 JSON（未登录时是 errno 99，能识别）；
    //   - lixian.115.com 仍可用；
    //   - 115.com/web/?ct=clouddownload 已 308 → /web?... → 404 HTML，移到最后并标注。
    const attempts = [
      { url: `${API.CLOUD_LIST}&page=1&page_size=${pageSize}&stat=0`, method: 'GET' },
      { url: `${API.CLOUD_WEB_LIST}&page=1&page_size=${pageSize}&stat=0`, method: 'GET' },
      { url: `${API.OFFLINE_LIST}&page=1`, method: 'POST', form: { page: '1' } },
    ]
    let lastError = ''
    for (const attempt of attempts) {
      try {
        const result = await this.requestJsonAllowFailure(attempt.url, {
          method: attempt.method || 'GET',
          form: attempt.form,
          timeoutMs: 30000,
        })
        if (result.ok || result.payload?.tasks || result.payload?.data) {
          const normalized = normalizeCloudTaskResponse(result.payload)
          if (normalized.items.length || result.ok) {
            return { ...normalized, available: true }
          }
        }
        // 未登录是「账号问题」，不是「线路问题」：立刻停手并把原因带出去，
        // 不要继续换线路（换线路只会拿到同样的 99，最后一条报错反而更含糊）。
        if (isSessionRejected(result.payload)) {
          return {
            items: [], total: 0, page: 1, pageCount: 1, quota: null,
            available: false, needsLogin: true, error: '115 登录已失效，请重新扫码',
          }
        }
        lastError = result.error || lastError
      } catch (error) {
        lastError = error?.message || String(error)
      }
    }
    return { items: [], total: 0, page: 1, pageCount: 1, quota: null, available: false, error: lastError }
  }

  async getCloudSign() {
    try {
      const payload = await this.requestJson(API.CLOUD_SIGN, { timeoutMs: 20000 })
      return payload
    } catch {
      return {}
    }
  }

  async addCloudTask(resourceUrl, options = {}) {
    const url = text(resourceUrl)
    if (!/^(magnet:|ed2k:|https?:)/i.test(url)) throw makeError('仅支持 magnet、ed2k、http(s) 链接', { status: 400 })
    const wpPathId = text(options.wpPathId || this.settings.defaultSaveCid || '0') || '0'
    let lastError = ''

    const finish = (infoHash, duplicate, response) => {
      const normalizedHash = text(infoHash).toLowerCase()
      if (normalizedHash && options.code) {
        this.taskLinks[normalizedHash] = {
          code: text(options.code),
          name: text(options.name),
          url,
          addedAt: Date.now(),
        }
        writeJson(this.tasksFile, this.taskLinks)
      }
      this.clearCache('tasks')
      let autoSubtitle = null
      try {
        autoSubtitle = this.queueAutoSubtitleForTask(normalizedHash, {
          code: options.code,
          name: options.name,
          url,
          wpPathId,
          duplicate,
        })
      } catch (error) {
        this.log('[auto-subtitle] 排队失败：' + (error?.message || error))
      }
      return { infoHash: normalizedHash, duplicate, response, wpPathId, autoSubtitle }
    }

    // 先查一遍现有任务：115 对重复任务返回的是加密错误，本地判定更可靠。
    const knownHash = extractInfoHash(url)
    if (knownHash) {
      try {
        const existing = await this.listCloudTasks(100)
        const hit = (existing.items || []).some((item) => String(item.infoHash || '').toLowerCase() === knownHash)
        if (hit) return finish(knownHash, true, null)
      } catch {
        /* 查不到就继续提交 */
      }
    }

    // 云下载接口：clouddownload.115.com/lixianssp，载荷用 m115 加密。
    // 2026-11 校验：旧版「16 字节随机前缀 + deriveKey」已失效（服务端返回 decode fail!），
    // 现按 p115cipher 的格式：全 0 前缀 + 固定 4 字节密钥。
    const params = {
      ac: 'add_task_urls',
      'url[0]': url,
      wp_path_id: wpPathId,
      app_ver: M115_APP_VERSION,
    }
    const data = m115Encode(JSON.stringify(params))
    const ua115 = `Mozilla/5.0 115disk/${M115_APP_VERSION} 115Browser/${M115_APP_VERSION} 115wangpan_android/${M115_APP_VERSION}`
    const attempts = [
      { url: API.CLOUD_ADD_SSP, headers: { 'user-agent': ua115 } },
      { url: `${API.CLOUD_ADD}&t=${nowSeconds()}`, headers: { 'user-agent': ua115 } },
      { url: `${API.OFFLINE_ADD}&t=${nowSeconds()}`, headers: { 'user-agent': ua115 } },
    ]
    const errors = []
    for (const attempt of attempts) {
      try {
        const result = await this.requestJsonAllowFailure(attempt.url, {
          method: 'POST',
          form: { data },
          headers: attempt.headers,
          timeoutMs: 45000,
        })
        if (result.ok || isDuplicatePayload(result.payload)) {
          let taskInfo = {}
          const encoded = result.payload?.data ?? result.payload?.encoded_data ?? result.payload?.encodedData
          if (encoded && typeof encoded === 'string') {
            try {
              taskInfo = JSON.parse(m115Decode(encoded))
            } catch {
              taskInfo = {}
            }
          }
          const infoHash =
            text(taskInfo?.result?.[0]?.info_hash) ||
            text(taskInfo?.info_hash) ||
            text(result.payload?.result?.[0]?.info_hash) ||
            text(result.payload?.info_hash) ||
            extractInfoHash(url)
          return finish(infoHash, isDuplicatePayload(result.payload), result.payload)
        }
        // 按服务端真实原因分类，不要把所有失败都翻译成「配额不足」：
        //   99 / 990001 / 40101032 → 会话失效，必须重新扫码；
        //   911 / 验证类文案      → 需要人工验证；
        //   decode fail!          → 载荷被拒（通常是登录态或接口版本变了）；
        //   其余                   → 才可能是配额 / 链接问题。
        if (isSessionRejected(result.payload)) {
          throw makeError('115 登录已失效，请重新扫码后再提交云下载', {
            status: 401,
            code: String(result.payload?.errno ?? result.payload?.errcode ?? ''),
            payload: result.payload,
          })
        }
        const code = String(result.payload?.errno ?? result.payload?.errcode ?? result.payload?.code ?? '')
        const message = String(result.payload?.error_msg || result.payload?.error || result.payload?.msg || result.error || '')
        if (code === '911' || /验证账号|需要验证|验证码|风控/i.test(message)) {
          errors.push('115 要求人工验证账号，请先在浏览器打开 115 完成验证再重试')
        } else if (result.payload?.nonJson) {
          errors.push(message || '115 返回了无法解析的内容')
        } else if (message && !/^HTTP \d+$/.test(message)) {
          errors.push(message)
        } else {
          errors.push('115 拒绝了这次提交（配额不足 / 链接无效 / 未开通云下载）')
        }
        // 服务端已经解析并明确拒绝时，换域名重试同样的载荷没有意义。
        if (result.payload && (result.payload.state === false || result.payload.nonJson)) break
      } catch (error) {
        if (error?.status === 401) throw error
        errors.push(error?.message || String(error))
      }
    }
    lastError = errors.find((message) => !/HTTP 404/.test(message)) || errors[0] || lastError
    throw makeError(lastError || '115 云下载任务提交失败，请确认账号已开通云下载权限')
  }

  async deleteCloudTask(infoHash) {
    const hash = text(infoHash).toLowerCase()
    if (!hash) throw makeError('缺少任务 hash', { status: 400 })
    const attempts = [
      { url: API.CLOUD_TASK_DEL, form: { 'hash[0]': hash, flag: '0' } },
      { url: API.OFFLINE_DEL, formPairs: [['hash', hash], ['flag', '0']] },
      { url: API.CLOUD_DEL, form: { info_hash: hash } },
      { url: API.CLOUD_WEB_DEL, form: { info_hash: hash } },
    ]
    let lastError = ''
    for (const attempt of attempts) {
      try {
        const result = await this.requestJsonAllowFailure(attempt.url, {
          method: 'POST',
          form: attempt.form,
          formPairs: attempt.formPairs,
          timeoutMs: 30000,
        })
        if (result.ok) {
          delete this.taskLinks[hash]
          writeJson(this.tasksFile, this.taskLinks)
          this.cancelAutoSubtitleJob(hash)
          return { hash }
        }
        lastError = result.error || lastError
      } catch (error) {
        lastError = error?.message || String(error)
      }
    }
    throw makeError(lastError || '115 删除任务失败')
  }

  // ===== 云下载完成后自动匹配字幕 =====
  // 设计：
  // 1. 提交云下载时记下 infoHash / 番号 / 保存目录；
  // 2. 后台定时（插件为 setInterval，扩展为 chrome.alarms）查任务状态；
  // 3. status=2 时从 delete_file_id / 保存目录定位视频，搜索字幕并取第一条；
  // 4. 复用 saveSubtitle 上传为「视频同名 .srt」到视频所在目录。
  startAutoSubtitleLoop() {
    if (this.autoSubtitleLoopStarted) return
    this.autoSubtitleLoopStarted = true
    // MV3 Service Worker 的 setInterval 会随 SW 回收而消失；扩展由 sw.js 的
    // chrome.alarms 负责唤醒，这里只在 Node 插件宿主里起常驻定时器。
    if (typeof chrome !== 'undefined' && chrome?.alarms) return
    const timer = setInterval(() => {
      if (!this.hasDueAutoSubtitleJobs()) return
      this.processAutoSubtitleJobs().catch((error) => this.log('[auto-subtitle] ' + (error?.message || error)))
    }, 30000)
    timer.unref?.()
    this.autoSubtitleLoopTimer = timer
  }

  hasDueAutoSubtitleJobs(now = Date.now()) {
    return Object.values(this.autoSubtitleJobs).some((job) => (
      job?.status === 'waiting' && (!job.nextCheckAt || Number(job.nextCheckAt) <= now)
    ))
  }

  ensureAutoSubtitleJobs() {
    // 扩展的 node-shim 在 hydrate 前读不到 chrome.storage；每次使用前把磁盘任务合回来，
    // 内存里的新状态优先，避免 SW 重启后把待处理任务弄丢。
    const loaded = readJson(this.autoSubtitleFile, {})
    if (loaded && typeof loaded === 'object' && Object.keys(loaded).length) {
      this.autoSubtitleJobs = { ...loaded, ...this.autoSubtitleJobs }
    }
  }

  ensureSettings() {
    // MV3 SW 重启时构造发生在 hydrate 之前，构造期可能只读到默认值；
    // 每次排队/处理前重读一次磁盘上的设置，避免用户关闭自动字幕后又被默认值打开。
    const loaded = readJson(this.settingsFile, {})
    if (loaded && typeof loaded === 'object') this.settings = { ...this.settings, ...loaded }
  }

  queueAutoSubtitleForTask(infoHash, options = {}) {
    this.ensureAutoSubtitleJobs()
    this.ensureSettings()
    const hash = text(infoHash).toLowerCase()
    if (!hash || this.settings.autoSubtitle === false) return null
    const existing = this.autoSubtitleJobs[hash]
    if (existing && (existing.status === 'waiting' || existing.status === 'processing' || existing.status === 'done')) {
      return this.publicAutoSubtitleJob(existing)
    }
    const linked = this.taskLinks[hash] || {}
    const job = {
      infoHash: hash,
      code: text(options.code || linked.code),
      name: text(options.name || linked.name),
      url: text(options.url || linked.url),
      wpPathId: text(options.wpPathId || this.settings.defaultSaveCid || '0'),
      status: 'waiting',
      message: '',
      error: '',
      attempts: 0,
      addedAt: Date.now(),
      updatedAt: Date.now(),
      nextCheckAt: 0,
      lastCheckedAt: 0,
      percent: 0,
    }
    this.autoSubtitleJobs[hash] = job
    this.pruneAutoSubtitleJobs()
    writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
    this.scheduleAutoSubtitleCheck(options.duplicate ? 800 : 2500)
    return this.publicAutoSubtitleJob(job)
  }

  cancelAutoSubtitleJob(infoHash) {
    this.ensureAutoSubtitleJobs()
    const hash = text(infoHash).toLowerCase()
    const job = this.autoSubtitleJobs[hash]
    if (!job || job.status === 'done' || job.status === 'cancelled') return
    job.status = 'cancelled'
    job.message = '云下载任务已删除'
    job.updatedAt = Date.now()
    writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
  }

  publicAutoSubtitleJob(job) {
    if (!job) return null
    return {
      status: text(job.status),
      message: text(job.message),
      error: text(job.error),
      query: text(job.query),
      attempts: num(job.attempts, 0),
      percent: num(job.percent, 0),
      updatedAt: num(job.updatedAt, 0),
      videoName: text(job.videoName),
      videoFileId: text(job.videoFileId),
      subtitleName: text(job.subtitleName),
      subtitleFileId: text(job.subtitleFileId),
      source: text(job.source),
      language: text(job.language),
    }
  }

  getAutoSubtitleJob(infoHash) {
    this.ensureAutoSubtitleJobs()
    return this.publicAutoSubtitleJob(this.autoSubtitleJobs[text(infoHash).toLowerCase()])
  }

  getAutoSubtitleJobs(infoHashes = null) {
    this.ensureAutoSubtitleJobs()
    const filter = Array.isArray(infoHashes)
      ? new Set(infoHashes.map((value) => text(value).toLowerCase()).filter(Boolean))
      : null
    const result = {}
    for (const [hash, job] of Object.entries(this.autoSubtitleJobs)) {
      if (filter && !filter.has(hash)) continue
      result[hash] = this.publicAutoSubtitleJob(job)
    }
    return result
  }

  pruneAutoSubtitleJobs() {
    const entries = Object.entries(this.autoSubtitleJobs)
      .sort((a, b) => num(b[1]?.updatedAt || b[1]?.addedAt, 0) - num(a[1]?.updatedAt || a[1]?.addedAt, 0))
    if (entries.length <= 200) return
    this.autoSubtitleJobs = Object.fromEntries(entries.slice(0, 200))
  }

  scheduleAutoSubtitleCheck(delay = 2500) {
    if (this.autoSubtitleKickTimer) return
    const timer = setTimeout(() => {
      this.autoSubtitleKickTimer = null
      this.processAutoSubtitleJobs().catch((error) => this.log('[auto-subtitle] ' + (error?.message || error)))
    }, Math.max(0, delay))
    timer.unref?.()
    this.autoSubtitleKickTimer = timer
  }

  processAutoSubtitleJobs(options = {}) {
    this.ensureAutoSubtitleJobs()
    this.ensureSettings()
    if (this.autoSubtitlePromise) return this.autoSubtitlePromise
    this.autoSubtitlePromise = this.runAutoSubtitleJobs(options)
      .finally(() => { this.autoSubtitlePromise = null })
    return this.autoSubtitlePromise
  }

  async runAutoSubtitleJobs(options = {}) {
    if (!this.loggedIn) return
    if (this.settings.autoSubtitle === false) {
      let changed = false
      for (const job of Object.values(this.autoSubtitleJobs)) {
        if (job?.status === 'waiting' || job?.status === 'processing') {
          job.status = 'cancelled'
          job.message = '自动字幕已关闭'
          job.updatedAt = Date.now()
          changed = true
        }
      }
      if (changed) writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
      return
    }
    const now = Date.now()
    // MV3 / 进程重启可能把任务停在 processing；超过 5 分钟视为中断，重新排队。
    for (const job of Object.values(this.autoSubtitleJobs)) {
      if (job?.status === 'processing' && now - num(job.processingStartedAt, 0) > 5 * 60 * 1000) {
        job.status = 'waiting'
        job.nextCheckAt = 0
        job.message = '上次处理中断，已重新排队'
      }
    }
    const due = Object.values(this.autoSubtitleJobs)
      .filter((job) => job?.status === 'waiting' && (options.force || !job.nextCheckAt || Number(job.nextCheckAt) <= now))
      .slice(0, Math.max(1, num(options.maxJobs, 2)))
    if (!due.length) return
    let taskItems = Array.isArray(options.tasks) ? options.tasks : null
    if (!taskItems) taskItems = (await this.listCloudTasks(100)).items || []
    const byHash = new Map()
    const byUrl = new Map()
    for (const task of taskItems) {
      if (task.infoHash) byHash.set(String(task.infoHash).toLowerCase(), task)
      if (task.url) byUrl.set(text(task.url), task)
    }
    for (const job of due) {
      const task = byHash.get(job.infoHash) || (job.url ? byUrl.get(text(job.url)) : null)
      job.lastCheckedAt = now
      if (!task) {
        job.percent = 0
        job.error = '等待任务出现在云下载列表'
        job.message = job.error
        job.nextCheckAt = now + 30000
        job.updatedAt = Date.now()
        continue
      }
      job.name = text(task.name) || job.name
      job.percent = num(task.percent, 0)
      job.updatedAt = Date.now()
      if (Number(task.status) === -1) {
        job.status = 'failed'
        job.error = text(task.error) || '云下载失败'
        job.message = job.error
        job.nextCheckAt = 0
        continue
      }
      if (Number(task.status) !== 2) {
        job.status = 'waiting'
        job.message = task.statusText || '等待云下载完成'
        job.nextCheckAt = now + 15000
        continue
      }
      job.status = 'processing'
      job.processingStartedAt = Date.now()
      job.message = '云下载完成，正在匹配字幕'
      job.updatedAt = Date.now()
      writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
      try {
        const result = await this.saveAutoSubtitleForTask(job, task)
        job.status = result.status
        job.message = result.message || ''
        job.error = result.error || ''
        job.query = result.query || job.query
        job.videoName = result.videoName || job.videoName
        job.videoFileId = result.videoFileId || job.videoFileId
        job.subtitleName = result.subtitleName || ''
        job.subtitleFileId = result.subtitleFileId || ''
        job.source = result.source || ''
        job.language = result.language || ''
        job.nextCheckAt = 0
      } catch (error) {
        job.attempts = num(job.attempts, 0) + 1
        job.error = error?.message || String(error)
        job.message = job.error
        if (job.attempts >= 3) {
          job.status = 'failed'
          job.nextCheckAt = 0
        } else {
          job.status = 'waiting'
          job.nextCheckAt = Date.now() + 60000
        }
      }
      job.updatedAt = Date.now()
      writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
    }
    this.pruneAutoSubtitleJobs()
    writeJson(this.autoSubtitleFile, this.autoSubtitleJobs)
  }

  findSubtitleQuery(job, task, video) {
    // 以实际落盘文件名优先：云下载任务名可能只有文件夹名，详情页传来的 code 也可能
    // 与用户最终选中的磁力不一致；视频文件里的番号才是真正要匹配的对象。
    const code =
      detectMovieCodeFromName(video?.name) ||
      detectMovieCodeFromName(task?.name) ||
      text(job.code)
    if (code) return { code }
    const keyword = stripVideoExtension(video?.name || task?.name)
    return keyword ? { keyword } : null
  }

  async findEntryByName(parentId, name) {
    const cid = text(parentId) || '0'
    const wanted = text(name).replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()
    if (!wanted) return null
    try {
      const result = await this.searchFiles(wanted.replace(/\.[a-z0-9]{1,8}$/i, '') || wanted, 0, 100, cid)
      const hit = (result.items || []).find((item) => item.name === wanted)
      if (hit) return hit
    } catch {
      /* fall through to directory listing */
    }
    let offset = 0
    for (let page = 0; page < 10; page += 1) {
      const result = await this.listFiles(cid, offset, 500)
      const hit = (result.items || []).find((item) => item.name === wanted)
      if (hit) return hit
      if (!result.hasMore || !result.items.length) break
      offset += result.items.length
    }
    return null
  }

  async firstVideoInFolder(folderId, depth = 0) {
    if (!folderId || depth > 2) return null
    const result = await this.listFiles(folderId, 0, 500)
    const videos = (result.items || [])
      .filter((item) => !item.isDir && isLikelyVideoEntry(item))
      .sort((a, b) => num(b.size, 0) - num(a.size, 0))
    if (videos.length) return videos[0]
    for (const item of result.items || []) {
      if (!item.isDir) continue
      const nested = await this.firstVideoInFolder(item.fileId, depth + 1)
      if (nested) return nested
    }
    return null
  }

  async resolveCloudTaskVideo(task, job = {}) {
    const parentId = text(task.parentId || job.wpPathId || this.settings.defaultSaveCid || '0')
    const candidateIds = [...new Set([
      task.savedFileId,
      task.deleteFileId,
      task.fileId,
      job.videoFileId,
    ].map((value) => text(value)).filter((value) => value && value !== '0'))]
    for (const fileId of candidateIds) {
      try {
        const info = await this.getFileInfo(fileId)
        if (info.isDir) {
          const nested = await this.firstVideoInFolder(info.fileId)
          if (nested) return nested
        } else if (isLikelyVideoEntry(info)) {
          return info
        }
      } catch {
        /* 可能已完成转存，file_id 失效；继续用目录名兜底 */
      }
    }
    for (const name of [task.savedPath, task.name].map((value) => text(value)).filter(Boolean)) {
      const entry = await this.findEntryByName(parentId, name)
      if (!entry) continue
      if (entry.isDir) {
        const nested = await this.firstVideoInFolder(entry.fileId)
        if (nested) return nested
      } else if (isLikelyVideoEntry(entry)) {
        return entry
      }
    }
    const code = text(job.code) || detectMovieCodeFromName(task.name)
    if (code) {
      try {
        const result = await this.searchFiles(code, 0, 100, parentId)
        const hit = (result.items || []).find((item) => !item.isDir && isLikelyVideoEntry(item) && fileCodeMatch(item.name, code))
        if (hit) return hit
      } catch {
        /* ignore */
      }
    }
    return null
  }

  pickAutoSubtitleResult(result, query = {}) {
    const items = Array.isArray(result?.items) ? result.items : []
    if (!items.length) return null
    const code = text(query.code)
    if (!code) return items[0]
    // 迅雷的模糊搜索会把 NYKD-092 搜出 NYKD-077；自动保存绝不能拿错片子的字幕。
    // 只接受文件名/标题里确实包含目标番号的结果，再按原排序取第一条。
    return items.find((item) => (
      fileCodeMatch(item?.name, code) || fileCodeMatch(item?.title, code)
    )) || null
  }

  async saveAutoSubtitleForTask(job, task) {
    const video = await this.resolveCloudTaskVideo(task, job)
    if (!video) throw makeError('云下载已完成，但在网盘里没有找到对应视频文件', { status: 404 })
    const query = this.findSubtitleQuery(job, task, video)
    if (!query) {
      return { status: 'skipped', message: '无法从文件名识别番号，已跳过字幕匹配', videoName: video.name, videoFileId: video.fileId }
    }
    job.query = query.code || query.keyword
    job.videoName = video.name
    job.videoFileId = video.fileId
    let result = await this.searchSubtitlesFn(query.code ? { code: query.code } : { keyword: query.keyword })
    let item = this.pickAutoSubtitleResult(result, query)
    // 番号匹配不到时再用完整文件名试一次；有些片源标题比番号更容易命中字幕站。
    if (!item && query.code) {
      const keyword = stripVideoExtension(video.name || task.name)
      if (keyword && normalizeCode(keyword) !== normalizeCode(query.code)) {
        result = await this.searchSubtitlesFn({ keyword })
        item = this.pickAutoSubtitleResult(result, { keyword })
      }
    }
    if (!item?.token) {
      return { status: 'skipped', message: '未找到可用字幕', query: job.query, videoName: video.name, videoFileId: video.fileId }
    }
    const fetched = await this.fetchSubtitleFn(item.token)
    if (!fetched?.content?.trim()) throw makeError('字幕内容为空', { status: 502 })
    const saved = await this.saveSubtitle(
      video.fileId,
      fetched.content,
      fetched.format || item.format || 'srt',
      video.parentId || job.wpPathId || '',
    )
    return {
      status: 'done',
      message: saved?.skipped ? '同名字幕已存在，已跳过上传' : '已自动匹配并保存字幕',
      query: job.query,
      videoName: video.name,
      videoFileId: video.fileId,
      subtitleName: saved?.name || item.name || '',
      subtitleFileId: saved?.fileId || '',
      source: item.source || '',
      language: item.language || '',
    }
  }

  async getSettings() {
    this.ensureSettings()
    return { ...this.settings }
  }

  async updateSettings(payload = {}) {
    this.settings = {
      ...this.settings,
      rootCid: text(payload.rootCid ?? this.settings.rootCid) || '0',
      defaultSaveCid: text(payload.defaultSaveCid ?? this.settings.defaultSaveCid) || '0',
      autoCleanDays: Math.max(0, Math.min(365, num(payload.autoCleanDays, this.settings.autoCleanDays || 0))),
      autoSubtitle: payload.autoSubtitle === undefined ? this.settings.autoSubtitle !== false : Boolean(payload.autoSubtitle),
    }
    writeJson(this.settingsFile, this.settings)
    return { ...this.settings }
  }
}

function extractInfoHash(value) {
  const raw = String(value || '')
  const magnet = raw.match(/(?:btih|btih:)([a-z0-9]{32,40})/i)
  if (magnet) return magnet[1].toLowerCase()
  // ed2k://|file|name|size|HASH|/ —— 115 的任务列表也用这个 32 位 hash 作为 info_hash。
  const ed2k = raw.match(/ed2k:\/\/\|file\|[^|]*\|\d+\|([a-f0-9]{32})\|\//i)
  return ed2k ? ed2k[1].toLowerCase() : ''
}

function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0
    const chunks = []
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > limit) {
        reject(makeError('请求体过大', { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(makeError('请求体不是合法 JSON', { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  if (res.headersSent) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function ok(res, data) {
  sendJson(res, 200, { ok: true, data })
}

function fail(res, status, error) {
  sendJson(res, status || 500, {
    ok: false,
    error: typeof error === 'string' ? error : error?.message || String(error),
  })
}

export function create115Service(options = {}) {
  return new Drive115Service(options)
}

export function get115Service(options = {}) {
  if (!serviceSingleton) serviceSingleton = new Drive115Service(options)
  return serviceSingleton
}

export async function handle115Api(req, res, url, pathname) {
  const service = get115Service()
  const pathName = pathname || '/115'
  const query = url.searchParams
  try {
    if (pathName === '/115/health') {
      return ok(res, { service: '115', loggedIn: service.loggedIn })
    }
    if (pathName === '/115/status' && req.method === 'GET') {
      return ok(res, await service.getStatus(query.get('refresh') === '1'))
    }
    if (pathName === '/115/auth/qr' && req.method === 'POST') {
      return ok(res, await service.startQrLogin())
    }
    const qrPoll = pathName.match(/^\/115\/auth\/qr\/([a-f0-9]+)$/)
    if (qrPoll && req.method === 'GET') {
      return ok(res, await service.pollQrLogin(qrPoll[1]))
    }
    if (pathName === '/115/auth/cookie' && req.method === 'POST') {
      const body = await readJsonBody(req)
      return ok(res, await service.importCookie(body.cookie))
    }
    if (pathName === '/115/logout' && req.method === 'POST') {
      service.clearSession()
      return ok(res, { loggedIn: false })
    }
    if (pathName === '/115/matches' && req.method === 'GET') {
      if (!service.loggedIn) return ok(res, { code: text(query.get('code')), items: [], loggedIn: false })
      const status = await service.getStatus()
      // 只有服务端明确判定会话无效才算「过期」；网络抖动时仍尝试匹配，
      // 失败也把真实原因带回去，而不是笼统地报「未登录」。
      if (!status.loggedIn) return ok(res, { code: text(query.get('code')), items: [], loggedIn: false, expired: true })
      const result = await service.findMatches(query.get('code'))
      return ok(res, { ...result, loggedIn: true, stale: Boolean(status.stale) })
    }
    if (pathName === '/115/files' && req.method === 'GET') {
      const cid = text(query.get('cid')) || '0'
      if (text(query.get('search'))) {
        const result = await service.searchFiles(query.get('search'), query.get('offset'), query.get('limit'))
        return ok(res, result)
      }
      return ok(res, await service.listFiles(cid, query.get('offset'), query.get('limit')))
    }
    if (pathName === '/115/wall' && req.method === 'GET') {
      if (!service.loggedIn) return ok(res, { items: [], loggedIn: false, total: 0, matched: 0 })
      const status = await service.getStatus()
      if (!status.loggedIn) return ok(res, { items: [], loggedIn: false, expired: true, total: 0, matched: 0 })
      // 「封面墙」：把视频库里的文件按番号与本地足迹做匹配，显示出封面。
      //
      // 为什么只用本地足迹、不调任何外部接口：
      //   · 115 与 JavDB 都有风控，一次墙要匹配上百个文件，逐个查 JavDB 必然被封；
      //   · 足迹里已经有 code / title / thumb / cover / id，够用了；
      //   · 用户的实际路径是「详情页 → 云下载」，所以下载过的片子大概率在足迹里。
      // 结果按 (fileId, code) 缓存，翻页/切 tab 不会重复算。
      let library = []
      try {
        library = JSON.parse(text(query.get('library')) || '[]')
      } catch {
        library = []
      }
      const result = await service.buildCoverWall({
        cid: text(query.get('cid')) || '0',
        limit: Math.max(1, Math.min(2000, num(query.get('limit'), 1200))),
        library: Array.isArray(library) ? library : [],
        // 只有显式 scan=1 才真正扫 115；否则读上次落盘的快照。
        scan: text(query.get('scan')) === '1',
      })
      return ok(res, { ...result, loggedIn: true })
    }
    if (pathName === '/115/play' && req.method === 'GET') {
      const fileId = text(query.get('fileId'))
      if (!fileId) return fail(res, 400, '缺少 fileId')
      const playback = await service.resolvePlayback(fileId)
      const token = service.signToken({
        fid: playback.fileId,
        pcode: playback.pickCode,
        kind: playback.kind,
        title: playback.title,
      })
      return ok(res, {
        ...playback,
        url: `${STREAM_PREFIX}?token=${encodeURIComponent(token)}`,
      })
    }
    if (pathName === '/115/subtitles/save' && req.method === 'POST') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const body = await readJsonBody(req, 4 * 1024 * 1024)
      return ok(res, await service.saveSubtitle(body.fileId, body.content, body.format, body.parentId))
    }
    if (pathName === '/115/subtitles/file' && req.method === 'GET') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const fileId = text(query.get('fileId'))
      if (!fileId) return fail(res, 400, '缺少 fileId')
      return ok(res, await service.getSubtitleForVideo(fileId))
    }
    if (pathName === '/115/debug/upload' && req.method === 'GET') {
      return ok(res, service.lastUploadDebug || { message: '还没有上传记录' })
    }
    if (pathName === '/115/tasks' && req.method === 'GET') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const tasks = await service.listCloudTasks(query.get('limit'))
      // 用本次已拉到的任务列表检查自动字幕，避免重复请求 115；没有到期的任务时立即返回。
      // 自动字幕失败不能把任务列表一起打挂，这里单独吞掉并交给 debug/任务状态展示。
      await service.processAutoSubtitleJobs({ tasks: tasks.items }).catch((error) => {
        try { service.log('[auto-subtitle] ' + (error?.message || error)) } catch { /* ignore */ }
      })
      const sign = await service.getCloudSign()
      return ok(res, {
        ...tasks,
        quota: tasks.quota ?? sign?.quota ?? sign?.data?.quota ?? null,
        autoSubtitles: service.getAutoSubtitleJobs((tasks.items || []).map((item) => item.infoHash)),
      })
    }
    if (pathName === '/115/tasks' && req.method === 'POST') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const body = await readJsonBody(req)
      const task = await service.addCloudTask(body.url, {
        code: body.code,
        name: body.name,
        wpPathId: body.wpPathId,
      })
      return ok(res, { ...task, autoSubtitle: task.autoSubtitle || service.getAutoSubtitleJob(task.infoHash) })
    }
    const taskMatch = pathName.match(/^\/115\/tasks\/([^/]+)$/)
    if (taskMatch && req.method === 'DELETE') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      return ok(res, await service.deleteCloudTask(decodeURIComponent(taskMatch[1])))
    }
    const fileMatch = pathName.match(/^\/115\/files\/([^/]+)$/)
    if (fileMatch && req.method === 'DELETE') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const id = decodeURIComponent(fileMatch[1])
      const mode = text(query.get('mode')) || 'recycle'
      if (mode === 'purge') {
        return fail(res, 400, '请先把文件移入回收站，再到回收站彻底删除')
      }
      return ok(res, await service.deleteFiles([id]))
    }
    if (pathName === '/115/recycle' && req.method === 'GET') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      return ok(res, await service.listRecycle(query.get('offset'), query.get('limit')))
    }
    if (pathName === '/115/recycle/restore' && req.method === 'POST') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const body = await readJsonBody(req)
      return ok(res, await service.restoreRecycle(body.ids))
    }
    if (pathName === '/115/recycle/clean' && req.method === 'POST') {
      if (!service.loggedIn) return fail(res, 401, '115 未登录')
      const body = await readJsonBody(req)
      return ok(res, await service.cleanRecycle(body.ids, body.password))
    }
    if (pathName === '/115/settings' && req.method === 'GET') {
      return ok(res, await service.getSettings())
    }
    if (pathName === '/115/settings' && req.method === 'PUT') {
      const body = await readJsonBody(req)
      return ok(res, await service.updateSettings(body))
    }
    return fail(res, 404, `未知接口 ${pathName}`)
  } catch (error) {
    const status = error?.status || (isAuthError(error) ? 401 : 500)
    return fail(res, status, error)
  }
}

export const __test = {
  API,
  normalizeCode,
  codeVariants,
  fileCodeMatch,
  normalizeFile,
  normalizeTask,
  detectMovieCodeFromName,
  stripVideoExtension,
  extractInfoHash,
  parseSize,
  mapTaskStatus,
  isAllowedStreamHost,
  m115Encode,
  m115Decode,
  buildSubtitleFileName,
  makeUploadPayload,
  decodeUploadResponse,
  ecdhEncodeToken,
  crc32,
  lz4BlockDecompress,
}
