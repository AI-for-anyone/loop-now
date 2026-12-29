declare module 'tinycolor2' {
  export default function tinycolor(color: string): { isValid(): boolean; getAlpha(): number; toHexString(): string; toRgbString(): string }
}
