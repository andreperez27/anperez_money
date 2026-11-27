// ============================================================================
// Testes do relatório "Recebido & horas" (src/lib/relatorioRecebidoHoras.js)
// ============================================================================
// Execução (mesma convenção dos demais scripts do projeto):
//   node scripts/teste_relatorioRecebidoHoras.mjs
//
// Cobertura exigida:
//   • período com só histórico (entradas realizadas, SEM horas do Ponto);
//   • extras = SEMANA DE TRABALHO RECEBIDA ACIMA DO FIXO PADRÃO (regra ajustada
//     em 06/09/2026): extra da semana de trabalho W = max(0, Σ(valores dos
//     pagamentos que cobrem W) − fixoSemana). Semana paga exatamente o fixo →
//     0; semana paga acima → o excedente vira o extra da linha;
//   • semana com FERIADO: recebido 1.800 com fixo 1.650 → extra 150 (e NÃO os
//     400 brutos valorHe+valorDomfer do fechamento do Ponto — caso 06/05/2026);
//   • pagamento SEM semana de trabalho gravada (planilha, seguro, netflix...)
//     jamais ganha extra (não casa com semana);
//   • FIXO HISTÓRICO DA PLANILHA (migration 30, decisão 06/09/2026): o item
//     pode carregar `valor_semanal` (coluna B — o fixo da época). Quando TODAS
//     as parcelas da mesma semana têm, a base é a SOMA delas (junho parcelado:
//     825+825=1650) e prevalece sobre o fixoSemana da config; caso contrário
//     vale o fixoSemana (a config atual do Ponto);
//   • UMA LINHA POR PAGAMENTO REALIZADO: dois ou mais pagamentos que cobrem a
//     MESMA semana de trabalho NÃO são fundidos — cada um vira um recebimento
//     com a própria data e o próprio valor;
//   • rateio PROPORCIONAL dos extras quando vários pagamentos parcelam a mesma
//     semana: fatias na proporção do valor de cada parcela, soma EXATA em
//     centavos, e a semana conta UMA única vez nos totais;
//   • período MISTO (entradas + valor de horas no mesmo mês);
//   • período sem nenhum dado (estado vazio do template continua aparecendo);
//   • filtro defensivo: previsto/cancelado/saída/valor<=0 fora da conta;
//   • referente da linha vem das COLUNAS GRAVADAS ano_semana_trabalho/
//     semana_trabalho (migration 28) — NUNCA um cálculo de datas; semana de
//     trabalho inválida não derruba (referente vira null);
//   • período personalizado com faixa não alinhada a mês completo;
//   • regra 05/09/2026: planilha completa lacunas até a semana 34 (24/08/2026);
//     de lá em diante vale o que estiver no app (não duplica);
//   • porSemana: mês com 4 semanas completas; semana cortada (vira o mês
//     anterior/seguinte) na primeira/e última borda;
//   • porSemana SEMPRE na semana CIVIL do RECEBIMENTO (data_prevista — o dia
//     em que o dinheiro entrou), como no dashboard do app antigo e na
//     planilha; as colunas de semana TRABALHADA não mudam a barra — só o
//     referente informativo da linha (que agora vive em `recebimentos`);
//   • porData: UMA BARRA POR DATA DE RECEBIMENTO na visão Mês (bug 2 de
//     06/09/2026) — pagamentos da MESMA data somam numa barra só; a barra de
//     um dia no começo do mês NÃO some do gráfico (na grade de semana civil a
//     primeira semana cortada ficava de fora e sumia com o pagamento de 03/07);
//   • escolha porData (Mês) x porMes (Trimestre/Semestre/Ano/Personalizado).
//
// Contrato atual (lib reescrita em 06/09/2026):
//   calcularRecebidoHoras({ planejamentosRealizados, fixoSemana, periodo })
//     → { totalRecebido, totalValorHorasExtras,
//     porMes: [{ mes, recebido, valorHorasExtras }],
//     porData: [{ data, recebido, valorHorasExtras }],
//     porSemana: [{ semana, recebido, valorHorasExtras }],
//     recebimentos: [{ data, semana, valor, valorHorasExtras, referente, descricao }] }
//   • cada item de planejamentosRealizados também PODE trazer `valor_semanal`
//     (o VALOR SEMANAL da planilha — a base histórica da semana);
//   • porMes/porData = séries AGREGADAS do gráfico (porData alimenta a visão
//     Mês: uma barra por dia); porSemana é a série agregada por semana civil,
//     mantida para compatibilidade/inspeção;
//   • recebimentos = lista detalhada, UMA linha por pagamento realizado.
// Sem dependências externas — apenas node:assert.
import assert from 'node:assert/strict'
import { definirPeriodo, definirPeriodoPersonalizado } from '../src/lib/periodos.js'
import {
  agrupamentoPorTipoDePeriodo,
  calcularRecebidoHoras,
  selecionarSerieDoRelatorio,
} from '../src/lib/relatorioRecebidoHoras.js'

const FIXO = 1650 // VALORES_PADRAO_PONTO.fixoSemana / ponto_config.VALOR_FIXO_SEMANA

let passou = 0
let falhou = 0

function caso(nome, funcao) {
  try {
    funcao()
    console.log(`ok      — ${nome}`)
    passou++
  } catch (e) {
    console.error(`FALHOU  — ${nome}: ${e.message}`)
    falhou++
  }
}

function entrada(dataISO, valor, extras = {}) {
  return {
    tipo_op: 'Entrada',
    estado: 'realizado',
    data_prevista: dataISO,
    valor,
    descricao: `entrada ${dataISO}`,
    ...extras,
  }
}

// ============================================================================
// 1) Só histórico — período sem nenhum excedente acima do fixo
// ============================================================================
caso('só histórico: trimestre com entradas e zero valor de extras', () => {
  const periodo = definirPeriodo('trimestre', '2026-04-15')
  // Cada pagamento entra na semana CIVIL em que foi recebido (data_prevista).
  // Nenhum valor passa do fixo semanal → não há excedente → extras 0.
  const plan = [
    entrada('2026-04-10', 1000),
    entrada('2026-05-20', 1650),
    entrada('2026-06-30', 500),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 3150)
  assert.equal(r.totalValorHorasExtras, 0)
  assert.deepEqual(
    r.porMes.map((m) => m.mes),
    ['2026-04', '2026-05', '2026-06'],
  )
  assert.deepEqual(
    r.porMes.map((m) => m.recebido),
    [1000, 1650, 500],
  )
  assert.deepEqual(
    r.porMes.map((m) => m.valorHorasExtras),
    [0, 0, 0],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-04-06', '2026-05-18', '2026-06-29'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.recebido),
    [1000, 1650, 500],
  )
  // recebimentos: UMA linha por pagamento; sem colunas de trabalho gravadas →
  // referente fica null (nada de "menos 7 dias" a partir da data).
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valor, i.referente]),
    [
      ['2026-04-10', 1000, null],
      ['2026-05-20', 1650, null],
      ['2026-06-30', 500, null],
    ],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => i.descricao),
    ['entrada 2026-04-10', 'entrada 2026-05-20', 'entrada 2026-06-30'],
  )
})

// ============================================================================
// 2) Sem recebimento cobrindo semana → nada de extras
// ============================================================================
caso('sem recebimento cobrindo: extras não geram linha (são parte do recebido)', () => {
  const periodo = definirPeriodo('mes', '2026-08-15')
  const r = calcularRecebidoHoras({ planejamentosRealizados: [], fixoSemana: FIXO, periodo })

  // Nenhum recebimento no período → nada entra.
  assert.equal(r.totalRecebido, 0)
  assert.equal(r.totalValorHorasExtras, 0)
  assert.deepEqual(r.porMes, [])
  assert.deepEqual(r.porSemana, [])
  assert.deepEqual(r.recebimentos, [])
})

// ============================================================================
// 2b) Semana paga ACIMA do fixo → o excedente vira o extra da linha
// ============================================================================
caso('semana paga acima do fixo: o excedente (acima de 1.650) vira o extra', () => {
  const periodo = definirPeriodo('mes', '2026-05-10')
  // 05/11 paga 1.850 → extra 200; 05/18 paga 2.050 → extra 400; 05/25 paga
  // 2.130 → extra 480. Cada um na linha do próprio recebimento.
  const plan = [
    entrada('2026-05-11', 1850, { ano_semana_trabalho: 2026, semana_trabalho: 19 }),
    entrada('2026-05-18', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 20 }),
    entrada('2026-05-25', 2130, { ano_semana_trabalho: 2026, semana_trabalho: 21 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 6030)
  assert.equal(r.totalValorHorasExtras, 1080) // 200 + 400 + 480
  assert.deepEqual(r.porMes, [{ mes: '2026-05', recebido: 6030, valorHorasExtras: 1080 }])
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-05-11', '2026-05-18', '2026-05-25'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.valorHorasExtras),
    [200, 400, 480],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valorHorasExtras]),
    [
      ['2026-05-11', 200],
      ['2026-05-18', 400],
      ['2026-05-25', 480],
    ],
  )
})

// ============================================================================
// 3) Misto — entradas e horas (em valor) no mesmo período
// ============================================================================
caso('misto: entradas e valor de extras somam lado a lado', () => {
  const periodo = definirPeriodo('mes', '2026-07-10')
  const plan = [
    entrada('2026-07-07', 1790, { ano_semana_trabalho: 2026, semana_trabalho: 28 }), // extra 140
    entrada('2026-07-14', 1690, { ano_semana_trabalho: 2026, semana_trabalho: 29 }), // extra 40
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 3480)
  assert.equal(r.totalValorHorasExtras, 180)
  assert.deepEqual(r.porMes, [{ mes: '2026-07', recebido: 3480, valorHorasExtras: 180 }])
  assert.deepEqual(r.porSemana, [
    { semana: '2026-07-06', recebido: 1790, valorHorasExtras: 140 },
    { semana: '2026-07-13', recebido: 1690, valorHorasExtras: 40 },
  ])
  assert.deepEqual(r.recebimentos, [
    {
      data: '2026-07-07',
      semana: '2026-07-06',
      valor: 1790,
      valorPrevisto: 1790,
      valorHorasExtras: 140,
      referente: '2026-07-06',
      descricao: 'entrada 2026-07-07',
      fracao: 1,
    },
    {
      data: '2026-07-14',
      semana: '2026-07-13',
      valor: 1690,
      valorPrevisto: 1690,
      valorHorasExtras: 40,
      referente: '2026-07-13',
      descricao: 'entrada 2026-07-14',
      fracao: 1,
    },
  ])
})

// ============================================================================
// 4) Vazio — nada no período → porMes/porSemana vazios ("Em construção")
// ============================================================================
caso('vazio: nenhum dado devolve zeros e séries vazias', () => {
  const periodo = definirPeriodo('mes', '2026-02-15')
  const r = calcularRecebidoHoras({
    planejamentosRealizados: [],
    fixoSemana: FIXO,
    periodo,
  })

  assert.equal(r.totalRecebido, 0)
  assert.equal(r.totalValorHorasExtras, 0)
  assert.deepEqual(r.porMes, [])
  assert.deepEqual(r.porSemana, [])
  assert.deepEqual(r.recebimentos, [])
})

// ============================================================================
// 5) Filtro defensivo da lib
// ============================================================================
caso('filtra previsto/cancelado/saída/valor<=0', () => {
  const periodo = definirPeriodo('mes', '2026-05-10')
  const plan = [
    entrada('2026-05-05', 1000),
    { ...entrada('2026-05-06', 2000), estado: 'previsto' },
    { ...entrada('2026-05-07', 1000), estado: 'cancelado' },
    { ...entrada('2026-05-08', 999), tipo_op: 'Saida' },
    { ...entrada('2026-05-09', 0) },
    entrada('2026-06-01', 5000), // fora do período
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 1000)
  assert.deepEqual(r.porMes, [{ mes: '2026-05', recebido: 1000, valorHorasExtras: 0 }])
  assert.deepEqual(
    r.recebimentos.map((i) => i.data),
    ['2026-05-05'],
  )
})

// ============================================================================
// 6) Extras seguem o mês/semana do RECEBIMENTO do pagamento que os cobre
// ============================================================================
caso('semana 27/07 (julho) entra na linha do pagamento 10/08 (agosto)', () => {
  const periodo = definirPeriodo('mes', '2026-08-10')
  // Pagamentos que cobrem semanas de trabalho COMECADAS em julho, recebidos
  // em agosto (coluna = trabalho). O excedente acima do fixo vira o extra.
  const plan = [
    entrada('2026-08-10', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 31 }), // extra 400
    entrada('2026-08-17', 1730, { ano_semana_trabalho: 2026, semana_trabalho: 32 }), // extra 80
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  // O mês do relatório é o do RECEBIMENTO: o extra da semana 27/07 (que começa
  // em julho, 2.050 − 1.650 = 400) entra em agosto junto com o pagamento.
  assert.equal(r.totalValorHorasExtras, 480)
  assert.deepEqual(r.porMes, [{ mes: '2026-08', recebido: 3780, valorHorasExtras: 480 }])
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-08-10', '2026-08-17'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.recebido),
    [2050, 1730],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.valorHorasExtras),
    [400, 80],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valorHorasExtras]),
    [
      ['2026-08-10', 400],
      ['2026-08-17', 80],
    ],
  )
})

// ============================================================================
// 7) Período personalizado (faixa livre)
// ============================================================================
caso('personalizado: soma apenas o que cai na faixa, por mês', () => {
  const periodo = definirPeriodoPersonalizado('2026-03-20', '2026-04-10')
  const plan = [
    entrada('2026-03-19', 100), // antes da faixa — fora
    entrada('2026-03-25', 300), // dentro, março
    entrada('2026-04-05', 400), // dentro, abril
    entrada('2026-04-15', 900), // depois da faixa — fora
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 700)
  assert.deepEqual(
    r.porMes.map((m) => m.mes),
    ['2026-03', '2026-04'],
  )
  assert.deepEqual(
    r.porMes.map((m) => m.recebido),
    [300, 400],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => i.data),
    ['2026-03-25', '2026-04-05'],
  )
})

// ============================================================================
// 8) Validações
// ============================================================================
caso('sem periodo lança erro claro', () => {
  assert.throws(() => calcularRecebidoHoras({}), /periodo/)
})

caso('faixa invertida lança erro claro', () => {
  assert.throws(
    () =>
      calcularRecebidoHoras({
        planejamentosRealizados: [],
        fixoSemana: FIXO,
        periodo: { tipo: 'personalizado', inicio: '2026-06-30', fim: '2026-06-01' },
      }),
    /depois do fim/,
  )
})

// ============================================================================
// 9) Regra 05/09/2026: a planilha completa as lacunas até a semana 34 (24/08);
//    de lá em diante vale o que estiver no app
// ============================================================================
caso('planilha conta até 23/08/2026; de 24/08 vale o app (sem duplicar)', () => {
  const periodo = definirPeriodo('mes', '2026-08-10')
  const plan = [
    // Planilha preenchendo lacunas: semanas ANTES de 24/08 entram.
    { ...entrada('2026-08-06', 2050), origem: 'historico_planilha' },
    { ...entrada('2026-08-14', 1650), origem: 'historico_planilha' },
    { ...entrada('2026-08-20', 2050), origem: 'historico_planilha' },
    // A da PLANILHA com data 26/08 (≥ corte) NÃO conta; a MANUAL do app conta.
    { ...entrada('2026-08-26', 2050), origem: 'historico_planilha' },
    entrada('2026-08-26', 2050), // app manual — recebido na semana 24/08
    // Antes do corte a planilha é a fonte (lacuna): conta (2025).
    { ...entrada('2025-08-26', 1800), origem: 'historico_planilha' },
  ]
  // Registros da planilha não têm colunas de trabalho → nada casa com semana →
  // nenhum deles ganha extra (mesmo os que passam do fixo na planilha).
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  // Em 2026-08: planilha 06+14+20 (5750) + manual 26/08 (2050) = 7800.
  assert.equal(r.totalRecebido, 7800)
  assert.equal(r.totalValorHorasExtras, 0)
  assert.deepEqual(r.porMes, [{ mes: '2026-08', recebido: 7800, valorHorasExtras: 0 }])
  // porSemana guarda cada pagamento na semana CIVIL em que entrou:
  // 06/08→03/08, 14/08→10/08, 20/08→17/08, manual 26/08→24/08.
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.recebido),
    [2050, 1650, 2050, 2050],
  )
  // Recebimentos: UMA linha por pagamento (inclui a planilha de 26/08 não? não —
  // ela é filtrada pelo corte, então ficam só as 4 que contam). Registros da
  // planilha sem colunas de trabalho: referente null; descricao carrega o texto.
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valor, i.referente]),
    [
      ['2026-08-06', 2050, null],
      ['2026-08-14', 1650, null],
      ['2026-08-20', 2050, null],
      ['2026-08-26', 2050, null],
    ],
  )
})

// ============================================================================
// 10) porSemana — mês com quatro semanas completas (fevereiro/2026)
// ============================================================================
caso('porSemana: mês com 4 semanas completas quebra semana a semana', () => {
  const periodo = definirPeriodo('mes', '2026-02-15')
  // Pagamentos recebidos de 02 a 23/02; cada um guarda a semana de trabalho
  // que cobre (a anterior). Só o de 23/02 passa do fixo → extra 400.
  const plan = [
    entrada('2026-02-02', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 5 }), // ref. 26/01 → 0
    entrada('2026-02-09', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 6 }), // ref. 02/02 → 0
    entrada('2026-02-16', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 7 }), // ref. 09/02 → 0
    entrada('2026-02-23', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 8 }), // ref. 16/02 → 400
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 7000)
  assert.equal(r.totalValorHorasExtras, 400)
  assert.deepEqual(r.porMes, [{ mes: '2026-02', recebido: 7000, valorHorasExtras: 400 }])
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-02-02', '2026-02-09', '2026-02-16', '2026-02-23'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.recebido),
    [1650, 1650, 1650, 2050],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.valorHorasExtras),
    [0, 0, 0, 400],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valorHorasExtras]),
    [
      ['2026-02-02', 0],
      ['2026-02-09', 0],
      ['2026-02-16', 0],
      ['2026-02-23', 400],
    ],
  )
})

// ============================================================================
// 11) porSemana — semana cortada na borda (recebimento decide o mês)
// ============================================================================
caso('porSemana: primeira semana cortada fica no mês anterior (set/2026)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Trabalho da semana 31/08 começa em AGOSTO mas é pago/recebido em 08/09:
  // a linha é a da semana do RECEBIMENTO (07/09). A última semana de
  // setembro (28/09–04/10) fica inteira no mês (não é repartida). Só o
  // pagamento de 30/09 passa do fixo (2.050 → extra 400).
  const plan = [
    entrada('2026-09-08', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 36 }),
    entrada('2026-09-14', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 37 }),
    entrada('2026-09-30', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 40 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 5350)
  assert.equal(r.totalValorHorasExtras, 400)
  assert.deepEqual(r.porMes, [{ mes: '2026-09', recebido: 5350, valorHorasExtras: 400 }])
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-09-07', '2026-09-14', '2026-09-28'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.recebido),
    [1650, 1650, 2050],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.valorHorasExtras),
    [0, 0, 400],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valorHorasExtras]),
    [
      ['2026-09-08', 0],
      ['2026-09-14', 0],
      ['2026-09-30', 400],
    ],
  )
})

caso('outubro: extras da semana 28/09 entram na linha do pagamento 05/10', () => {
  const periodo = definirPeriodo('mes', '2026-10-15')
  const plan = [
    // 05/10 paga 1.750 (ref 40 → semana 28/09) → extra 100; 12/10 paga 1.700
    // (ref 41 → semana 05/10) → extra 50. A última de outubro atravessa
    // novembro: o pagamento chegaria em 02/11 — fica fora (extras seguem o
    // recebimento).
    entrada('2026-10-05', 1750, { ano_semana_trabalho: 2026, semana_trabalho: 40 }),
    entrada('2026-10-12', 1700, { ano_semana_trabalho: 2026, semana_trabalho: 41 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 3450)
  assert.equal(r.totalValorHorasExtras, 150) // 100 + 50
  assert.deepEqual(r.porMes, [{ mes: '2026-10', recebido: 3450, valorHorasExtras: 150 }])
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-10-05', '2026-10-12'],
  )
  assert.deepEqual(
    r.porSemana.map((s) => s.valorHorasExtras),
    [100, 50],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valorHorasExtras]),
    [
      ['2026-10-05', 100],
      ['2026-10-12', 50],
    ],
  )
})

// ============================================================================
// 12) SEMANA DO RECEBIMENTO + referente vindo das colunas gravadas
// ============================================================================
caso('porSemana usa a semana em que o dinheiro ENTROU; recebimentos separam linhas', () => {
  const periodo = definirPeriodo('mes', '2026-08-10')
  const plan = [
    // 26/08 (quarta: semana civil 24–30/08). A reconciliação registra a
    // semana TRABALHADA 34 (17–23/08), mas a barra é 24/08 (o recebimento) e o
    // referente da linha é a 17/08 (a coluna gravada, não "menos 7 dias").
    // 2.050 − 1.650 = 400 de extra na linha; o 1.650 do mesmo dia (sem
    // colunas) → 0 (não casa com semana).
    entrada('2026-08-26', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 34 }),
    entrada('2026-08-26', 1650), // mesmo dia, sem colunas → mesma barra
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  // Barra agregada soma os dois (mesma semana de recebimento)…
  assert.deepEqual(r.porSemana, [
    { semana: '2026-08-24', recebido: 3700, valorHorasExtras: 400 },
  ])
  assert.equal(r.totalRecebido, 3700)
  assert.deepEqual(r.porMes, [{ mes: '2026-08', recebido: 3700, valorHorasExtras: 400 }])
  // …mas recebimentos mantém UMA LINHA POR PAGAMENTO, cada uma com o seu
  // referente (não funde nem concatena datas).
  assert.deepEqual(r.recebimentos, [
    {
      data: '2026-08-26',
      semana: '2026-08-24',
      valor: 2050,
      valorPrevisto: 2050,
      valorHorasExtras: 400,
      referente: '2026-08-17',
      descricao: 'entrada 2026-08-26',
      fracao: 1,
    },
    {
      data: '2026-08-26',
      semana: '2026-08-24',
      valor: 1650,
      valorPrevisto: 1650,
      valorHorasExtras: 0,
      referente: null,
      descricao: 'entrada 2026-08-26',
      fracao: null,
    },
  ])
})

caso('referente do exemplo do André: 06/08 → ref 27/07 a 02/08 com extras 400', () => {
  const periodo = definirPeriodo('mes', '2026-08-10')
  const plan = [entrada('2026-08-06', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 31 })]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.deepEqual(r.porSemana, [
    { semana: '2026-08-03', recebido: 2050, valorHorasExtras: 400 },
  ])
  assert.deepEqual(r.recebimentos[0], {
    data: '2026-08-06',
    semana: '2026-08-03',
    valor: 2050,
    valorPrevisto: 2050,
    valorHorasExtras: 400,
    referente: '2026-07-27',
    descricao: 'entrada 2026-08-06',
    fracao: 1,
  })
})

caso('semana de trabalho inválida não derruba (referente null, bucket pelo recebimento)', () => {
  const periodo = definirPeriodo('mes', '2026-08-10')
  const plan = [
    // semana 55 não existe em ano ISO → não quebra: o bucket continua sendo a
    // semana civil do recebimento (24/08) e o referente fica null.
    entrada('2026-08-26', 1000, { ano_semana_trabalho: 2026, semana_trabalho: 55 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.deepEqual(r.porSemana, [
    { semana: '2026-08-24', recebido: 1000, valorHorasExtras: 0 },
  ])
  assert.deepEqual(r.recebimentos, [
    {
      data: '2026-08-26',
      semana: '2026-08-24',
      valor: 1000,
      valorPrevisto: 1000,
      valorHorasExtras: 0,
      referente: null,
      descricao: 'entrada 2026-08-26',
      fracao: null,
    },
  ])
})

caso('pagamento de 02/09 entra na semana 31/08 com extras 480; 26/08 fica na 24/08', () => {
  // Cenário real da divergência: o recebido da semana 24–30/08 é o 2.050 do
  // dia 26/08 (referente 17–23/08 → extra 400); o pagamento referente à
  // semana 24–30/08 (2.130, valor fixo 1.650 + extras 480) só entra no dia
  // 02/09 — semana 31/08, e é aquele que carrega os extras 480.
  const periodo = definirPeriodoPersonalizado('2026-08-17', '2026-09-06')
  const plan = [
    entrada('2026-08-26', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 34 }),
    entrada('2026-09-02', 2130, { ano_semana_trabalho: 2026, semana_trabalho: 35 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 4180)
  assert.equal(r.totalValorHorasExtras, 880) // 400 (26/08) + 480 (02/09)
  assert.deepEqual(r.porSemana, [
    { semana: '2026-08-24', recebido: 2050, valorHorasExtras: 400 },
    { semana: '2026-08-31', recebido: 2130, valorHorasExtras: 480 },
  ])
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.referente, i.valorHorasExtras]),
    [
      ['2026-08-26', '2026-08-17', 400],
      ['2026-09-02', '2026-08-24', 480],
    ],
  )
})

// ============================================================================
// 13) NÃO FUSÃO + RATEIO PROPORCIONAL (regra 06/09/2026 — caso real de junho)
// ============================================================================
caso('junho/2026: duas parcelas de 50% cobrindo a mesma semana viram linhas separadas', () => {
  // Cenário real (planilha corrigida): semana de trabalho 01/06 paga em DUAS
  // parcelas de 1.025 (12/06 e 25/06). Juntas cobrem a semana: soma 2.050 →
  // extra = 2050 − 1650 = 400 (Corpus Christi, 04/06). Cada parcela leva 200
  // (rateio 50/50). ANTIGAMENTE as linhas 25/06 e 26/06 se fundiam (mesma
  // semana civil de recebimento) — agora cada pagamento é sua linha.
  const periodo = definirPeriodo('mes', '2026-06-15')
  const plan = [
    entrada('2026-06-03', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 22 }), // ref 25/05 → 0
    entrada('2026-06-12', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23 }), // ref 01/06 (50%)
    entrada('2026-06-25', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23 }), // ref 01/06 (50%)
    entrada('2026-06-26', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 24 }), // ref 08/06 → 0
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 5350)
  // A semana 01/06 conta UMA única vez (400), nunca duplica.
  assert.equal(r.totalValorHorasExtras, 400)
  assert.deepEqual(r.porMes, [{ mes: '2026-06', recebido: 5350, valorHorasExtras: 400 }])

  // UMA LINHA POR PAGAMENTO — 4 linhas, datas distintas, sem concatenar.
  assert.equal(r.recebimentos.length, 4)
  assert.deepEqual(
    r.recebimentos.map((i) => terna(i)),
    [
      ['2026-06-03', 1650, 0],
      ['2026-06-12', 1025, 200], // 50% do excedente 400
      ['2026-06-25', 1025, 200], // 50% do excedente 400
      ['2026-06-26', 1650, 0],
    ],
  )
  // A barra por semana civil segue somando o que entrou em cada semana; as
  // fatias das linhas acompanham a semana de RECEBIMENTO de cada uma.
  assert.deepEqual(
    r.porSemana.map((s) => [s.semana, s.recebido, s.valorHorasExtras]),
    [
      ['2026-06-01', 1650, 0], //  03/06
      ['2026-06-08', 1025, 200], // 12/06
      ['2026-06-22', 2675, 200], // 25/06 + 26/06 (soma, sem fundir as linhas)
    ],
  )
})

function terna(item) {
  return [item.data, item.valor, item.valorHorasExtras]
}

caso('rateio proporcional 75/25: fatias 262,50/87,50 do excedente 350', () => {
  // Dois pagamentos pela mesma semana: 1.500 + 500 = 2.000 → excedente
  // 2000 − 1650 = 350. Fatias proporcionais: 350×1500/2000 = 262,50 e
  // 350×500/2000 = 87,50 (soma exata 350).
  const periodo = definirPeriodo('mes', '2026-06-15')
  const plan = [
    entrada('2026-06-12', 1500, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
    entrada('2026-06-25', 500, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalValorHorasExtras, 350)
  assert.deepEqual(
    r.recebimentos.map((i) => [i.valor, i.valorHorasExtras]),
    [
      [1500, 262.5],
      [500, 87.5],
    ],
  )
})

caso('rateio proporcional com centavos: resto cai na última e a soma é exata', () => {
  // 100,00 de excedente (1750 − 1650) em 2 parcelas 900/850 → fatias
  // 51,43 + 48,57 (soma exata 100).
  const periodo = definirPeriodo('mes', '2026-06-15')
  const plan = [
    entrada('2026-06-12', 900, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
    entrada('2026-06-25', 850, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.deepEqual(
    r.recebimentos.map((i) => i.valorHorasExtras),
    [51.43, 48.57],
  )
  const soma = r.recebimentos.reduce((a, b) => a + b.valorHorasExtras, 0)
  assert.equal(soma, 100)
  assert.equal(r.totalValorHorasExtras, 100)
})

caso('semana parcelada: apenas as parcelas DO PERÍODO entram no rateio', () => {
  // O pagamento de uma 3ª parcela chega no mês SEGUINTE: o rateio de junho
  // divide o excedente 400 (2050 − 1650) entre as DUAS parcelas de junho
  // (200/200), sem reservar a fatia da parcela que ainda não entrou no
  // relatório.
  const periodo = definirPeriodo('mes', '2026-06-15')
  const plan = [
    entrada('2026-06-12', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
    entrada('2026-06-25', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.deepEqual(
    r.recebimentos.map((i) => i.valorHorasExtras),
    [200, 200],
  )
  assert.equal(r.totalValorHorasExtras, 400)
})

// ============================================================================
// 13.4) SEMANA COM FERIADO — o extra é recebido − fixo (não os 400 do Ponto)
// ============================================================================
caso('semana com feriado: recebido 1800 → extra 150 (e não 400 do bruto)', () => {
  // Exemplo real de 06/05/2026: trabalho da semana 27/04–03/05 (Dia do
  // Trabalho). O Ponto DESCONTA o dia no fixo: o fechamento bruto marca 400
  // (valorHe+valorDomfer), mas o recebido foi 1.800 — o EXTRA REAL do
  // relatório é 1800 − 1650 = 150. A semana seguinte (04/05, dom 10/05) paga
  // 2.050 → extra 400 (bate exato). Uma semana exata no fixo (1.650) → 0.
  const periodo = definirPeriodo('mes', '2026-05-15')
  const plan = [
    entrada('2026-05-06', 1800, { ano_semana_trabalho: 2026, semana_trabalho: 18 }), // ref 27/04 (feriado)
    entrada('2026-05-13', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 19 }), // ref 04/05 (dom 10/05)
    entrada('2026-05-20', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 20 }), // ref 11/05 (no fixo)
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 5500)
  assert.equal(r.totalValorHorasExtras, 550) // 150 (feriado) + 400 (dom) + 0
  assert.deepEqual(r.porMes, [{ mes: '2026-05', recebido: 5500, valorHorasExtras: 550 }])
  assert.deepEqual(
    r.porData.map((s) => [s.data, s.recebido, s.valorHorasExtras]),
    [
      ['2026-05-06', 1800, 150],
      ['2026-05-13', 2050, 400],
      ['2026-05-20', 1650, 0],
    ],
  )
  assert.deepEqual(
    r.porSemana.map((s) => [s.semana, s.recebido, s.valorHorasExtras]),
    [
      ['2026-05-04', 1800, 150], // 06/05 → semana civil 04/05
      ['2026-05-11', 2050, 400], // 13/05 → semana civil 11/05
      ['2026-05-18', 1650, 0], //  20/05 → semana civil 18/05
    ],
  )
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valor, i.valorHorasExtras]),
    [
      ['2026-05-06', 1800, 150],
      ['2026-05-13', 2050, 400],
      ['2026-05-20', 1650, 0],
    ],
  )
})

// ============================================================================
// 13.5) porData — gráfico do Mês: UMA BARRA POR DATA DE RECEBIMENTO
// (bug 2 de 06/09/2026 — a barra não pode mais sumir com os pagamentos de
// começo de mês, e rótulo é a data real, não a segunda-feira do bucket)
// ============================================================================
caso('julho/2026: pagamentos duplicados na MESMA data viram UMA barra; o dia 03/07 não some', () => {
  // Cenário real de julho: 03/07 recebe DOIS períodos de trabalho no mesmo dia,
  // depois 08/07, 17/07, 23/07 e 31/07 → 5 datas de recebimento. Excedentes
  // acima do fixo: 03/07 (150 + 400) e 17/07 (200).
  const periodo = definirPeriodo('mes', '2026-07-15')
  const plan = [
    entrada('2026-07-03', 1800, { ano_semana_trabalho: 2026, semana_trabalho: 26 }), // ref 22/06 → extra 150
    entrada('2026-07-03', 2050, { ano_semana_trabalho: 2026, semana_trabalho: 27 }), // ref 29/06 → extra 400
    entrada('2026-07-08', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 28 }), // ref 06/07 → 0
    entrada('2026-07-17', 1850, { ano_semana_trabalho: 2026, semana_trabalho: 29 }), // ref 13/07 → extra 200
    entrada('2026-07-23', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 30 }), // ref 20/07 → 0
    entrada('2026-07-31', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 31 }), // ref 27/07 → 0
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 10650)
  assert.equal(r.totalValorHorasExtras, 750)
  assert.deepEqual(r.porMes, [{ mes: '2026-07', recebido: 10650, valorHorasExtras: 750 }])

  // UMA BARRA POR DATA DE RECEBIMENTO: as duas entradas de 03/07 somam na
  // mesma barra (3850); 5 barras, com a própria data como rótulo.
  assert.deepEqual(
    r.porData.map((s) => [s.data, s.recebido, s.valorHorasExtras]),
    [
      ['2026-07-03', 3850, 550], // 1800+2050 (dois períodos pagos no mesmo dia)
      ['2026-07-08', 1650, 0],
      ['2026-07-17', 1850, 200],
      ['2026-07-23', 1650, 0],
      ['2026-07-31', 1650, 0],
    ],
  )

  // A grade da semana civil (porSemana) deixa o 03/07 de fora — a semana
  // 29/06 começa antes do dia 1º (não-repartição). É ESSA a diferença do bug:
  // o gráfico do Mês NÃO usa porSemana; usa porData, então o dia 03/07 tem
  // barra própria.
  assert.deepEqual(
    r.porSemana.map((s) => s.semana),
    ['2026-07-06', '2026-07-13', '2026-07-20', '2026-07-27'],
  )
  assert.ok(!r.porSemana.some((s) => s.semana === '2026-06-29'))
  assert.ok(r.porData.some((s) => s.data === '2026-07-03'))

  // Recebimentos continua UMA linha por pagamento (6 linhas).
  assert.equal(r.recebimentos.length, 6)
})

// ============================================================================
// 14) Escolha porData (Mês) x porMes (demais períodos) — usada pelo hook
// ============================================================================
caso('Mês usa porData; demais períodos usam porMes', () => {
  const dados = calcularRecebidoHoras({
    planejamentosRealizados: [entrada('2026-02-02', 1650, { ano_semana_trabalho: 2026, semana_trabalho: 5 })],
    fixoSemana: FIXO,
    periodo: definirPeriodo('mes', '2026-02-15'),
  })

  // Mesmo período 'mes' → a série alimentada é porData (gráfico por data).
  assert.strictEqual(agrupamentoPorTipoDePeriodo('mes'), 'data')
  assert.strictEqual(
    selecionarSerieDoRelatorio(dados, definirPeriodo('mes', '2026-02-15')),
    dados.porData,
  )

  // Trocar o tipo para Trimestre/Semestre/Ano/Personalizado → volta a porMes.
  for (const chave of ['trimestre', 'semestre', 'ano']) {
    assert.strictEqual(agrupamentoPorTipoDePeriodo(chave), 'mes')
    assert.strictEqual(
      selecionarSerieDoRelatorio(dados, definirPeriodo(chave, '2026-09-01')),
      dados.porMes,
    )
  }
  assert.strictEqual(agrupamentoPorTipoDePeriodo('personalizado'), 'mes')
  const personalizado = definirPeriodoPersonalizado('2026-02-01', '2026-04-30')
  assert.strictEqual(selecionarSerieDoRelatorio(dados, personalizado), dados.porMes)
})

// ============================================================================
// 15) Fixo histórico da planilha: a base da semana é o VALOR SEMANAL da linha
// ============================================================================
caso('fixo histórico: VALOR SEMANAL da linha é a base (jan/2026 fixo 1600 → extra 1160)', () => {
  // Plano de janeiro/2026 originado na planilha (migration 30): a base de cada
  // semana é a coluna B (VALOR SEMANAL) da LINHA — NÃO o fixoSemana atual
  // (1650). A semana 05/01 paga 14/01 com VALOR SEMANAL 1600: 2760 − 1600 =
  // 1160 (e NÃO 1110, que seria 2760 − 1650 da config de hoje).
  const periodo = definirPeriodo('mes', '2026-01-15')
  const plan = [
    entrada('2026-01-14', 2760, { ano_semana_trabalho: 2026, semana_trabalho: 2, valor_semanal: 1600 }),
    entrada('2026-01-21', 1600, { ano_semana_trabalho: 2026, semana_trabalho: 3, valor_semanal: 1600 }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 4360)
  assert.equal(r.totalValorHorasExtras, 1160)
  assert.deepEqual(
    r.recebimentos.map((i) => [i.data, i.valor, i.valorHorasExtras]),
    [
      ['2026-01-14', 2760, 1160],
      ['2026-01-21', 1600, 0],
    ],
  )
  assert.deepEqual(
    r.porData.map((d) => [d.data, d.valorHorasExtras]),
    [
      ['2026-01-14', 1160],
      ['2026-01-21', 0],
    ],
  )
})

// ============================================================================
// 16) Parcela de junho: base = Σ VALOR SEMANAL das parcelas da MESMA semana
// ============================================================================
caso('parcela de junho: base = Σ VALOR SEMANAL (825+825=1650) prevalece sobre a config', () => {
  const periodo = definirPeriodo('mes', '2026-06-15')
  const plan = [
    entrada('2026-06-12', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23, valor_semanal: 825 }),
    entrada('2026-06-25', 1025, { ano_semana_trabalho: 2026, semana_trabalho: 23, valor_semanal: 825 }),
  ]
  // fixoSemana 2000 ≠ base real (1650) → prova que o valor_semanal das LINHAS
  // vence a config e que a semana conta UMA vez nos totais.
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: 2000, periodo })

  assert.equal(r.totalRecebido, 2050)
  assert.equal(r.totalValorHorasExtras, 400) // 2050 − (825 + 825)
  assert.deepEqual(
    r.recebimentos.map((i) => i.valorHorasExtras),
    [200, 200],
  )
})

// ============================================================================
// 17) Exclusão explícita: acordo trabalhista e Outros fora do "Recebido & horas"
// ============================================================================
caso('acordo e outros ficam FORA do Recebido (origens historico_acordo/outros)', () => {
  const periodo = definirPeriodo('mes', '2026-01-15')
  const plan = [
    entrada('2026-01-07', 2000, { origem: 'historico_planilha' }),
    entrada('2026-01-14', 1650, { origem: 'historico_planilha' }),
    entrada('2026-01-21', 2000, { origem: 'historico_acordo' }),
    entrada('2026-01-28', 4805.8, { origem: 'historico_outros', descricao: 'FGTS (saque aniversário)' }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 3650) // 2000 + 1650 — acordo/outros NÃO entram
  assert.equal(r.recebimentos.length, 2)
  assert.deepEqual(
    r.recebimentos.map((i) => i.valor),
    [2000, 1650],
  )
})

// ============================================================================
// 18) Extra direto do histórico: valor_extra_historico é usado SEM fórmula
// ============================================================================
caso('historico_planilha com valor_extra_historico: o extra é ESSE valor direto', () => {
  const periodo = definirPeriodo('mes', '2026-01-15')
  const plan = [
    // Linha da planilha: valor 2760, fixo histórico 1600, extra GRAVADO 1160.
    entrada('2026-01-14', 2760, {
      origem: 'historico_planilha',
      valor_semanal: 1600,
      valor_extra_historico: 1160,
      ano_semana_trabalho: 2026,
      semana_trabalho: 2,
    }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 2760)
  assert.equal(r.totalValorHorasExtras, 1160) // direto, sem rateio/fórmula
  assert.deepEqual(
    r.recebimentos.map((i) => [i.valor, i.valorHorasExtras]),
    [[2760, 1160]],
  )
})

// ============================================================================
// 19) Sem valor_extra_historico a fórmula continua valendo (Ponto reconci- liado)
// ============================================================================
caso('sem valor_extra_historico a fórmula continua valendo (linha do Ponto)', () => {
  const periodo = definirPeriodo('mes', '2026-01-15')
  const plan = [
    // Sem valor_extra_historico → a FÓRMULA da base histórica define o extra:
    // 2760 − 1600 (valor_semanal) = 1160, como no caso 15.
    entrada('2026-01-14', 2760, {
      origem: 'manual',
      valor_semanal: 1600,
      ano_semana_trabalho: 2026,
      semana_trabalho: 2,
    }),
  ]
  const r = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })

  assert.equal(r.totalRecebido, 2760)
  assert.equal(r.totalValorHorasExtras, 1160)
})

// ============================================================================
// 20) DATA REAL DA MOVIMENTAÇÃO (Bug 2 de 11/09/2026): quando o item tem
// lancamento_id presente em dataRealPorLancamento, a linha usa a data em que o
// dinheiro ENTROU de fato (movimentacoes.data), não a data_prevista (a data em
// que o pagamento DEVERIA cair — ex.: Pagamento Semanal previsto 09/09 caiu em
// 10/09). O mapa não muda o total; muda a data exibida e os buckets porData/
// semana civil (e o filtro do período).
// ============================================================================
caso('data real (lancamento_id) substitui a data_prevista na linha e no bucket porData', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Previsto quarta 09/09 (semana civil 07/09), mas o dinheiro caiu em
  // quinta 10/09 (mesma semana civil 07/09, outro dia).
  const plan = [
    entrada('2026-09-09', 2050, { lancamento_id: 1001, ano_semana_trabalho: 2026, semana_trabalho: 36 }),
  ]

  // Sem o mapa (item antigo / histórico): vale a data_prevista 09/09.
  const semMapa = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })
  assert.deepEqual(semMapa.recebimentos[0].data, '2026-09-09')
  assert.deepEqual(semMapa.porData.map((s) => s.data), ['2026-09-09'])

  // Com o mapa: o pagamento passou a ser exibido (e somado) em 10/09.
  const comMapa = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 1001: '2026-09-10' },
  })
  assert.equal(comMapa.totalRecebido, 2050) // o valor não muda
  assert.deepEqual(comMapa.recebimentos[0].data, '2026-09-10')
  assert.deepEqual(comMapa.porData.map((s) => s.data), ['2026-09-10'])
  // Semana civil de 10/09 (quinta) = segunda 07/09 (o mesmo bucket da 09/09).
  assert.deepEqual(comMapa.recebimentos[0].semana, '2026-09-07')
  assert.deepEqual(comMapa.porData.map((s) => s.recebido), [2050])
})

caso('data real pode mover o lançamento para outra semana civil (domingo → segunda)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Previsto domingo 06/09 (semana civil 31/08), mas o dinheiro caiu segunda
  // 07/09 (semana civil 07/09): o bucket porSemana e o reporte mudam de semana.
  const plan = [
    entrada('2026-09-06', 1650, { lancamento_id: 1002, ano_semana_trabalho: 2026, semana_trabalho: 35 }),
  ]

  const semMapa = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })
  assert.deepEqual(semMapa.recebimentos[0], {
    data: '2026-09-06',
    semana: '2026-08-31',
    valor: 1650,
    valorPrevisto: 1650,
    valorHorasExtras: 0,
    referente: '2026-08-24',
    descricao: 'entrada 2026-09-06',
    fracao: 1,
  })

  const comMapa = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 1002: '2026-09-07' },
  })
  assert.deepEqual(comMapa.recebimentos[0].data, '2026-09-07')
  assert.deepEqual(comMapa.recebimentos[0].semana, '2026-09-07')
  assert.deepEqual(
    comMapa.porSemana.map((s) => [s.semana, s.recebido]),
    [['2026-09-07', 1650]],
  )
})

caso('data real fora do período exclui o lançamento do relatório; sem mapa ele entraria', () => {
  // Previsto 30/09 dentro de setembro, mas o dinheiro SÓ caiu em 01/10 (mês
  // seguinte): com o mapa, setembro não deve mostrar o lançamento (o dinheiro
  // não entrou lá); sem o mapa ele apareceria indevidamente.
  const periodo = definirPeriodo('mes', '2026-09-15')
  const plan = [
    entrada('2026-09-30', 1650, { lancamento_id: 1003, ano_semana_trabalho: 2026, semana_trabalho: 39 }),
  ]

  const semMapa = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })
  assert.equal(semMapa.totalRecebido, 1650)

  const comMapa = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 1003: '2026-10-01' },
  })
  assert.equal(comMapa.totalRecebido, 0)
  assert.deepEqual(comMapa.recebimentos, [])
  assert.deepEqual(comMapa.porData, [])
})

// ============================================================================
// 21) VALOR REAL DA MOVIMENTAÇÃO (19/09/2026): quando o item tem
// lancamento_id presente em valorRealPorLancamento, o relatório mostra o que
// ENTROU de fato (movimentacoes.valor), não o valor previsto — realização
// parcial (previsto 2400 com só 1200 entrados mostra 1200, como a planilha
// lançava "50% do período"). Mesmo molde da data real (item 20).
// ============================================================================
caso('valor real (lancamento_id) substitui o valor previsto no total, linha e buckets', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Previsto 2400 em 16/09, mas só metade entrou (movimento de 1200 em 18/09).
  const plan = [
    entrada('2026-09-16', 2400, { lancamento_id: 2001 }),
  ]

  // Sem o mapa: vale o previsto 2400 (comportamento antigo).
  const semMapa = calcularRecebidoHoras({ planejamentosRealizados: plan, fixoSemana: FIXO, periodo })
  assert.equal(semMapa.totalRecebido, 2400)

  // Com o mapa: total, linha e bucket mostram os 1200 que entraram.
  const comMapa = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 2001: '2026-09-18' },
    valorRealPorLancamento: { 2001: 1200 },
  })
  assert.equal(comMapa.totalRecebido, 1200)
  assert.equal(comMapa.recebimentos[0].valor, 1200)
  assert.deepEqual(comMapa.porData.map((s) => s.recebido), [1200])
  assert.deepEqual(comMapa.porMes.map((s) => s.recebido), [1200])
})

caso('valor real igual ao previsto não muda nada; sem lancamento_id vale o previsto', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  const plan = [
    // Realização integral: movimento bate com o previsto.
    entrada('2026-09-16', 2400, { lancamento_id: 2002 }),
    // Histórico da planilha (sem lancamento_id): previsto continua valendo.
    entrada('2026-09-10', 2050),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 2002: '2026-09-16' },
    valorRealPorLancamento: { 2002: 2400 },
  })
  assert.equal(r.totalRecebido, 4450)
})

caso('valor real entra no cálculo dos extras (recebido acima do fixo)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Semana de trabalho 37 (fixo 1650): entraram 1200 de 2400 previstos.
  // Extra = 1200 − 1650 × 50% = 375 (proporcional, como no teste seguinte).
  const plan = [
    entrada('2026-09-16', 2400, {
      lancamento_id: 2003,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 2003: '2026-09-16' },
    valorRealPorLancamento: { 2003: 1200 },
  })
  assert.equal(r.totalRecebido, 1200)
  assert.equal(r.totalValorHorasExtras, 375)
  assert.equal(r.recebimentos[0].valorHorasExtras, 375)
})

caso('parcial 50%: extra acompanha a fração recebida (750 × 50% = 375)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Semana de trabalho 37 (fixo 1650): previsto 2400 (extra cheio 750),
  // mas só metade entrou (movimento de 1200).
  const plan = [
    entrada('2026-09-16', 2400, {
      lancamento_id: 2004,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 2004: '2026-09-18' },
    valorRealPorLancamento: { 2004: 1200 },
  })
  assert.equal(r.totalRecebido, 1200)
  assert.equal(r.totalValorHorasExtras, 375)
  assert.equal(r.recebimentos[0].valor, 1200)
  assert.equal(r.recebimentos[0].valorPrevisto, 2400)
  assert.equal(r.recebimentos[0].valorHorasExtras, 375)
})

caso('parcial não quebra o rateio quando há dois pagamentos na mesma semana', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Mesma semana 37: um integral (1650, sem extra) e um parcial
  // (previsto 800, entrados 400 → recebido 2050). O fixo é descontado
  // INTEIRO porque o recebido (2050) já cobre o fixo (1650):
  // extra = 2050 − 1650 = 400, rateado ∝ recebido (1650/2050, 400/2050).
  // Regra anterior (proporcional) daria 669,39 — inflava o extra quando o
  // recebido já é maior que o fixo (corrigido 27/11/2026).
  const plan = [
    entrada('2026-09-16', 1650, {
      lancamento_id: 2005,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
    entrada('2026-09-17', 800, {
      lancamento_id: 2006,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 2005: '2026-09-16', 2006: '2026-09-17' },
    valorRealPorLancamento: { 2005: 1650, 2006: 400 },
  })
  assert.equal(r.totalRecebido, 2050)
  // Fixo cheio descontado (2050 ≥ 1650) → 400; rateio ∝ recebido.
  assert.equal(r.totalValorHorasExtras, 400)
  assert.equal(r.recebimentos[0].valorHorasExtras, 321.95)
  assert.equal(r.recebimentos[1].valorHorasExtras, 78.05)
})

// ============================================================================
// Pendência de atraso no relatório (23/09/2026): a pendente (origem_atraso_id)
// é o RESTO de um previsto — entra no rateio do extra da semana, mas NÃO no
// planejado (senão o previsto conta duas vezes e a origem muda de valor).
// ============================================================================
caso('pendente soma no rateio sem inflar o planejado: 1200+1200 → 375+375', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Semana 37 (fixo 1650): origem prevista 2400 com 1200 entrados em 18/09 +
  // pendente de 1200 entrada em 24/09. Total 2400, extra cheio 750 (375 cada).
  const plan = [
    entrada('2026-09-16', 2400, {
      lancamento_id: 3001,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
    entrada('2026-09-23', 1200, {
      lancamento_id: 3002,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
      origem_atraso_id: '00000000-0000-0000-0000-000000000001',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 3001: '2026-09-18', 3002: '2026-09-24' },
    valorRealPorLancamento: { 3001: 1200, 3002: 1200 },
  })
  assert.equal(r.totalRecebido, 2400)
  assert.equal(r.totalValorHorasExtras, 750)
  assert.deepEqual(r.recebimentos.map((i) => i.valorHorasExtras), [375, 375])
  // Fração de cada linha contra o planejado da semana (50% cada).
  assert.deepStrictEqual(r.recebimentos.map((i) => i.fracao), [0.5, 0.5])
})

caso('origem parcial sozinha não muda (375, sem regressão da pendente futura)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  const plan = [
    entrada('2026-09-16', 2400, {
      lancamento_id: 3003,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 3003: '2026-09-18' },
    valorRealPorLancamento: { 3003: 1200 },
  })
  assert.equal(r.totalValorHorasExtras, 375)
  assert.equal(r.recebimentos[0].valorHorasExtras, 375)
  assert.equal(r.recebimentos[0].fracao, 0.5)
})

caso('pendente sozinha com nota 50%: fração e extra pela nota (1050 → 225)', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Semana 38 (fixo 1650): só a pendente cai no período (origem migrada,
  // fora do relatório). Nota humana assume 50% → 1050 − 1650×50% = 225.
  const plan = [
    entrada('2026-09-28', 2050, {
      lancamento_id: 4001,
      ano_semana_trabalho: 2026,
      semana_trabalho: 38,
      origem_atraso_id: '00000000-0000-0000-0000-000000000003',
      nota_pendencia: 'Referente à 50% da semana 38',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 4001: '2026-09-28' },
    valorRealPorLancamento: { 4001: 1050 },
  })
  assert.equal(r.totalRecebido, 1050)
  assert.equal(r.totalValorHorasExtras, 225)
  assert.equal(r.recebimentos[0].valorHorasExtras, 225)
  assert.equal(r.recebimentos[0].fracao, 0.5)
})

caso('pendente com nota vence o próprio previsto (1000→1050 com nota 50% = 225)', () => {
  const periodo = definirPeriodo('mes', '2026-10-15')
  // Resto da semana 38 realizado a maior (previsto 1000, entrados 1050):
  // a nota humana manda 50%, não os 105% da conta própria.
  const plan = [
    entrada('2026-10-05', 1000, {
      lancamento_id: 4005,
      ano_semana_trabalho: 2026,
      semana_trabalho: 38,
      origem_atraso_id: '00000000-0000-0000-0000-000000000006',
      nota_pendencia: 'Referente a 50% da semana 38',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 4005: '2026-10-09' },
    valorRealPorLancamento: { 4005: 1050 },
  })
  assert.equal(r.totalRecebido, 1050)
  assert.equal(r.totalValorHorasExtras, 225)
  assert.equal(r.recebimentos[0].valorHorasExtras, 225)
  assert.equal(r.recebimentos[0].fracao, 0.5)
})

caso('pendente sozinha sem nota: fração contra o próprio previsto, sem extra além do fixo', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  const plan = [
    entrada('2026-09-28', 2050, {
      lancamento_id: 4002,
      ano_semana_trabalho: 2026,
      semana_trabalho: 38,
      origem_atraso_id: '00000000-0000-0000-0000-000000000004',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 4002: '2026-09-28' },
    valorRealPorLancamento: { 4002: 1050 },
  })
  assert.equal(r.recebimentos[0].fracao, 1050 / 2050)
  assert.equal(r.totalValorHorasExtras, 0)
})

caso('origem + pendente com nota: vale a regra do grupo, não a nota', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  const plan = [
    entrada('2026-09-16', 2400, {
      lancamento_id: 4003,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
    }),
    entrada('2026-09-23', 1200, {
      lancamento_id: 4004,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
      origem_atraso_id: '00000000-0000-0000-0000-000000000005',
      nota_pendencia: 'Referente a 50% da semana 37',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 4003: '2026-09-18', 4004: '2026-09-24' },
    valorRealPorLancamento: { 4003: 1200, 4004: 1200 },
  })
  assert.equal(r.totalValorHorasExtras, 750)
  assert.deepStrictEqual(r.recebimentos.map((i) => i.valorHorasExtras), [375, 375])
  assert.deepStrictEqual(r.recebimentos.map((i) => i.fracao), [0.5, 0.5])
})

caso('pendente sozinha (origem fora do período): sem crash, fração integral', () => {
  const periodo = definirPeriodo('mes', '2026-09-15')
  // Só a pendente cai em setembro (origem em agosto, fora da faixa): sem
  // planejado da semana no grupo, a fração cai na regra antiga (integral).
  const plan = [
    entrada('2026-09-02', 1200, {
      lancamento_id: 3004,
      ano_semana_trabalho: 2026,
      semana_trabalho: 37,
      origem_atraso_id: '00000000-0000-0000-0000-000000000002',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 3004: '2026-09-02' },
    valorRealPorLancamento: { 3004: 1200 },
  })
  assert.equal(r.totalRecebido, 1200)
  assert.equal(r.recebimentos[0].fracao, 1)
})

caso('semana 39 (12/11/2026): a diferença de 120 do pagamento é 100% hora extra', () => {
  const periodo = definirPeriodo('mes', '2026-11-01')
  // Caso real: a semana 39 (21/09-27/09) tinha 2.170 previstos (1.650 de
  // fixo + 520 de extras: 3 HE de 40 + 1 domingo de 400). Entrou 2.050 em
  // 05/11 e a DIFERENÇA de 120 em 12/11 (pendência que herda a semana pelo
  // encadeamento). O fixo é DA SEMANA: a 1ª linha consome os 1.650 e a
  // diferença entra inteira como hora extra (2.170 - 1.650 = 520, que é
  // exatamente o que o Ponto daquela semana fechou).
  const plan = [
    entrada('2026-11-02', 2170, {
      lancamento_id: 5001,
      ano_semana_trabalho: 2026,
      semana_trabalho: 39,
      origem_atraso_id: '00000000-0000-0000-0000-000000000010',
    }),
    entrada('2026-11-09', 120, {
      lancamento_id: 5002,
      ano_semana_trabalho: 2026,
      semana_trabalho: 39,
      origem_atraso_id: '00000000-0000-0000-0000-000000000011',
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 5001: '2026-11-05', 5002: '2026-11-12' },
    valorRealPorLancamento: { 5001: 2050, 5002: 120 },
  })
  assert.equal(r.totalRecebido, 2170)
  // 2.050 - 1.650 = 400 na 1ª linha; a diferença de 120 é toda extra.
  assert.deepStrictEqual(r.recebimentos.map((i) => i.valorHorasExtras), [400, 120])
  assert.equal(r.totalValorHorasExtras, 520)
})

caso('semana 47 (caso real 26/11/2026): extra = recebido − fixo cheio (2250 − 1650 = 600)', () => {
  const periodo = definirPeriodo('mes', '2026-11-15')
  // Previsto 2295 (fechamento do Ponto), entraram 2250 em 26/11 (98%) e os
  // 45 restantes ficaram como pendência em 30/11. O fixo é da semana e é
  // descontado INTEIRO: 2250 − 1650 = 600 (não 1650 × 2250/2295 = 1617,65
  // que daria 632,35). A pendência de 45 será extra quando for recebida.
  const plan = [
    entrada('2026-11-25', 2295, {
      lancamento_id: 6001,
      ano_semana_trabalho: 2026,
      semana_trabalho: 47,
    }),
  ]
  const r = calcularRecebidoHoras({
    planejamentosRealizados: plan,
    fixoSemana: FIXO,
    periodo,
    dataRealPorLancamento: { 6001: '2026-11-26' },
    valorRealPorLancamento: { 6001: 2250 },
  })
  assert.equal(r.totalRecebido, 2250)
  assert.equal(r.recebimentos[0].valorPrevisto, 2295)
  assert.equal(r.recebimentos[0].fracao, 2250 / 2295)
  assert.equal(r.recebimentos[0].valorHorasExtras, 600)
  assert.equal(r.totalValorHorasExtras, 600)
})

console.log(`\n${passou} testes passaram, ${falhou} falharam.`)
if (falhou > 0) process.exit(1)