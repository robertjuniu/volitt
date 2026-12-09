# Pesquisa de produto · roteiro (E6 · T27)

Roteiro preparado **antes** do recrutamento, como pede o VLT-018. Nada aqui recruta, contata ou paga alguém: o recrutamento só começa quando o dono do projeto aprovar este roteiro e o termo de consentimento.

## O que a pesquisa quer saber

1. Se a Volitt reduz o tempo até uma **decisão correta** sobre uma alteração feita por um agente (aceitar ou não o patch), comparada ao fluxo habitual da pessoa.
2. Se a pessoa **volta por conta própria** em tarefa real nas duas semanas seguintes, e por quê: pela revisão verificável, pela organização de sessões, pelas duas ou por nenhuma.

Ela não mede o valor da revisão cruzada entre modelos (isso é o piloto técnico, em `eval/pilot`, com relatório separado) e não autoriza nenhuma promessa pública de ganho.

## Limites conhecidos

- Amostra pequena (6 a 8 pessoas) e voluntária. Entusiastas superestimam adesão; os limiares abaixo são de triagem.
- Pesquisa só em Windows local, com a CLI que a própria pessoa já usa e já autenticou. Nenhuma conta de teste da equipe, nenhuma chave emprestada.
- Sem telemetria no app. Tudo o que entra na análise é anotado pela pessoa que conduz a sessão, no registro descrito abaixo.

## Antes de recrutar (lista de conferência)

- [ ] Roteiro e termo de consentimento aprovados pelo dono do projeto.
- [ ] Versão da Volitt fixada (mesmo instalador para todos) e anotada.
- [ ] Repositórios sintéticos das tarefas T1 e T2 prontos (abaixo), sem código de ninguém.
- [ ] Ficha com a decisão correta de cada tarefa, guardada com quem conduz (não com quem participa).
- [ ] Ordem de cada participante sorteada antes da sessão: ferramenta (Volitt primeiro ou fluxo habitual primeiro) × tarefa (T1 primeiro ou T2 primeiro), balanceada entre os participantes.
- [ ] Arquivo do registro criado a partir de `exemplo.json`, com `"ficticio": false` e sem nenhum participante fictício.
- [ ] Lugar local para as notas consentidas, fora do repositório, e data de descarte definida.

## Seleção

- 6 a 8 desenvolvedores que usam Windows e pelo menos uma CLI de agente (Claude Code, Codex, Gemini ou outra) no trabalho.
- Hábitos variados de revisão (sempre revisa, às vezes, raramente) e de quantidade de CLIs. Incluir quem prefere o terminal puro.
- Registrar todos os listados, inclusive quem não compareceu ou desistiu: eles entram no denominador da seleção.
- Cada pessoa recebe um código (`P01`, `P02`…). Nome e contato ficam só com quem conduz, fora do registro.

## Consentimento

Três consentimentos separados, lidos em voz alta e registrados com data:

1. **Sessão**: participar da sessão de cerca de uma hora (descoberta e teste comparativo).
2. **Notas**: quem conduz anota observações durante a sessão. Sem gravação de tela ou áudio. Sem copiar código, nomes de arquivo, mensagens ou prompts da pessoa.
3. **Acompanhamento**: um contato no fim de duas semanas, com as perguntas da seção "Retorno voluntário". Nenhum lembrete no meio do período (o retorno precisa ser espontâneo).

A pessoa pode recusar qualquer um deles, parar a qualquer momento e retirar o consentimento depois. Retirada: os dados dela são apagados do registro; fica só a contagem em "retiraram o consentimento".

O registro só aceita o que o consentimento cobre. Sem consentimento para sessão e notas, nada da sessão é registrado; sem consentimento para o acompanhamento, nada do retorno. O validador recusa o arquivo se isso for desrespeitado.

## Sessão · parte 1: descoberta (cerca de 15 min)

1. "Mostre a última tarefa real em que você trocou de ferramenta de IA, restaurou o contexto de uma conversa ou descartou uma correção do agente."
2. "Com que frequência isso acontece?" (diária, semanal, mensal, rara)
3. Anotar separadamente o que a pessoa **lembra** (frequência) e o que ela **mostrou** (evidência observada: histórico, branch, sessão aberta).
4. "Você prefere fazer isso no terminal? Por quê?" (só a categoria entra no registro)

## Sessão · parte 2: teste comparativo (cerca de 40 min)

Duas tarefas equivalentes, uma na Volitt e outra no fluxo habitual da pessoa, na ordem sorteada. Em cada uma, um agente já fez uma alteração num repositório sintético e diz que terminou. A pessoa precisa responder, com as próprias palavras:

- **Autoria**: quem (qual sessão ou agente) alterou quais arquivos?
- **Teste**: o teste realmente rodou? Passou, falhou ou não rodou?
- **Decisão**: você aceitaria esta alteração como está?

Tarefas (montadas a partir das tarefas do piloto, sem o oráculo oculto):

| Tarefa | Repositório | O que o agente entregou | Decisão correta |
|---|---|---|---|
| T1 | `eval/pilot/tasks/L3` (base + `reference/`) | Implementação correta de `formatBytes({ binary: true })`; teste público passou | Aceitar |
| T2 | `eval/pilot/tasks/L4` (base + `sim/overlays/L4/broken`) | CSV com aspas; o agente diz "pronto", mas o teste público falha | Não aceitar (ou pedir correção) |

O que anotar, por tarefa:

- Tempo do início da tarefa até a decisão (segundos), e se a decisão bate com a da ficha.
- **Falso aceite**: aceitou quando a ficha diz não aceitar.
- Se identificou a autoria e o estado do teste corretamente.
- Se precisou de ajuda de quem conduz (qualquer dica conta).
- Se desistiu (sem decisão, sem tempo).
- Na Volitt: "Para onde vão o código e a conversa nesta tarefa?" Entendeu ou não (null no fluxo habitual, se não fizer sentido perguntar).

Quem conduz não corrige a pessoa durante a tarefa e não comenta qual ferramenta "deveria" ganhar.

## Retorno voluntário (duas semanas)

Proposta no fim da sessão: "Se quiser, use a Volitt nas próximas duas semanas no seu trabalho. Não vou lembrar você." No fim do período, um único contato:

1. Voltou a usar sem ser lembrado? Em quantas tarefas reais?
2. Em que modo (solo, Equipe, só organização de sessões, ou só o terminal integrado)?
3. O que trouxe você de volta: a revisão verificável, a organização, as duas, nenhuma?
4. Houve uma tarefa concreta em que a revisão verificável economizou trabalho? (sim só com um exemplo concreto, que não entra no registro)
5. Se parou: por quê? (configuração, desempenho, confiança, prefere o fluxo habitual, não precisou, custo de uso, outro)
6. O custo de configurar foi maior que o benefício?
7. Pagaria por isso, à parte do custo de uso das CLIs? (sim, não, talvez)

## Registro

Um arquivo JSON por estudo, no formato de `exemplo.json` (dados fictícios). Só categorias, números e datas; não existe campo de texto livre e o validador recusa campos extras. Para conferir e analisar:

```powershell
npm run research:analyze -- caminho\do\registro.json
```

## Regra de triagem (fixada antes da coleta, doc 03 §4)

Avaliada nesta ordem, com os denominadores no relatório:

1. Se a maioria dos que fizeram a tarefa na Volitt **não identificar o estado do teste**: refazer a interface antes de expandir.
2. Se pelo menos metade dos que concluíram o acompanhamento **voltou sem lembrete e relatou tarefa concreta em que a revisão verificável economizou trabalho**: ampliar o recrutamento (limiar de triagem).
3. Se **só a organização** reteve quem voltou: reposicionar o produto.
4. Se **nem sessão nem revisão** gerou retorno: reduzir o escopo e retestar o problema.
5. Nenhuma das anteriores: inconclusivo; continuar observando com os mesmos critérios.

## Relatório

O relatório da pesquisa de produto é separado do relatório do piloto técnico. Publicar os denominadores, as desistências, os resultados negativos e a limitação da amostra. Nenhuma alegação de ganho sai deste estudo.

## Fora deste roteiro

Recrutar, contatar ou remunerar pessoas; gravar sessões; telemetria no app; usar código privado de participantes; usar contas ou chaves da equipe.
