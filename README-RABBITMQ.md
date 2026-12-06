# Controle de estoque com eventos

**Documento da atividade anterior.** Desde o login, a API direta do Estoque exige credencial assinada e usa `preco_centavos`; use a tela ou o gateway (veja `README.md`). O `npm run demo` continua funcionando.

Todos os comandos `npm` e arquivos deste guia ficam em `servico-estoque/`. O `docker compose` é executado na raiz.

Node.js, Express, Supabase e RabbitMQ. A API movimenta o saldo e publica eventos para três filas independentes.

```mermaid
flowchart LR
  Cliente --> API
  API -->|Transação de saldo e evento| Supabase
  Supabase -->|Outbox pendente| Publicador
  Publicador -->|fanout estoque.eventos| RabbitMQ
  RabbitMQ --> Auditoria
  RabbitMQ --> Compras
  RabbitMQ --> Vitrine
```

## Preparação

1. Instale Node.js 22 ou superior e abra o Docker Desktop.
2. Execute `sql/01-estoque-eventos.sql` no SQL Editor do seu projeto Supabase.
3. Copie `.env.example` para `.env` e preencha a URL e a chave secreta do Supabase. A chave permanece somente no servidor.
4. Execute `npm install`.
5. Na raiz deste projeto, execute `docker compose up -d --wait rabbitmq`.

O painel do RabbitMQ abre em http://localhost:15672. O usuário local é `estoque` e a senha local é `estoque_local`. As portas são publicadas somente em localhost. O volume do Compose conserva as filas ao reiniciar o contêiner.

## Executar

Abra quatro terminais na pasta do projeto, um para cada comando.

```sh
npm start
npm run worker:auditoria
npm run worker:compras
npm run worker:vitrine
```

O publicador da outbox inicia em segundo plano junto com a API. Ele tenta reconectar ao RabbitMQ automaticamente.

## Requisições

Cadastre um produto com `POST http://localhost:3000/produtos`, usando JSON.

```json
{ "nome": "Teclado de demonstração", "preco": 120, "estoque": 6, "estoque_minimo": 5 }
```

A resposta é um array com o produto criado. Use seu `id` em `POST http://localhost:3000/produtos/ID/movimentar`.

```json
{ "tipo": "SAIDA", "quantidade": 2 }
```

Para repor, use `tipo` igual a `ENTRADA`. A quantidade deve ser um inteiro positivo. Saldo insuficiente retorna 409, produto inexistente retorna 404 e corpo inválido retorna 400.

Uma movimentação válida retorna 200 com o evento, por exemplo.

```json
{
  "mensagem": "Estoque movimentado. Evento registrado para publicação.",
  "evento": {
    "eventoId": "b33e4ac9-6f65-4c36-a33c-cb080076e9c2",
    "produtoId": 12,
    "nomeProduto": "Teclado de demonstração",
    "tipo": "SAIDA",
    "quantidadeMovimentada": 2,
    "saldoAnterior": 6,
    "saldoAtual": 4,
    "estoqueMinimo": 5,
    "timestamp": "2026-11-20T12:00:00.000Z"
  }
}
```

O objeto `evento` é o contrato JSON enviado à exchange. O saldo inicial informado ao criar o produto funciona como ponto de partida. As entradas e saídas posteriores passam pela rota `movimentar` e geram auditoria.

## Garantias de entrega

- A função SQL bloqueia a linha do produto durante a movimentação, evitando que duas vendas simultâneas gastem o mesmo saldo.
- Saldo e evento são gravados na mesma transação. A tabela `eventos_estoque_outbox` conserva os eventos pendentes se o RabbitMQ estiver desligado.
- A resposta HTTP aguarda somente essa transação. A publicação ocorre em segundo plano, com intervalo de até aproximadamente um segundo quando os serviços estão disponíveis.
- O publicador só marca `publicado_em` depois da confirmação do RabbitMQ. Uma interrupção nesse intervalo pode causar reentrega.
- A exchange fanout e as três filas são duráveis. Cada mensagem usa `persistent: true`.
- Os workers usam `noAck: false` e confirmam após concluir sua operação. Falhas do Supabase causam nova tentativa. Eventos inválidos vão para `fila.erros`.
- A auditoria usa `evento_id` único e rejeita alterações e exclusões do histórico.
- Compras também usa `evento_id` único para evitar alertas duplicados em reentregas. Cada movimentação com saldo menor ou igual ao mínimo gera seu próprio alerta.
- A vitrine verifica o estoque atual ao atualizar a disponibilidade, protegendo o produto de eventos antigos recebidos após uma reposição.

Os workers atualizam o banco de forma eventual. A confirmação HTTP da venda representa o saldo e o evento gravados, enquanto auditoria, compras e vitrine continuam em segundo plano. A chave do Supabase deve ter privilégios de backend (`secret` ou `service_role`).

## Prova de resiliência

Com RabbitMQ e Supabase preparados, encerre os quatro terminais da execução manual e execute.

```sh
npm run demo
```

O script cria um produto de teste e executa a demonstração.

1. Inicia a API e os três workers.
2. Encerra seu próprio worker de compras.
3. Faz duas vendas, com respostas 200, reduzindo o estoque de 6 para 4 e depois 3.
4. Aguarda duas mensagens em `fila.compras` e confirma que os alertas dessas vendas ainda não foram gravados.
5. Pausa para a equipe mostrar o painel do RabbitMQ com duas mensagens Ready.
6. Religa compras, aguarda os dois alertas no Supabase e pausa para mostrar o resultado.
7. Zera e repõe o estoque, conferindo disponibilidade false e true.
8. Reenvia um evento e confere que auditoria e compras continuam sem duplicatas.

Para executar todas as verificações sem as pausas, use `npm run demo -- --automatico`. Os dados de demonstração permanecem no Supabase para conferência. O script encerra os processos que ele iniciou ao terminar.

Para repetir, aguarde as filas anteriores serem processadas. O script recusa iniciar se encontrar consumidores ou mensagens anteriores, para que a contagem demonstrada corresponda às duas vendas novas.

As capturas em `evidencias/` mostram a fila retendo duas mensagens sem consumidor, a fila vazia depois da retomada e os alertas gravados no Supabase. `demonstracao-automatica.txt` registra uma execução completa do script em 20/11/2026.

## Conferência no Supabase

```sql
select id, nome, estoque, estoque_minimo, disponivel from public.produtos order by id desc;
select * from public.movimentacoes_estoque order by id desc;
select * from public.alertas_reposicao order by id desc;
select evento_id, publicado_em from public.eventos_estoque_outbox order by id desc;
```

O repositório também conserva as rotas anteriores de usuários e fornecedores. O SQL de fornecedores está em `fornecedores.sql`, caso seja necessário recriar esse módulo em outro projeto.

As chamadas HTTP também estão em `requisicoes.http`, para usar na extensão REST Client do VS Code.

Referências de implementação estão na documentação do [RabbitMQ](https://www.rabbitmq.com/tutorials/tutorial-two-javascript), de [RPC do Supabase](https://supabase.com/docs/reference/javascript/rpc) e de [bloqueios do PostgreSQL](https://www.postgresql.org/docs/current/explicit-locking.html).
