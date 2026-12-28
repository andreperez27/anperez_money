// ============================================================================
// PONTO INTELIGENTE — lógica pura de jornada por EXCEÇÕES (src/lib/pontoCalc.js)
// ============================================================================
// Regras portadas do app antigo (Controle_Horas\dist_android\logic\calculos.py),
// adaptadas ao modelo do app novo (decidido com André em 01/09/2026):
//
//   1. CARGA PADRÃO é constante e NUNCA é lançada:
//        Seg–Sex  20:30 → 03:00  = 6,5h
//        Sáb      20:30 → 02:00  = 5,5h
//        Domingo  sem carga (off)
//      Dia sem lançamento na tabela ponto_excecoes = carga cumprida.
//   2. FERIADO vem de tabela (ponto_feriados), não de set fixo no código.
//      Folga em feriado = nada a lançar. TRABALHAR em domingo OU feriado =
//      lançamento tipo 'domfer': base 0, toda hora trabalhada é extra, e o
//      valor da diária é congelado pela HORA DE SAÍDA (mesma regra do antigo):
//        saída depois das 04:00 (e antes das 18:00) → diária maior (ate6);
//        caso contrário → diária normal (ate4).
//   3. HORA EXTRA em dia normal = lançamento tipo 'he': horas menos a base
//      do dia (6,5h seg–sex / 5,5h sáb); valor = he × R$/h. Sem adicional
//      noturno — a duração do turno que cruza a meia-noite é calculada como
//      no antigo (saida <= entrada → +1 dia).
//   3b. COMPENSAÇÃO (regra ajustada em 01/09/2026): se a CARGA HORÁRIA for
//      IGUAL à esperada (he = 0) MAS o relógio de entrada/saída fugir do
//      horário padrão, AINDA ASSIM SE LANÇA tipo 'he' (he = 0), registrando a
//      entrada e a saída para efeito de CONTROLE de que houve compensação de
//      uma hora faltante. Só o horário padrão EXATO (seg–sex 20:30→03:00 /
//      sáb 20:30→02:00) dispensa lançamento — e é o que a exportação do app
//      antigo descarta.
//   4. FÉRIAS por INTERVALO (data início/fim; dia único = início igual a fim),
//      salvas na tabela ponto_ferias (NÃO são mais exceções diárias): o dia em
//      férias conta como carga cumprida sem exigir lançamento, some do mês no
//      fecharPeriodo (diasFerias) e é abatido da carga esperada. O app controla
//      o SALDO de 15 dias por ano (QUOTA_FERIAS_ANUAL).
//   5. VALORES em R$ entram por parâmetro (config) e devem ser congelados na
//      GRAVAÇÃO pelo hook — esta lib só calcula com o que recebe.
//
// Todos os cálculos usam UTC sobre data civil 'YYYY-MM-DD' e minutos remotos
// de epoch para hora — nenhuma dependência de fuso do navegador (mesma
// disciplina de src/lib/semana.js).
// ============================================================================

// ---------------------------------------------------------------------------
// Configuração padrão (valores REAJUSTADOS do app antigo — migration 22)
// ---------------------------------------------------------------------------
export const VALORES_PADRAO_PONTO = {
  fixoSemana: 1650.0,
  heHora: 40.0,
  domferAte4: 400.0,
  domferAte6: 500.0,
}

// Carga padrão por dia da semana ISO do módulo (0 = segunda … 6 = domingo).
// null = sem carga (domingo).
export const CARGA_PADRAO = {
  0: { entrada: '20:30', saida: '03:00' },
  1: { entrada: '20:30', saida: '03:00' },
  2: { entrada: '20:30', saida: '03:00' },
  3: { entrada: '20:30', saida: '03:00' },
  4: { entrada: '20:30', saida: '03:00' },
  5: { entrada: '20:30', saida: '02:00' },
  6: null,
}

// Saldo anual de férias do André (15 dias no ano).
export const QUOTA_FERIAS_ANUAL = 15

// Base diária padrão em horas (mesma do antigo jornada_base_horas).
export const BASE_HORAS_POR_DIA = { 0: 6.5, 1: 6.5, 2: 6.5, 3: 6.5, 4: 6.5, 5: 5.5, 6: 0 }

const MS_DIA = 86_400_000

// ---------------------------------------------------------------------------
// Validação de data civil (mesma disciplina de semana.js)
// ---------------------------------------------------------------------------
export function validarDataISO(dataISO) {
  if (typeof dataISO !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) {
    throw new Error(`Data inválida ("${dataISO}"): use o formato YYYY-MM-DD.`)
  }
  const [ano, mes, dia] = dataISO.split('-').map(Number)
  const ts = Date.UTC(ano, mes - 1, dia)
  const volta = new Date(ts)
  if (
    volta.getUTCFullYear() !== ano ||
    volta.getUTCMonth() !== mes - 1 ||
    volta.getUTCDate() !== dia
  ) {
    throw new Error(`Data inexistente no calendário ("${dataISO}").`)
  }
  return ts
}

// ---------------------------------------------------------------------------
// Horas
// ---------------------------------------------------------------------------
// '20:30' → 1230 (minutos do dia). Rejeita formatos soltos e horas inválidas.
export function horaEmMinutos(hhmm) {
  if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm.trim())) {
    throw new Error(`Hora inválida ("${hhmm}"): use o formato HH:MM (ex.: 20:30).`)
  }
  const [h, m] = hhmm.trim().split(':').map(Number)
  if (h > 23 || m > 59) {
    throw new Error(`Hora inexistente ("${hhmm}").`)
  }
  return h * 60 + m
}

export function minutosEmHora(min) {
  const hh = String(Math.floor(min / 60)).padStart(2, '0')
  const mm = String(min % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

// Duração do turno cruzando a meia-noite (regra herdada do app antigo):
// saida <= entrada → +1 dia. Devolve horas com até 2 casas.
export function duracaoTurno(entrada, saida) {
  const e = horaEmMinutos(entrada)
  const s = horaEmMinutos(saida)
  const duracaoMin = s <= e ? s + 24 * 60 - e : s - e
  return Math.round((duracaoMin / 60) * 100) / 100
}

// ---------------------------------------------------------------------------
// Classificação do dia
// ---------------------------------------------------------------------------
// Dia da semana ISO do módulo: 0 = segunda … 6 = domingo.
export function diaSemanaIso(dataISO) {
  const ts = validarDataISO(dataISO)
  return (new Date(ts).getUTCDay() + 6) % 7
}

export function ehDomingo(dataISO) {
  return diaSemanaIso(dataISO) === 6
}

// feriados: array de { data: 'YYYY-MM-DD' } ou de 'YYYY-MM-DD'.
export function ehFeriado(dataISO, feriados = []) {
  return feriados.some((f) => (typeof f === 'string' ? f : f.data) === dataISO)
}

// Base diária (seg–sex 6,5h / sáb 5,5h / domingo 0h — antigo jornada_base_horas).
export function baseDoDia(dataISO) {
  return BASE_HORAS_POR_DIA[diaSemanaIso(dataISO)]
}

// Turno padrão do dia ({ entrada, saida }) ou null no domingo.
export function turnoPadrao(dataISO) {
  return CARGA_PADRAO[diaSemanaIso(dataISO)]
}

// Classifica o dia para o cálculo de exceções:
//   'domfer'  → domingo ou feriado (base 0; toda hora é extra, diária paga)
//   'he'      → dia normal (seg–sáb fora de feriado; HE = horas − base)
export function classificarDia(dataISO, feriados = []) {
  if (ehDomingo(dataISO) || ehFeriado(dataISO, feriados)) return 'domfer'
  return 'he'
}

// Horário PADRÃO EXATO do dia? Só há padrão em dia útil (seg–sáb não
// feriado); em dom/fer qualquer trabalho já é exceção. Serve para a prévia
// não sugerir lançamento do próprio padrão e identificar COMPENSAÇÃO.
export function ehTurnoPadrao(dataISO, entrada, saida, feriados = []) {
  const padrao = turnoPadrao(dataISO)
  return (
    classificarDia(dataISO, feriados) === 'he' &&
    !!padrao &&
    padrao.entrada === entrada &&
    padrao.saida === saida
  )
}

// Rótulo da exceção para a UI (informativo — NÃO altera o tipo gravado, que
// continua 'he'/'domfer' definido pela data):
//   'padrao'       → horário padrão exato em dia útil: dispensa lançamento.
//   'compensacao'  → carga igual à esperada com horário atípico: LANÇA-SE
//                    (tipo 'he', he = 0) registrando entrada/saída por
//                    controle — compensação de uma hora faltante.
//   'he'           → dia útil acima (ou abaixo) da base.
//   'domfer'       → domingo/feriado trabalhado.
export function classificarTurnoParaUI(dataISO, { entrada, saida }, { feriados = [] } = {}) {
  const tipo = classificarDia(dataISO, feriados)
  if (tipo === 'domfer') return 'domfer'
  if (ehTurnoPadrao(dataISO, entrada, saida, feriados)) return 'padrao'
  const horas = duracaoTurno(entrada, saida)
  const base = baseDoDia(dataISO)
  if (Math.abs(horas - base) < 0.005) return 'compensacao'
  return 'he'
}

// ---------------------------------------------------------------------------
// Cálculo de um lançamento de trabalho (he/domfer)
// ---------------------------------------------------------------------------
// Recebe entrada/saída reais e devolve TUDO o que a tabela ponto_excecoes
// precisa guardar, já com os valores em R$ usando a config vigente no
// momento — cabe ao hook CONGELAR esses valores no INSERT (como o antigo
// congelava no upsert_registro). A classificação por data define o tipo
// (quem escolheu "he" num domingo recebe 'domfer' — nunca contradiz a regra).
// config: { heHora, domferAte4, domferAte6 } (totais default em
// VALORES_PADRAO_PONTO; fixoSemana também entra congelado no resultado).
export function calcularLancamento(dataISO, { entrada, saida }, { feriados = [], config = VALORES_PADRAO_PONTO } = {}) {
  validarDataISO(dataISO)
  const tipo = classificarDia(dataISO, feriados)
  const horas = duracaoTurno(entrada, saida)

  if (tipo === 'domfer') {
    // base 0 → toda hora é extra; mas o lançamento conta como dom/fer, não
    // como HE da semana. Diária escolhida pela hora de saída (regra antiga):
    // depois das 04:00 e antes das 18:00 → diária maior (ate6).
    const [h, m] = saida.split(':').map(Number)
    const diariaMaior = (h > 4 && h < 18) || (h === 4 && m > 0)
    const valorDomfer = horas > 0 ? (diariaMaior ? config.domferAte6 : config.domferAte4) : 0
    return {
      tipo,
      horas,
      he: 0,
      domferQtd: horas > 0 ? 1 : 0,
      valorHe: 0,
      valorDomfer,
    }
  }

  // Dia normal: HE = horas trabalhadas menos a base do dia (min. 0 — atraso
  // abaixo da base ainda não é regra do módulo, então não gera "negativo").
  const base = baseDoDia(dataISO)
  const he = Math.max(0, Math.round((horas - base) * 100) / 100)
  return {
    tipo,
    horas,
    he,
    domferQtd: 0,
    valorHe: Math.round(he * config.heHora * 100) / 100,
    valorDomfer: 0,
  }
}

// Lançamento de FÉRIAS (avulsas, sem horário): marca o dia como cumprido.
export function marcarFerias() {
  return {
    tipo: 'ferias',
    horas: 0,
    he: 0,
    domferQtd: 0,
    valorHe: 0,
    valorDomfer: 0,
  }
}

// ---------------------------------------------------------------------------
// Férias por INTERVALO (tabela ponto_ferias) — contagem e saldo do ano
// ---------------------------------------------------------------------------
// Um período é { data_inicio, data_fim } (ISO). Dia único = início igual a fim.
// A contagem é por DIAS DE CALENDÁRIO (inclusive), como manda a regra: 15 dias
// por ano (QUOTA_FERIAS_ANUAL). Períodos não podem se sobrepor (exclusion
// constraint no banco) e o hook valida o saldo antes de gravar.
export function diasIntervaloInclusive(inicioISO, fimISO) {
  const ini = validarDataISO(inicioISO)
  const fim = validarDataISO(fimISO)
  if (fim < ini) throw new Error('inicioISO não pode ser maior que fimISO.')
  return Math.round((fim - ini) / MS_DIA) + 1
}

export function qtdDiasIntervalo({ data_inicio, data_fim }) {
  return diasIntervaloInclusive(data_inicio, data_fim)
}

// Dias do intervalo que caem dentro do ano (clampa as pontas).
export function diasIntervaloNoAno({ data_inicio, data_fim }, ano) {
  const a = String(ano)
  const ini = data_inicio < `${a}-01-01` ? `${a}-01-01` : data_inicio
  const fim = data_fim > `${a}-12-31` ? `${a}-12-31` : data_fim
  if (fim < ini) return 0
  return diasIntervaloInclusive(ini, fim)
}

// Total de dias de férias usados no ano (soma dos intervalos, sem duplicar
// sobreposições — que são rejeitadas pelo banco).
export function feriasUsadasNoAno(ferias = [], ano) {
  return ferias.reduce((acc, f) => acc + diasIntervaloNoAno(f, ano), 0)
}

// Dias ainda disponíveis no ano (15 − usados).
export function saldoFeriasNoAno(ferias = [], ano) {
  return QUOTA_FERIAS_ANUAL - feriasUsadasNoAno(ferias, ano)
}

// Carga cumprida para exibição (UI): soma da carga esperada + horas extras
// registradas + horas trabalhadas em domingo/feriado. A decisão de contar
// (ou não) o dom/fer aqui é da UI — este helper entrega a carte completa:
//   cargaEsperada + resumo.he + resumo.horasDomfer
// Separado em lib pura para teste e reuso (equivale ao total exibido no card
// "Carga horária" da semana). Sem férias/feriados extras, basta passar as
// exceções e a janela.
export function cargaCumpridaHoras(excecoes, { inicioISO, fimISO }, ferias, feriados) {
  const resumo = fecharPeriodo(excecoes, { inicioISO, fimISO }, ferias)
  const esperada = cargaEsperadaHoras(inicioISO, fimISO, feriados, ferias)
  return Math.round((esperada + resumo.he + resumo.horasDomfer) * 100) / 100
}

// Dias do intervalo que se sobrepõem à janela [inicioISO, fimISO] (inclusive).
export function diasIntervaloNaJanela({ data_inicio, data_fim }, inicioISO, fimISO) {
  const ini = inicioISO && data_inicio < inicioISO ? inicioISO : data_inicio
  const fim = fimISO && data_fim > fimISO ? fimISO : data_fim
  if (fim < ini) return 0
  return diasIntervaloInclusive(ini, fim)
}

// ---------------------------------------------------------------------------
// Períodos (mesma disciplina de semana.js: UTC + data civil)
// ---------------------------------------------------------------------------
// Devolve a lista de datas 'YYYY-MM-DD' de [inicioISO, fimISO] (inclusive),
// na ordem do calendário, somando a carga esperada total.
export function diasDoPeriodo(inicioISO, fimISO) {
  const ini = validarDataISO(inicioISO)
  const fim = validarDataISO(fimISO)
  if (fim < ini) throw new Error('inicioISO não pode ser maior que fimISO.')

  const dias = []
  for (let ts = ini; ts <= fim; ts += MS_DIA) {
    dias.push(new Date(ts).toISOString().slice(0, 10))
  }
  return dias
}

// Carga ESPERADA (em horas) de um período: soma a base padrão de cada dia
// útil (seg–sáb NÃO feriado E NÃO em férias). Domingos e feriados não somam —
// trabalhar neles é exceção domfer, não carga; dias em férias também não somam
// (o intervalo de férias conta como carga cumprida, decisão de 01/09/2026).
// Falta (resposta 3): dia com falta sai da esperada como o feriado — dia
// inteiro zera o dia, parcial abate só os minutos faltados.
export function cargaEsperadaHoras(inicioISO, fimISO, feriados = [], ferias = [], faltas = []) {
  const emFerias = (data) =>
    ferias.some((f) => f.data_inicio <= data && data <= f.data_fim)
  const minFalta = mapaMinutosFalta(faltas, inicioISO, fimISO)
  return diasDoPeriodo(inicioISO, fimISO).reduce((acc, data) => {
    if (classificarDia(data, feriados) !== 'he' || emFerias(data)) return acc
    return acc + Math.max(0, baseDoDia(data) - (minFalta.get(data) ?? 0) / 60)
  }, 0)
}

// Mapa data → minutos faltados (só tipo falta, dentro da janela). Interno.
function mapaMinutosFalta(faltas = [], inicioISO, fimISO) {
  const mapa = new Map()
  for (const f of faltas ?? []) {
    if (!f || f.tipo !== 'falta') continue
    const data = String(f.data)
    if ((inicioISO && data < inicioISO) || (fimISO && data > fimISO)) continue
    mapa.set(data, (mapa.get(data) ?? 0) + (Number(f.minutos_falta) || 0))
  }
  return mapa
}

// ---------------------------------------------------------------------------
// Desconto do fixo semanal por feriado (regra 04/09/2026)
// ---------------------------------------------------------------------------
// O fixo semanal cobre os 6 DIAS ÚTEIS da semana (seg–sáb). Quando a semana
// fecha com um feriado que cai num dia útil, o trabalhador não trabalha esse
// dia (não há jornada a cumprir ali) → desconta 1/6 do fixo POR feriado de
// segunda a sábado. Feriado em DOMINGO não desconta: o domingo já é folga
// padrão, está FORA da base dos 6 dias — só conta como diária dom/fer paga.
// Vários feriados na mesma semana (seg–sáb) somam o desconto. A base é sempre
// config.fixoSemana vinda de ponto_config (VALOR_FIXO_SEMANA) — nunca número
// fixo no código, para o desconto acompanhar reajuste futuro.
// feriados aceita { data: 'YYYY-MM-DD' } ou 'YYYY-MM-DD' (mesma convenção de
// ehFeriado). Se não houver janela, considera TODOS os feriados recebidos.
// Feriado dentro de FÉRIAS não desconta: o dia já está resolvido pelas férias
// (carga cumprida, sem desconto) — descontar seria punir duas vezes o mesmo dia.
export function descontoFeriadosDoFixo(fixoSemana, feriados = [], inicioISO, fimISO, ferias = []) {
  const fixo = Number(fixoSemana) || 0
  const dentro = (data) => !inicioISO || !fimISO || (data >= inicioISO && data <= fimISO)
  const emFerias = (data) =>
    (ferias ?? []).some((f) => f && f.data_inicio <= data && data <= f.data_fim)
  const total = feriados.reduce((acc, f) => {
    const data = typeof f === 'string' ? f : f.data
    if (dentro(data) && diaSemanaIso(data) !== 6 && !emFerias(data)) return acc + fixo / 6
    return acc
  }, 0)
  return Math.round(total * 100) / 100
}

// "Previsto a receber" da semana (MESMO cálculo do card do Ponto e do valor
// reconciliado no Planejamento): fixo já com o desconto de feriados E de
// faltas (pagamento) + HE + diárias dom/fer. Piso zero no fixo (feriado +
// falta nunca deixam negativo). Consumida por Ponto.jsx e reconciliação
// (via valorFechadoDaSemana, que repassa as exceções) para nunca divergir.
export function previstoAReceberDaSemana({ fixoSemana = 0, resumo = {}, feriados = [], inicioISO, fimISO, faltas = [], ferias = [] } = {}) {
  const fixo = Number(fixoSemana) || 0
  const desconto = descontoFeriadosDoFixo(fixo, feriados, inicioISO, fimISO, ferias)
  const descontoFaltas = descontoFaltasDoFixo(faltas, inicioISO, fimISO)
  const valor = Math.max(0, fixo - desconto - descontoFaltas) + Number(resumo.valorHe || 0) + Number(resumo.valorDomfer || 0)
  return {
    valor: Math.round(valor * 100) / 100,
    desconto,
    descontoFaltas,
  }
}

// ---------------------------------------------------------------------------
// Home — três visões do card Ponto (reaproveita fechamento e resumo semanal)
// ---------------------------------------------------------------------------
// Semana fechada quando já passou do domingo (fim < hoje) — mesmo conceito
// usado em reconciliação (valor real já pode substituir o previsto).
export function semanaFechadaParaHome(fimISO, hojeISO) {
  return String(fimISO) < String(hojeISO)
}

// Se o dia de hoje já cumpriu o horário padrão, conta como carga cumprida.
// Dia sem carga (domingo, feriado, férias) é sempre "cumprido" (nada a fazer).
// Dia útil com carga só conta quando o turno já encerrou (saída do dia, no
// dia seguinte quando cruza a meia-noite).
function diaJaCumprido(dataISO, agora, feriados = [], ferias = []) {
  // Feriado, férias ou domingo → base 0, já considerado cumprido
  if (classificarDia(dataISO, feriados) !== 'he') return true
  if (ferias.some((f) => f.data_inicio <= dataISO && dataISO <= f.data_fim)) return true
  const turno = turnoPadrao(dataISO)
  if (!turno) return true
  // Saída pode ser no dia seguinte quando cruza a meia-noite
  const [ano, mes, dia] = dataISO.split('-').map(Number)
  const eMin = horaEmMinutos(turno.entrada)
  const sMin = horaEmMinutos(turno.saida)
  const cruza = sMin <= eMin
  // Data do fim do turno
  let fimTs = Date.UTC(ano, mes - 1, dia)
  if (cruza) fimTs += MS_DIA
  fimTs += sMin * 60 * 1000
  return agora.getTime() >= fimTs
}

// Carga cumprida parcial até hoje (inclusive hoje só se já cumpriu).
// Reaproveita diasDoPeriodo, baseDoDia, classificarDia sem duplicar regra.
// Falta abate a base como na esperada (dia inteiro zera, parcial reduz) —
// dia com falta não vira restante (não é pendência, já foi resolvido).
export function cargaCumpridaParcial({ inicioISO, hojeISO, feriados = [], ferias = [], faltas = [], agora = new Date() } = {}) {
  if (String(hojeISO) < String(inicioISO)) return 0
  let dias
  try {
    dias = diasDoPeriodo(inicioISO, hojeISO)
  } catch {
    return 0
  }
  const minFalta = mapaMinutosFalta(faltas, inicioISO, hojeISO)
  const baseDoDiaComFalta = (d) => Math.max(0, baseDoDia(d) - (minFalta.get(d) ?? 0) / 60)
  let cumpridaBase = 0
  for (const d of dias) {
    // Dias antes de hoje sempre contam (se tiverem carga)
    if (d < hojeISO) {
      if (classificarDia(d, feriados) === 'he' && !ferias.some((f) => f.data_inicio <= d && d <= f.data_fim)) {
        cumpridaBase += baseDoDiaComFalta(d)
      }
      continue
    }
    // d === hojeISO — só conta se já cumpriu
    if (d === hojeISO && diaJaCumprido(d, agora, feriados, ferias)) {
      if (classificarDia(d, feriados) === 'he' && !ferias.some((f) => f.data_inicio <= d && d <= f.data_fim)) {
        cumpridaBase += baseDoDiaComFalta(d)
      }
    }
  }
  return Math.round(cumpridaBase * 100) / 100
}

// Para uso na Home: devolve as três visões já com regra de feriado/férias
// e sem duplicar lógica de he/domfer (usa fecharPeriodo).
export function visoesPontoHome({ excecoes = [], inicioISO, fimISO, hojeISO, feriados = [], ferias = [], faltas = [], agora = new Date() } = {}) {
  const totalEsperada = cargaEsperadaHoras(inicioISO, fimISO, feriados, ferias, faltas)
  const resumoTotal = fecharPeriodo(excecoes, { inicioISO, fimISO }, ferias)
  const fechada = semanaFechadaParaHome(fimISO, hojeISO)
  // Para semana fechada, tudo já era para ter sido cumprido
  const limiteAteHoje = fechada ? fimISO : hojeISO
  // Se a semana ainda não começou, nada cumprido
  const baseCumprida = String(hojeISO) < String(inicioISO)
    ? 0
    : fechada
      ? totalEsperada
      : cargaCumpridaParcial({ inicioISO, hojeISO: limiteAteHoje, feriados, ferias, faltas, agora })
  const resumoAteHoje = fecharPeriodo(
    excecoes.filter((e) => String(e.data) <= String(limiteAteHoje)),
    { inicioISO, fimISO: limiteAteHoje },
    ferias,
  )
  const heAteHoje = resumoAteHoje.he
  const domferAteHoje = resumoAteHoje.horasDomfer
  const cumprida = Math.round((baseCumprida + heAteHoje + domferAteHoje) * 100) / 100
  const restante = Math.round((totalEsperada - baseCumprida) * 100) / 100
  const extras = resumoTotal.he
  return { cargaTotal: totalEsperada, cumprida, restante: Math.max(0, restante), extras, semanaFechada: fechada, resumoTotal, resumoAteHoje }
}

// ---------------------------------------------------------------------------
// FALTAS + BANCO DE HORAS (FASE 2 — 23/09/2026)
// ---------------------------------------------------------------------------
// Todo desvio da carga padrão tem DESTINO (coluna `destino`):
//   HE: 'pagamento' (vira dinheiro, comportamento de sempre) | 'banco'
//       (vira crédito em minutos, sem virar dinheiro);
//   falta: 'pagamento' (desconta do fixo) | 'banco' (debita minutos) |
//       'abonada' (só registra, sem efeito financeiro nem no banco).
// Dom/fer trabalhado fica sempre pagamento (sem destino banco).
//
// Tempos da carga em MINUTOS desde 00:00 (chaves CARGA_* da ponto_config,
// migration 41). O fallback espelha os seeds (derivado da constante
// CARGA_PADRAO — nenhum literal novo de horário aqui).
// ---------------------------------------------------------------------------
export const TEMPOS_CARGA_PADRAO = {
  utilEntrada: 20 * 60 + 30,
  utilSaida: 3 * 60,
  sabadoEntrada: 20 * 60 + 30,
  sabadoSaida: 2 * 60,
}

export const DESTINOS_VALIDOS = ['pagamento', 'banco', 'abonada']

// Minutos da carga de um dia (dia útil / sábado pela config; domingo = 0).
// Mesma regra de cruzar a meia-noite de duracaoTurno (saida <= entrada → +1 dia).
export function minutosCargaDia(dataISO, tempos = TEMPOS_CARGA_PADRAO) {
  const d = diaSemanaIso(dataISO)
  if (d === 6) return 0
  const sab = d === 5
  const e = Number(sab ? tempos.sabadoEntrada : tempos.utilEntrada)
  const s = Number(sab ? tempos.sabadoSaida : tempos.utilSaida)
  if (!Number.isFinite(e) || !Number.isFinite(s)) {
    throw new Error('Tempos de carga inválidos na config (esperados minutos desde 00:00).')
  }
  return s <= e ? s + 1440 - e : s - e
}

// Minutos da carga de UM DIA ÚTIL (seg–sex) — base do "direito a folga".
export function minutosCargaDiaUtil(tempos = TEMPOS_CARGA_PADRAO) {
  const e = Number(tempos.utilEntrada)
  const s = Number(tempos.utilSaida)
  return s <= e ? s + 1440 - e : s - e
}

// "2h05" (saldo do banco é em minutos — decimal arredondaria). Negativo com
// sinal na frente ("-1h30"); minutos sempre com 2 dígitos.
export function formatarDuracaoHMin(minutos) {
  const m = Math.round(Number(minutos))
  if (!Number.isFinite(m)) return '—'
  const sinal = m < 0 ? '-' : ''
  const abs = Math.abs(m)
  return `${sinal}${Math.floor(abs / 60)}h${String(abs % 60).padStart(2, '0')}`
}

// Minutos FALTANTES de um turno em dia útil (saída antecipada / entrada
// tardia sem compensar na saída): base − trabalhados, quando 0 <
// trabalhados < base. Null quando não há sobra (padrão, compensação, HE a
// mais) ou fora de dia útil com carga (dom/fer). Puro; o modal oferece
// lançar como falta parcial (opção A — uma linha de falta, sem he).
export function faltanteDoTurno(dataISO, { entrada, saida }, { feriados = [] } = {}) {
  validarDataISO(dataISO)
  if (classificarDia(dataISO, feriados) !== 'he') return null
  const base = baseDoDia(dataISO)
  const trabalhados = duracaoTurno(entrada, saida)
  const faltaHoras = Math.round((base - trabalhados) * 100) / 100
  if (!(faltaHoras > 0) || !(trabalhados > 0)) return null
  return { minutos: Math.round(faltaHoras * 60) }
}

// Gera as DATAS de um período de falta (dia a dia, inclusive): pula domingo
// e feriado em silêncio (não são dias de trabalho); dia em férias entra em
// `emFerias` (o chamador aborta — conflito). Não toca no banco.
export function datasFaltaPeriodo(inicioISO, fimISO, { feriados = [], ferias = [] } = {}) {
  const fim = fimISO ?? inicioISO
  const datas = []
  const ignoradosDomFer = []
  const emFerias = []
  for (const data of diasDoPeriodo(inicioISO, fim)) {
    if (ehDomingo(data) || ehFeriado(data, feriados)) {
      ignoradosDomFer.push(data)
      continue
    }
    if (ferias.some((f) => f.data_inicio <= data && data <= f.data_fim)) {
      emFerias.push(data)
      continue
    }
    datas.push(data)
  }
  return { datas, ignoradosDomFer, emFerias }
}

// Calcula UMA falta (pura; o hook grava uma linha por data e congela).
// integral=true → minutos da carga do dia (lida da config); false → minutos
// digitados (> 0). Destino válido: pagamento|banco|abonada. Desconto só com
// destino pagamento (dia inteiro = fixo/6; parcial proporcional); piso zero
// é aplicado no Previsto (soma da semana), não aqui por linha.
// Só dia útil com carga (erro em domingo/feriado/férias/dia sem carga).
export function calcularFalta(
  dataISO,
  { integral = true, minutos = null, destino = 'pagamento', fixoSemana = 0, tempos = TEMPOS_CARGA_PADRAO, feriados = [], ferias = [] } = {},
) {
  validarDataISO(dataISO)
  if (!DESTINOS_VALIDOS.includes(destino)) {
    throw new Error(`Destino inválido ("${destino}"): use pagamento, banco ou abonada.`)
  }
  if (classificarDia(dataISO, feriados) !== 'he') {
    throw new Error('Falta só em dia útil com carga (domingo e feriado não são dias de trabalho).')
  }
  if (ferias.some((f) => f.data_inicio <= dataISO && dataISO <= f.data_fim)) {
    throw new Error('Dia em férias não recebe falta (já está resolvido pelas férias).')
  }
  const carga = minutosCargaDia(dataISO, tempos)
  if (!(carga > 0)) throw new Error('Dia sem carga não recebe falta.')
  const min = integral ? carga : Math.round(Number(minutos))
  if (!Number.isFinite(min) || !(min > 0)) {
    throw new Error('Informe os minutos faltados (maior que zero).')
  }
  const fixo = Number(fixoSemana) || 0
  const desconto = destino === 'pagamento'
    ? Math.round(((integral ? fixo / 6 : (min / carga) * (fixo / 6))) * 100) / 100
    : 0
  return { tipo: 'falta', minutos: min, valor_desconto: desconto, destino }
}

// Desconto das faltas com destino pagamento numa janela (SOMA dos valores
// congelados — reajuste da config não reescreve o passado). Molde de
// descontoFeriadosDoFixo; soma com o desconto de feriado no Previsto.
export function descontoFaltasDoFixo(faltas = [], inicioISO, fimISO) {
  const dentro = (data) => !inicioISO || !fimISO || (data >= inicioISO && data <= fimISO)
  const total = (faltas ?? []).reduce((acc, f) => {
    if (!f || f.tipo !== 'falta' || f.destino !== 'pagamento') return acc
    if (!dentro(String(f.data))) return acc
    return acc + (Number(f.valor_desconto) || 0)
  }, 0)
  return Math.round(total * 100) / 100
}

// ---------------------------------------------------------------------------
// Banco de horas EM MINUTOS (all-time por usuário — sem janela)
// ---------------------------------------------------------------------------
// Crédito: HE com destino banco (horas congeladas → minutos). Débito: faltas
// com destino banco (minutos congelados). Abonada nunca entra; domfer nunca
// tem destino banco (barrado na gravação).
export function creditosBancoMinutos(excecoes = []) {
  // HE no banco (horas extras) + dom/fer no banco (horas trabalhadas, pelo
  // relógio). Abatem saldo negativo pelo FIFO (statusFaltasFIFO).
  return (excecoes ?? []).reduce((acc, ex) => {
    if (!ex || ex.destino !== 'banco') return acc
    if (ex.tipo === 'he') return acc + Math.round(Number(ex.he || 0) * 60)
    if (ex.tipo === 'domfer') return acc + Math.round(Number(ex.horas || 0) * 60)
    return acc
  }, 0)
}

export function debitosBancoMinutos(excecoes = []) {
  return (excecoes ?? []).reduce((acc, ex) => {
    if (!ex || ex.tipo !== 'falta' || ex.destino !== 'banco') return acc
    return acc + (Number(ex.minutos_falta) || 0)
  }, 0)
}

export function saldoBancoMinutos(excecoes = []) {
  return creditosBancoMinutos(excecoes) - debitosBancoMinutos(excecoes)
}

// Direito a folga EM DIAS (só quando saldo > 0): saldo / carga de um dia útil.
export function direitoFolgaDias(saldoMinutos, cargaDiaUtilMin) {
  const s = Number(saldoMinutos)
  const c = Number(cargaDiaUtilMin)
  if (!(s > 0) || !(c > 0)) return 0
  return Math.round((s / c) * 100) / 100
}

// Status FIFO das faltas com destino banco (ordenadas por data): uma falta é
// "compensada" se o total de créditos cobre o acumulado até ela (inclusive),
// senão "pendente". Devolve [{ data, minutos, acumulado, status }] na ordem.
export function statusFaltasFIFO(faltasBanco = [], creditosMinutos = 0) {
  const cred = Number(creditosMinutos) || 0
  const ordenadas = [...(faltasBanco ?? [])].sort((a, b) =>
    String(a.data) < String(b.data) ? -1 : String(a.data) > String(b.data) ? 1 : 0,
  )
  let acumulado = 0
  return ordenadas.map((f) => {
    acumulado += Number(f.minutos_falta) || 0
    return {
      data: f.data,
      minutos: Number(f.minutos_falta) || 0,
      acumulado,
      status: cred >= acumulado ? 'compensada' : 'pendente',
    }
  })
}

// ---------------------------------------------------------------------------
// Fechamento (resumo) de um período — espelha o relatório do app antigo,
// que SUMÁRIAVA as linhas da tabela registros. Aqui a matéria-prima são as
// exceções da tabela ponto_excecoes (o resto do período é carga cumprida) e
// os INTERVALOS de férias da tabela ponto_ferias (contam diasFerias na janela).
// Ainda aceita exceções legadas com tipo 'ferias' para não quebrar relatórios
// antigos, mas o app novo só grava férias em ponto_ferias.
// Linhas tipo 'falta' NÃO somam aqui (ausência não é hora trabalhada) —
// desconto e banco têm funções próprias acima.
// ---------------------------------------------------------------------------
export function fecharPeriodo(excecoes, { inicioISO, fimISO } = {}, ferias = []) {
  const dentro = (ex) =>
    !inicioISO || !fimISO || (ex.data >= inicioISO && ex.data <= fimISO)

  let horas = 0
  let he = 0
  let horasDomfer = 0
  let domferQtdTotal = 0
  let diasTrabalho = 0
  let diasFerias = ferias.reduce(
    (acc, f) => acc + diasIntervaloNaJanela(f, inicioISO, fimISO),
    0,
  )
  let valorHeTotal = 0
  let valorDomferTotal = 0

  for (const ex of excecoes) {
    if (!dentro(ex)) continue
    if (ex.tipo === 'ferias') {
      diasFerias += 1
      continue
    }
    // Falta é ausência (não hora trabalhada): nunca soma horas/HE/valores
    // aqui — desconto vai por descontoFaltasDoFixo e banco por funções próprias.
    if (ex.tipo === 'falta') continue
    // O banco devolve as colunas em snake_case (domfer_qtd, valor_he,
    // valor_domfer); a lib também aceita camelCase (testes/legado) para nunca
    // zerar o card Domingos/feriados por mismatch de nome.
    const domferQtd = Number(ex.domfer_qtd ?? ex.domferQtd ?? 0)
    const valorHe = Number(ex.valor_he ?? ex.valorHe ?? 0)
    const valorDomfer = Number(ex.valor_domfer ?? ex.valorDomfer ?? 0)
    horas += Number(ex.horas || 0)
    he += Number(ex.he || 0)
    // Horas trabalhadas em domingo/feriado, separadas para o card de carga
    // total: entram na carga cumprida da semana, mas NÃO na HE (têm diária).
    if (ex.tipo === 'domfer') horasDomfer += Number(ex.horas || 0)
    domferQtdTotal += domferQtd
    valorHeTotal += valorHe
    valorDomferTotal += valorDomfer
    diasTrabalho += 1
  }

  return {
    diasTrabalho,
    diasFerias,
    horas: Math.round(horas * 100) / 100,
    he: Math.round(he * 100) / 100,
    horasDomfer: Math.round(horasDomfer * 100) / 100,
    domferQtd: domferQtdTotal,
    valorHe: Math.round(valorHeTotal * 100) / 100,
    valorDomfer: Math.round(valorDomferTotal * 100) / 100,
  }
}