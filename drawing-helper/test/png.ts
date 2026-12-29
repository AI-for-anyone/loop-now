// Reads a PNG of 8 bits per channel, which is what the program and Chrome write.
import { inflateSync } from 'node:zlib'

export type Picture = { width: number; height: number; at: (x: number, y: number) => [red: number, green: number, blue: number, alpha: number] }

export function readPng(file: Buffer): Picture {
  if (file.toString('latin1', 1, 4) !== 'PNG') throw new Error('no PNG')
  const width = file.readUInt32BE(16)
  const height = file.readUInt32BE(20)
  const channels = { 2: 3, 6: 4 }[file[25]!]
  if (file[24] !== 8 || !channels || file[28] !== 0) throw new Error('a PNG of a kind this does not read')
  const packed: Buffer[] = []
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) if (file.toString('latin1', at + 4, at + 8) === 'IDAT') packed.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)))
  const data = inflateSync(Buffer.concat(packed))
  const stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)]!
    for (let i = 0; i < stride; i++) {
      const left = i < channels ? 0 : pixels[y * stride + i - channels]!
      const up = y ? pixels[(y - 1) * stride + i]! : 0
      const corner = y && i >= channels ? pixels[(y - 1) * stride + i - channels]! : 0
      const guess = left + up - corner
      const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)]
      pixels[y * stride + i] = data[y * (stride + 1) + 1 + i]! + [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][filter]!
    }
  }
  return { width, height, at: (x, y) => [0, 1, 2, 3].map((channel) => (channel < channels ? pixels[y * stride + x * channels + channel]! : 255)) as [number, number, number, number] }
}

// How much two pictures of the same size differ: the average colour of every square of `size` pixels, and of these the squares that
// are furthest apart (0 to 255), with the place of each. The edges of letters differ between two programs that draw; the amount of ink
// and its place do not.
export function difference(one: Picture, other: Picture, size = 12): { apart: number; x: number; y: number }[] {
  const average = (picture: Picture, x0: number, y0: number) => {
    const sum = [0, 0, 0]
    let count = 0
    for (let y = y0; y < Math.min(y0 + size, one.height, other.height); y++) for (let x = x0; x < Math.min(x0 + size, one.width, other.width); x++, count++) picture.at(x, y).slice(0, 3).forEach((value, channel) => (sum[channel]! += value))
    return sum.map((value) => value / count)
  }
  const squares = []
  for (let y = 0; y < Math.min(one.height, other.height); y += size) for (let x = 0; x < Math.min(one.width, other.width); x += size) {
    const second = average(other, x, y)
    squares.push({ apart: Math.round(Math.max(...average(one, x, y).map((value, channel) => Math.abs(value - second[channel]!)))), x, y })
  }
  return squares.sort((a, b) => b.apart - a.apart)
}
