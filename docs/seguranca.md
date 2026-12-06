# Segurança

```mermaid
flowchart LR
  N[Navegador] -->|cookie HttpOnly| G[Gateway 3003: login, CSRF, limites, auditoria]
  G -->|credencial de 30 s| P[Pedidos 3001]
  G -->|credencial de 30 s| E[Estoque 3000]
  G -->|credencial de 30 s| M[Monitor 3002]
  P -->|credencial própria: só consulta e baixa| E
```

| Ameaça | Proteção | Onde é testada |
|---|---|---|
| IDOR/BOLA | Dono dentro da consulta; alheio e inexistente dão o mesmo 404 | `servico-pedidos`, `servico-monitor`, `test/integracao` |
| Escalada de papel | Papel vem do banco; campos extras são recusados | `gateway`, `estoque` |
| Acesso sem autorização do administrador | Conta nasce pendente; situação conferida no login e a cada requisição; bloqueio derruba a sessão; decisão auditada na mesma transação | `gateway` |
| Roubo de sessão por XSS | Cookie `HttpOnly`, CSP sem inline, só `textContent` | `gateway` |
| CSRF | `SameSite=Strict` e lista de origens | `gateway` |
| Força bruta | Limite por IP e atraso por conta, sem trancar a vítima | `gateway` |
| Enumeração de contas | Mesma resposta e mesmo trabalho de hash | `gateway` |
| Senha vazada | Argon2id com sal | `gateway` |
| Acesso direto às APIs | Credencial Ed25519 com destino, validade e papel | `estoque`, `pedidos`, `monitor` |
| SQL injection | Consultas parametrizadas e validação por lista de campos | `gateway`, `estoque` |
| Venda além do saldo | Transação com trava de linha no PostgreSQL | `test:sql` |
| Vazamento em erro ou log | RFC 9457 e redação | todas |
| Acesso direto ao Supabase | RLS e permissões revogadas de `anon` e `authenticated` | `test:sql` |

Para publicar na internet: HTTPS na frente do gateway, `NODE_ENV=production`, `ORIGEM_PUBLICA` com `https://`, `npm run migrar` em cada serviço, chaves no cofre da plataforma e administrador com segundo fator. Nesse modo o sistema se recusa a subir sem HTTPS na origem, sem `amqps` ou com migration pendente.
