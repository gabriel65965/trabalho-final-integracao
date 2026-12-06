# Pedidos e Estoque

Especializa o padrão de engenharia de `Projetos Desenvolvimento\CLAUDE.md`. As seções citadas (§) são dele.

## Stack e comandos

Node.js 24.7+, Express nos três serviços, gateway sem dependências, Supabase/PostgreSQL no Estoque, SQLite nos demais, RabbitMQ (CloudAMQP).

| Comando | O que faz |
|---|---|
| `npm run instalar` | Dependências pelos lockfiles |
| `npm run chaves` | Gera as chaves que faltam nos `.env` |
| `npm run admin` | Cria administrador no terminal |
| `npm run trabalho` | Liga tudo |
| `npm test` | Unidade, segurança, regressão e integração |
| `npm run test:mutacao` | Remove cada proteção e exige que os testes acusem |
| `npm run test:sql` | Migrations e regras em PostgreSQL descartável (Docker) |

Antes de concluir uma mudança: `npm test` sempre; `test:mutacao` se tocar em segurança; `test:sql` se tocar em SQL. Proteção nova entra com teste e com a linha correspondente em `scripts/testar-mutacoes.js`. Bug corrigido ganha teste de regressão.

## Regras deste projeto

- Só o gateway (`front/`) é público. Ele converte a sessão em credencial Ed25519 de 30 segundos, com destino fixo. Cada serviço confere assinatura, destino, validade e papel.
- Posse (`dono_id`) fica dentro da consulta: `servico-pedidos/services/repositorio.js` e `servico-monitor/services/banco.js`.
- `config/seguranca.js` é copiado nos quatro serviços, porque eles não importam código uns dos outros. Edite o do Estoque e copie; um teste confere a igualdade.
- ID sequencial de produto é interno. Na borda pública só há UUID.
- Dinheiro é inteiro em centavos.
- Migration aplicada nunca é editada.

## Estado contra o padrão

Cumpre: §2 a §6, §8 a §10, §12, §15, §16, §20 (com segundo fator), §21 e §22. Sem superfície: §11 (webhook e pagamento), multi-cliente da §2, upload da §4.

Débitos conhecidos:

| Débito | Consequência |
|---|---|
| Limites de tentativa em memória (§22) | Valem para uma instância do gateway |
| Trava de pedido em processamento em memória (§8) | Um processo de Pedidos por banco |
| Uma credencial RabbitMQ para todos | Quem a tiver pode forjar eventos do Monitor; não altera pedido nem saldo. Em produção, um usuário por serviço |
| Métricas por rota (§23) | Há `healthz`, `readyz` e `traceId`; faltam percentis |
| Sem recuperação de senha e verificação de e-mail | Exigem serviço de e-mail |
| `motivo` de resposta 4xx é padrão por tela | Campos do formulário mostram o erro agregado, não ao lado de cada campo |
| Circuit breaker (§22) | Há timeout; não há interrupção após falhas seguidas |
| Chaves em `.env` | Em produção, usar o cofre da plataforma (§9) |
| Exclusão de conta pendente ou recusada | A pessoa não consegue entrar para excluir, e a tela do administrador não exclui; não há limpeza automática |
| Rotas antigas de usuários e fornecedores | Arquivos conservados, mas não montados |

## Dados pessoais (§24)

| Dado | Onde | Prazo |
|---|---|---|
| Nome, e-mail, hash da senha, situação | gateway | Até o usuário excluir a conta, na própria tela. Pendente ou recusado pede ao administrador |
| Sessão (só hash) | gateway | 8 horas, ou 30 minutos sem uso |
| Pedidos (UUID do dono) | Pedidos e Monitor | Permanecem; sem a conta, o UUID não identifica ninguém |
| Auditoria (UUID, ação, horário) | gateway | 1 ano; sem nome, e-mail ou IP |
