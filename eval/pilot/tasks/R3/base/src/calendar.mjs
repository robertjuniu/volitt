// Dia útil: segunda a sexta, fora dos feriados da lista ("AAAA-MM-DD"). A lista vem de quem chama e já inclui os
// móveis do ano (Carnaval, Sexta-feira Santa, Corpus Christi), que variam por cidade: a função não inventa feriado.
export function isBusinessDay(date, holidays = []) {
  const d = new Date(date + 'T12:00:00Z')
  const wd = d.getUTCDay()
  if (wd === 0 || wd === 6) return false
  return !holidays.includes(date)
}
