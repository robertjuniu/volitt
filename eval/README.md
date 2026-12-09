# eval · instrumentos da E6

Duas pesquisas com relatórios separados:

- `pilot/`: piloto técnico A/B/C (T24–T26). Hoje só roda o **ensaio simulado**: respostas de um CLI simulado, nenhuma chamada a modelo. Serve para conferir o instrumento antes de existir cota.
- `product/`: pesquisa de produto com pessoas (T27). Só o roteiro, o registro e a análise; ninguém foi recrutado.

## Piloto técnico

| Arquivo | Papel |
|---|---|
| `pilot/prereg.json` | Pré-registro: braços, tetos (84 chamadas, 20 min por trajetória, 1 correção, nenhum auxiliar), desfechos, portão e regra de decisão. O hash entra em cada manifesto. |
| `pilot/tasks/<ID>/` | 12 tarefas (L1–L4 locais, X1–X4 entre arquivos, R1–R4 de risco). `base/` é o que o agente vê; `reference/` é a solução de referência; `oracle/` é o avaliador oculto (meta e guarda), marcado `ORACULO-OCULTO` e nunca copiado para a pasta do agente. |
| `pilot/sim/` | CLI simulado (`fake-cli.mjs`, fala o formato do `codex exec --json`), roteiro por tarefa (`scenarios.json`) e as entregas defeituosas (`overlays/`). |
| `pilot/lib/` | Executor sem interface (usa o runner, o parser, o executor de testes e as regras de aceite do próprio app), plano com sorteio e cegamento, manifestos estritos, avaliação oculta, placar e relatório. |

Braços: **A** escritora sozinha (1 chamada); **B** escritora, autorrevisão na mesma sessão em modo só leitura e uma correção (até 3); **C** escritora, revisora em sessão nova, só leitura e outro modelo, e uma correção (até 3).

Fases, cada uma só lê o que a anterior deixou:

1. **Coleta**: plano sorteado em 3 blocos com ordens balanceadas, códigos cegos (`J` + 6 hex), chave de cegamento em arquivo separado, impressão do ambiente por bloco, um manifesto por trajetória (sem texto cru: só hashes, tamanhos, estados e contagens) e índice com o sha256 de cada manifesto. Um manifesto existente nunca é sobrescrito.
2. **Avaliação oculta**: cada candidato (antes da revisão e final) numa cópia descartável com o oráculo, pelo código cego, sem abrir a chave.
3. **Avaliação humana** dos esclarecimentos (R1, R2): no ensaio é uma regra fixa e o arquivo diz `"simulated": true`.
4. **Placar**: recomposto só da pasta da coleta, como faria um revisor independente: confere pré-registro, índice, manifestos, hash das tarefas e ambiente; conta faltantes; só então abre a chave.

```powershell
npm run pilot:verify
```

```powershell
npm run pilot:rehearse -- --saida C:\caminho\da\coleta
```

```powershell
npm run pilot:score -- C:\caminho\da\coleta
```

`pilot:rehearse` aceita `--teto-ms` (teto por trajetória no ensaio; padrão 8000), `--lento-ms` (atraso da escritora lenta; padrão 12000) e `--tarefas L4,X3` (subconjunto). Sem `--saida`, grava numa pasta nova dentro da pasta temporária do sistema. Nada é gravado no repositório, nem nos dados da Volitt, e nenhum git é escrito (o diff usa `git diff --no-index`, que só lê).

### O que o ensaio cobre (rótulos)

- **Transporte simulado**: todas as chamadas. O executor recusa qualquer comando que não seja o CLI simulado enquanto o pré-registro disser `realCalls: 0`.
- **Código real do app**: `runAgent` e o parser do Codex, o executor de testes autorizado com vínculo ao candidato, o pacote e o parser da revisão, a decisão de aceite (`evaluateRound`, `evaluateWithoutReview`) e o modo só leitura da revisora.
- **Não cobre**: modelo real, CLI real, interface, SSH, custo em dinheiro. O resultado do ensaio confere o instrumento e não diz nada sobre o valor da revisão cruzada.

### Pendências antes de uma coleta real

- Cota destinada pelo titular (hoje: zero chamadas reais e R$ 0 extra). Calibração separada da coleta.
- Conferência das tarefas e dos oráculos por outra pessoa (a curadoria atual não é independente).
- Pessoa real para a avaliação cega dos esclarecimentos, vendo só resposta final e diff pelo código cego.
- Adaptador para a CLI real escolhida e um teste de fumaça consentido; tetos nominais (20 min) no lugar dos do ensaio.

## Pesquisa de produto

`product/ROTEIRO.md` traz seleção, consentimento, sessão (descoberta e teste comparativo), acompanhamento de duas semanas e a regra de triagem do doc 03 §4. `product/registro.ts` valida o registro (estrito, sem texto livre, consentimento obrigatório para cada parte) e aplica a regra com denominadores. `product/exemplo.json` é fictício.

```powershell
npm run research:analyze -- eval\product\exemplo.json
```
