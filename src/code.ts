/** A code that came by text message and popped up on the screen: finds it in the words that were read there. */
const ABOUT = /验证码|校验码|动态码|动态密码|确认码|随机码|verification|security code|passcode|one[- ]time|\bOTP\b|\bcode\b/i

export function codeIn(lines: string[]): string | undefined {
  const text = lines.join(' \n ')
  const key = ABOUT.exec(text)
  if (!key) return undefined
  let best: { code: string; far: number } | undefined
  // Four to eight digits, also "G-123456" and "123 456"; not a part of a longer number, a date, a time or a price.
  for (const m of text.matchAll(/(?<![\d.:/¥$*-])(?:[A-Z]-)?(\d{3}[ -]\d{3}|\d{4,8})(?![\d:/]|\.\d|\s*[元年月日号秒分])/g)) {
    const code = m[1]!.replace(/[ -]/g, '')
    if (/^(19|20)\d\d$/.test(code) && !/[码code]\D{0,6}$/i.test(text.slice(0, m.index))) continue
    const far = Math.abs(m.index - key.index)
    if (!best || far < best.far) best = { code, far }
  }
  return best && best.far < 80 ? best.code : undefined
}
