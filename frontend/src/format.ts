// Session initialization supplies the same zone that drives cron.
export let timezone = 'Asia/Seoul'
export function setTimezone(id: string) {
  new Intl.DateTimeFormat('en', { timeZone: id })
  timezone = id
}
export function timestamp(value: string | null, locale = 'sv-SE', label = false) {
  return value
    ? new Date(value).toLocaleString(locale, {
        timeZone: timezone,
        timeZoneName: label ? 'short' : undefined,
      })
    : '—'
}
export function clock(value: string) {
  return new Date(value).toLocaleTimeString('sv-SE', { timeZone: timezone })
}
