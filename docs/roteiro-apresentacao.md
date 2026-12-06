# Apresentação de Pedidos e Estoque

Apresentação final em 01/12/2026. O AVA não informou duração. Esta sequência é uma sugestão ajustável ao tempo dado pelo professor.

## Antes de apresentar

1. Com tudo fechado, rode `npm run demo:api` e `npm run demo:eventos`. Depois `npm run trabalho`.
2. Confirme o acesso ao Supabase e ao CloudAMQP na rede da sala. Plano B sem mensageria: `npm run trabalho:rest`.
3. Abra http://localhost:3003, o RabbitMQ Manager no painel do CloudAMQP e os slides.
4. Tenha prontos o administrador (`npm run admin`) e duas contas de cliente já aprovadas, em navegadores diferentes.

## Explicação sugerida

**Problema:** uma loja mantém pedidos e estoque separados. Confirmar compras sem atualizar o saldo pode causar venda de produto indisponível.

**Objetivo:** permitir que Pedidos consulte o catálogo e solicite a baixa ao Estoque por API REST e que o resultado seja acompanhado por eventos, cumprindo os cinco requisitos da proposta.

**Mensageria:** Pedidos e Estoque publicam eventos no RabbitMQ. O Monitor cruza os dois e classifica cada pedido como OK, RECUSADO, PENDENTE, AGUARDANDO ou DIVERGENTE.

**Arquitetura:** três microsserviços Node.js/Express em processos e portas diferentes, atrás de um gateway com login. Pedidos e Monitor usam SQLite; Estoque usa Supabase. Nenhum acessa o banco do outro.

**Segurança:** sessão em cookie HttpOnly, senha Argon2id, CSRF, limites de tentativa, papéis e posse dentro da consulta. Detalhes em `docs/seguranca.md`.

**Aprovação:** a conta nasce pendente. O administrador aprova, recusa ou bloqueia, e a decisão fica na auditoria.

**Código:** as rotas escolhem o controller. O controller de Pedidos aplica as regras e usa o cliente HTTP. A configuração do banco fica separada. Uma função no Supabase confirma a movimentação de forma transacional.

## Demonstração

| Passo | Ação | O que explicar |
|---|---|---|
| 1 | Abrir a tela sem login | Redireciona; as APIs respondem 401 |
| 2 | Admin cadastra produto com saldo 5 | RF01 e papel de administrador |
| 3 | Cliente A vê catálogo e saldo | RF02 e RF03 |
| 4 | Cliente A pede 2 unidades | Confirmado, saldo 3, monitor OK; RF04 e RF05 |
| 5 | Repetir com a mesma chave | Saldo continua 3 |
| 6 | Pedir 99 unidades | HTTP 409 e monitor Recusado |
| 7 | Cliente B na própria conta | Não vê o pedido de A (IDOR/BOLA) |
| 8 | Admin abre a auditoria | Quem fez o quê |
| 9 | Com tudo fechado, `npm run demo:eventos` | Monitor desligado: a fila retém e nada se perde |
| 10 | `npm test` | Suíte de segurança e regressão |

## Perguntas que podem aparecer

**Por que são dois sistemas?** Cada processo tem endereço e armazenamento próprios. A comunicação de negócio ocorre por API.

**O que faz REST aqui?** Recursos como produtos e pedidos são acessados por métodos HTTP, com representações em JSON.

**Por que consultar o saldo não basta?** Outra compra pode consumir o produto após a consulta. A transação do banco autoriza a baixa e bloqueia a linha para evitar disputas.

**Como evita comprar duas vezes por acidente?** Cada pedido tem UUID, enviado como Idempotency-Key. O evento com esse identificador é único e fica gravado junto com a baixa.

**E se a API cair?** Sem confirmação válida, o pedido fica PENDENTE e retorna 503. Depois, repete-se com a mesma chave. Se a baixa já ocorreu, o Estoque devolve o evento anterior.

**Como evitam IDOR/BOLA?** O dono faz parte do WHERE de toda consulta. Pedido de outra pessoa e pedido inexistente dão exatamente o mesmo 404. O teste de mutação remove cada WHERE e confirma que a suíte acusa.

**UUID já não protege?** Não. Ele dificulta adivinhar, mas quem obtiver o link ainda não pode ver: a posse é conferida no banco.

**O RabbitMQ é necessário?** A compra funciona sem ele, por REST. O RabbitMQ distribui o resultado para o Monitor e os workers sem acoplá-los à compra. Com ele desligado, os eventos esperam na outbox.

**Por que não fazer a baixa por mensagem?** O cliente precisa saber na hora se há saldo. Por mensagem, o pedido ficaria pendente até uma resposta posterior.

**O que é a outbox?** Uma tabela gravada na mesma transação do dado. Evita confirmar o pedido e perder o evento se o RabbitMQ estiver fora do ar.

**Quais são os limites?** Um produto por pedido, sem carrinho, pagamento ou cancelamento. Projeto acadêmico com um processo de Pedidos, com os débitos listados em `CLAUDE.md`. Não há transação única entre os dois bancos; pedidos pendentes podem precisar de retomada com a mesma chave.

## Divisão sugerida

Um integrante explica problema, objetivos e arquitetura. O outro demonstra as requisições e os resultados. Ambos devem conseguir explicar o caminho completo de um pedido.
