# Microsserviços de Pedidos e Estoque: REST e RabbitMQ

Trabalho de Técnicas de Integração de Sistemas — Enzo Linhares e Gabriel Damasceno.

Três microsserviços com dados próprios, atrás de um gateway com login. Pedidos chama Estoque por REST quando precisa da resposta na hora. Os dois publicam eventos no RabbitMQ, e o Monitor os cruza para mostrar se cada pedido deu certo. Segurança em `docs/seguranca.md`.

```mermaid
flowchart LR
  Nav[Navegador] --> G[front: gateway e tela 3003]
  G -->|REST| Pedidos[servico-pedidos 3001]
  G -->|REST| Estoque[servico-estoque 3000]
  G -->|REST| Monitor[servico-monitor 3002]
  Pedidos -->|REST: consulta e baixa| Estoque
  Pedidos --> SQLite[(SQLite)]
  Estoque --> Supabase[(Supabase)]
  Pedidos -->|pedidos.eventos| Rabbit{{RabbitMQ}}
  Estoque -->|estoque.eventos| Rabbit
  Rabbit --> Monitor
  Rabbit --> Workers[auditoria, compras e vitrine]
```

## Preparar

1. Instale Node.js 24.7 ou superior e execute `npm run instalar`.
2. No SQL Editor do Supabase, execute `servico-estoque/sql/01-estoque-eventos.sql` e depois `02-seguranca.sql`.
3. Execute `npm run chaves`. Ele cria os `.env` que faltarem e gera as chaves internas, sem exibi-las.
4. Em `servico-estoque/.env`, preencha `SUPABASE_URL` e `SUPABASE_KEY`. Coloque a `RABBITMQ_URL` do CloudAMQP nos três serviços.
5. Crie o administrador com `npm run admin`. A senha é digitada no terminal.

## Executar

```sh
npm run trabalho
```

Abra http://localhost:3003. Clientes criam a própria conta na tela e só entram depois que o administrador a aprova, em **Aprovação de clientes**; só o administrador cadastra e repõe produtos. Somente REST, sem mensageria: `npm run trabalho:rest`. Com RabbitMQ local em vez do CloudAMQP: `docker compose up -d --wait rabbitmq` e a URL do `.env.example`.

## Testar

| Comando | O que prova |
|---|---|
| `npm test` | 117 testes de segurança, regressão e integração, sem internet |
| `npm run test:mutacao` | Remove 120 proteções, uma por vez, e exige que os testes acusem |
| `npm run test:sql` | Migrations e concorrência em PostgreSQL real descartável (Docker) |
| `npm run demo:api` | Jornada REST com o Supabase configurado |
| `npm run demo:eventos` | Mensageria com o RabbitMQ configurado; feche o `npm run trabalho` antes |

## Monitor

Cada cliente vê os próprios pedidos na tela; o administrador vê todos. O ID do pedido também é o ID do evento de baixa; essa igualdade permite cruzar os dois serviços.

| Situação | Significado |
|---|---|
| OK | Pedido confirmado e baixa correspondente recebida |
| RECUSADO | Pedido recusado e nenhuma baixa recebida |
| PENDENTE | Sem confirmação do Estoque; repetir com a mesma chave |
| AGUARDANDO | Um dos dois eventos ainda não chegou, dentro de 30 segundos |
| DIVERGENTE | Os eventos dos serviços não combinam ou o prazo venceu |

## Mensageria

| Exchange | Tipo | Publica | Consumidores |
|---|---|---|---|
| estoque.eventos | fanout | Estoque | auditoria, compras, vitrine e monitor |
| pedidos.eventos | topic | Pedidos | monitor (`pedido.*`) |

Pedidos publica `pedido.criado`, `pedido.confirmado`, `pedido.recusado` e `pedido.pendente`. O evento é gravado em uma outbox no SQLite, na mesma transação do pedido, e só é marcado como publicado depois da confirmação do RabbitMQ. Se o broker cair, as compras continuam e os eventos são enviados depois. A entrega é "ao menos uma vez"; os consumidores descartam duplicatas. Mensagens inválidas do Monitor vão para `fila.monitor.erros`.

A baixa permanece em REST porque o cliente precisa saber na hora se a compra foi aceita. O RabbitMQ distribui o resultado a quem não precisa bloquear a compra.

## Demonstrar

Pela tela, ou pela coleção `postman-trabalho-final.collection.json` (preencha as variáveis `adminEmail` e `adminSenha` como valores atuais, que o Postman não exporta), ou por `requisicoes-trabalho.http`.

## Endpoints públicos (gateway, porta 3003)

| Método e caminho | Papel | Resultado |
|---|---|---|
| POST /api/cadastro, /api/login | público | Conta pendente e sessão |
| POST /api/logout, /api/logout-todos, /api/senha | logado | Encerra sessões, troca senha |
| POST /api/conta/excluir | cliente | Exclui a própria conta |
| GET /api/produtos, /api/produtos/:uuid | logado | Catálogo e saldo |
| POST /api/produtos, /api/produtos/:uuid/entrada | admin | Cadastra e repõe |
| POST /api/pedidos | logado | Cria ou retoma pedido. Exige `Idempotency-Key` |
| GET /api/pedidos, /api/pedidos/:uuid | dono ou admin | Pedidos |
| GET /api/monitor/:uuid, /api/painel | dono ou admin | Situação recebida por mensageria |
| GET /api/usuarios, POST /api/usuarios/:uuid/situacao | admin | Lista, aprova, recusa ou bloqueia clientes |
| GET /api/auditoria | admin | Trilha de auditoria |

Escritas exigem o cabeçalho `Origin` do próprio site. As APIs internas (3000 a 3002) só aceitam credenciais assinadas.

## Tratamento de falhas

- **201**: novo pedido confirmado. **200**: consulta ou confirmação repetida já concluída.
- **400**: dados inválidos, com `invalidParams`. **401**: sem login. **403**: sem papel, outra origem ou conta não aprovada. **404**: inexistente ou de outra pessoa, sem distinção. **429**: muitas tentativas.
- **409**: saldo insuficiente, chave reutilizada para dados diferentes ou pedido em processamento.
- **503**: não houve confirmação válida do Estoque. O pedido fica PENDENTE. Consulte-o e repita o mesmo corpo com a mesma chave depois de restabelecer a comunicação.

Pedidos também podem ficar RECUSADO ou CONFIRMADO. A consulta de saldo informa o cliente; quem autoriza a baixa é a função do banco de estoque, que bloqueia a linha do produto. Isso evita saldo negativo em compras simultâneas.

O UUID identifica o evento na outbox do estoque. Evento e baixa são gravados na mesma transação, com UUID único. Uma repetição encontra o evento anterior, inclusive se a primeira resposta HTTP se perder. Não há transação distribuída entre os bancos: após uma falha, pode ser necessário retomar um pedido pendente com a mesma chave. Preserve a outbox para conservar essa proteção.

## Requisitos e organização

| Requisito | Implementação |
|---|---|
| RF01 cadastrar produto | Controller de produtos e Supabase |
| RF02 consultar catálogo por API | Cliente HTTP do serviço de Pedidos |
| RF03 consultar saldo individual | GET /produtos/:id nos dois serviços |
| RF04 solicitar quantidade e realizar pedido | Controller de Pedidos e SQLite |
| RF05 descontar estoque ao confirmar | Cliente HTTP, transação e UUID único |

O pedido contém um produto por vez, sem pagamento ou cancelamento. Cancelamento era opcional para equipe com quatro pessoas. Esta versão usa um processo de Pedidos por arquivo SQLite.

`servico-estoque/`, `servico-pedidos/`, `servico-monitor/` e `front/` não importam código uns dos outros. `scripts/` na raiz apenas inicia e demonstra os serviços.

O artigo ficou para depois a pedido do usuário e não integra este pacote.

## Apresentação

`apresentacao/Pedidos e Estoque - versao nova.pdf` contém dez slides para usar offline. O outro PDF da pasta é da versão sem login. O roteiro está em `docs/roteiro-apresentacao.md`.

## Atividade RabbitMQ anterior

O código foi conservado em `servico-estoque/`; veja `README-RABBITMQ.md`. As evidências já existentes foram geradas antes da separação em microsserviços.

## Referências técnicas

- Express: https://expressjs.com/en/guide/routing/
- Supabase RPC: https://supabase.com/docs/reference/javascript/rpc
- PostgreSQL: https://www.postgresql.org/docs/current/explicit-locking.html
- SQLite no Node 22: https://nodejs.org/download/release/v22.23.1/docs/api/sqlite.html
- Semântica HTTP: https://www.rfc-editor.org/rfc/rfc9110.html
