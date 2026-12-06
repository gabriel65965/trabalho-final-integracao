# ADR 0001: login e sessão no gateway

**Problema.** As três APIs eram abertas. Era preciso saber quem faz cada operação, sem deixar credencial ao alcance do JavaScript e sem que os serviços dividissem banco de usuários.

**Alternativas.** JWT no navegador: simples, mas o token fica exposto a XSS e não é revogável. Supabase Auth em cada serviço: todos passariam a depender do Supabase e da internet a cada requisição. Sessão no gateway: o navegador só recebe um cookie `HttpOnly`.

**Decisão.** Sessão no gateway, guardada como hash, revogável, com senha em Argon2id. Para os serviços, credenciais Ed25519 de 30 segundos. O gateway tem a chave privada; os serviços têm só a pública e não conseguem emitir identidade. Pedidos tem um par próprio, aceito pelo Estoque apenas para consultar e dar baixa.

**Consequências.** Logout e troca de papel valem na hora. Os serviços continuam independentes. O contrato HTTP direto das APIs mudou: agora exige credencial e usa centavos. O gateway passa a ser ponto único de entrada.
