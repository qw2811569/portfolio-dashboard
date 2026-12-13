// Preserve chunk boundaries (including a UTF-8 character split across writes).
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
})

export function timestampLines(stream) {
  const write = stream.write.bind(stream)
  let start = true
  stream.write = (chunk, encoding, callback) => {
    const bytes =
      typeof chunk === 'string'
        ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8')
        : Buffer.from(chunk)
    const parts = []
    let offset = 0
    while (offset < bytes.length) {
      if (start)
        parts.push(
          Buffer.from(clock.format(new Date()).replace(' ', 'T').replace(',', '.') + '+08:00 ')
        )
      const end = bytes.indexOf(10, offset)
      start = end !== -1
      parts.push(bytes.subarray(offset, start ? end + 1 : bytes.length))
      if (!start) break
      offset = end + 1
    }
    return write(Buffer.concat(parts), typeof encoding === 'function' ? encoding : callback)
  }
}

timestampLines(process.stderr)
