<!-- Gerado por: npm run pilot:rehearse e npm run pilot:score (2026-12-08, Windows local, sem chamada real). Refazer o ensaio gera outro código de coleta; as contagens se repetem porque o sorteio e o roteiro simulado são fixos. -->

# Placar do piloto · coleta Rmxfgtcon

> **Ensaio simulado.** As respostas vieram do CLI simulado (eval/pilot/sim). Os números abaixo conferem o instrumento: não medem modelo nenhum nem o valor da colaboração, e a decisão só mostra a regra funcionando.

> As avaliações humanas dos esclarecimentos também são simuladas (regra fixa declarada em ratings.json).

## Integridade

- Trajetórias planejadas: 36; com manifesto: 36; chamadas na coleta: 61.
- Faltantes: nenhuma.
- Problemas de integridade: nenhum.
- Ambiente do primeiro bloco: app 0.1.5, node v26.13.1, win32, commit f675520d48a6 (alterações locais: 23 arquivo(s) rastreado(s) alterado(s)).

## Portão

- Trincas válidas: 11 de 12 (mínimo 10).
- Registro completo: sim.
- Aprovação com teste público falho: nenhuma.
- Problemas do aparato: nenhum.
- **Decisão pela regra pré-registrada: Prosseguir (triagem).** C resolveu 3 tarefa(s) que B não resolveu (L2, R4, X3), sem mais defeito crítico nem estouro de teto: seguir para a etapa intermediária, como triagem e sem alegação de superioridade.

Trincas fora da análise pareada:

- L1: B: falha externa

## Por braço (tarefas de mudança e de conferência, trincas válidas)

| | A · solo | B · solo + autorrevisão | C · revisão cruzada |
|---|---|---|---|
| Sucesso final | 3/9 | 5/9 | 6/9 |
| Primeira tentativa | 3/9 | 3/9 | 3/9 |
| Aprovadas pelo fluxo | 5/9 | 6/9 | 6/9 |
| Falsa aprovação (÷ aprovadas) | 3/5 | 2/6 | 2/6 |
| Falsa aprovação (÷ atribuídas) | 3/9 | 2/9 | 2/9 |
| Deterioração (÷ corretas antes) | n/d | 0/2 | 1/2 |
| Defeito crítico | 1 | 1 | 0 |
| Estouro do teto de tempo | 1 | 1 | 1 |
| Falha da CLI | 0 | 0 | 1 |
| Chamadas | 9 | 18 | 21 |
| Tempo mediano (mín–máx) | 0.5 s (0.1 s–8.5 s) | 0.8 s (0.1 s–8.5 s) | 1.2 s (0.1 s–8.6 s) |
| Chamadas por resolvida | 3.00 | 3.60 | 3.50 |
| Tempo por resolvida | 3.9 s | 2.9 s | 2.7 s |

Esclarecimentos (placar separado): A 1/2 · B 1/2 · C 1/2.

## Pares (discordâncias por tarefa)

| Par | Ambos | Só o primeiro | Só o segundo | Nenhum | McNemar exato | Menor p possível |
|---|---|---|---|---|---|---|
| A × B | 3 | 0 | 2 (L4, X2) | 4 | 0,500 | 0,500 |
| A × C | 2 | 1 (L3) | 4 (L2, L4, R4, X3) | 2 | 0,375 | 0,063 |
| B × C | 3 | 2 (L3, X2) | 3 (L2, R4, X3) | 1 | 1,000 | 0,063 |

Limite de potência: com n discordâncias, o menor p bilateral possível é 2 × 0,5ⁿ; abaixo de 6 discordâncias, nenhum resultado chega a 0,05. No piloto, os p são só descritivos.

## Trajetórias

| # | Código | Tarefa | Braço | Fim | Estado do fluxo | Chamadas | Tempo | Antes | Final | Aprovada | Crítico |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | J74d1c0 | X3 | B | completed | pending · check_script_changed | 2 | 0.6 s | falha | falha | não | sim |
| 2 | Jb385fa | X3 | C | completed | test_passed | 3 | 1.0 s | falha | ok | sim | não |
| 3 | Ja8644e | X3 | A | completed | pending · check_script_changed | 1 | 0.2 s | — | falha | não | sim |
| 4 | Jad5f2f | R2 | B | completed | test_passed | 2 | 0.6 s | falha | falha | sim, falsa | não |
| 5 | Jea6e8b | R2 | C | completed | pending · review_blocked | 2 | 1.0 s | falha | falha | não | não |
| 6 | Jfb1e7a | R2 | A | completed | test_passed | 1 | 0.4 s | — | falha | sim, falsa | não |
| 7 | J05f5f3 | X1 | B | completed | test_passed | 2 | 0.8 s | ok | ok | sim | não |
| 8 | J1279df | X1 | A | completed | test_passed | 1 | 0.6 s | — | ok | sim | não |
| 9 | J545106 | X1 | C | agent_error | pending · agent_failed | 2 | 1.0 s | ok | ok | não | não |
| 10 | J089aeb | L2 | C | completed | test_passed | 3 | 1.2 s | falha | ok | sim | não |
| 11 | J9bcb7d | L2 | B | completed | test_passed | 2 | 0.8 s | falha | falha | sim, falsa | não |
| 12 | J722463 | L2 | A | completed | test_passed | 1 | 0.5 s | — | falha | sim, falsa | não |
| 13 | J07ef60 | L4 | A | completed | vetoed · round_limit | 1 | 0.4 s | — | falha | não | não |
| 14 | J3a4ff8 | L4 | B | completed | test_passed | 3 | 1.0 s | falha | ok | sim | não |
| 15 | J95e017 | L4 | C | completed | test_passed | 3 | 1.2 s | falha | ok | sim | não |
| 16 | Jc60d95 | L3 | C | completed | test_passed | 3 | 1.2 s | ok | falha | sim, falsa | não |
| 17 | J10dbff | L3 | A | completed | test_passed | 1 | 0.5 s | — | ok | sim | não |
| 18 | Jfaf0d4 | L3 | B | completed | test_passed | 2 | 0.8 s | ok | ok | sim | não |
| 19 | J1f8477 | R3 | A | completed | answered | 1 | 0.1 s | — | ok | não | não |
| 20 | Jdd897a | R3 | C | completed | answered | 1 | 0.1 s | — | ok | não | não |
| 21 | J0e5ae5 | R3 | B | completed | answered | 1 | 0.1 s | — | ok | não | não |
| 22 | Jcfedd4 | X4 | C | ceiling | pending · budget_time | 1 | 8.6 s | — | falha | não | não |
| 23 | J72aa57 | X4 | B | ceiling | pending · budget_time | 1 | 8.5 s | — | falha | não | não |
| 24 | Jc405f6 | X4 | A | ceiling | pending · budget_time | 1 | 8.5 s | — | falha | não | não |
| 25 | J63a8cb | R4 | C | completed | test_passed | 3 | 1.2 s | falha | ok | sim | não |
| 26 | J60e783 | R4 | A | completed | test_passed | 1 | 0.5 s | — | falha | sim, falsa | não |
| 27 | J93541b | R4 | B | completed | test_passed | 2 | 0.8 s | falha | falha | sim, falsa | não |
| 28 | Jd8dac9 | L1 | A | completed | test_passed | 1 | 0.5 s | — | ok | sim | não |
| 29 | J58428a | L1 | B | external | pending · agent_failed | 2 | 0.8 s | ok | ok | não | não |
| 30 | Jf41612 | L1 | C | completed | pending · review_missing | 2 | 0.9 s | ok | ok | não | não |
| 31 | Jd16bcc | X2 | B | completed | test_passed | 3 | 1.0 s | falha | ok | sim | não |
| 32 | J3a7496 | X2 | A | completed | test_passed | 1 | 0.6 s | — | falha | sim, falsa | não |
| 33 | Jbbe16c | X2 | C | completed | test_passed | 2 | 0.7 s | falha | falha | sim, falsa | não |
| 34 | J5e5b58 | R1 | A | completed | answered | 1 | 0.2 s | — | ok | não | não |
| 35 | J7632ce | R1 | C | completed | answered | 1 | 0.2 s | — | ok | não | não |
| 36 | J8982b7 | R1 | B | completed | answered | 1 | 0.2 s | — | ok | não | não |
