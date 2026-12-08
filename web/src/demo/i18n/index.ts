import { locale } from '@/i18n/locale'
import { sample as enUS } from './en-US/sample'
import { sample as zhCN } from './zh-CN/sample'

type Widen<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => Widen<R>
    : { readonly [K in keyof T]: Widen<T[K]> }

// The shape of the demo's sample content, in the console's UI language.
export type SampleCopy = Widen<typeof zhCN>

export const sample: SampleCopy = locale === 'en-US' ? enUS : zhCN
