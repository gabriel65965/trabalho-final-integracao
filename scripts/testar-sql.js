// Aplica as migrations em um PostgreSQL vazio e descartável (Docker) e testa as regras do banco.
// Nunca toca no Supabase: o contêiner não expõe porta e é removido no fim.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const nome = `pedidos-estoque-sql-${process.pid}`;
const docker = (args, input) => spawnSync('docker', args, { input, encoding: 'utf8', timeout: 120000 });
const psql = sql => docker(['exec', '-i', nome, 'psql', '-U', 'postgres', '-At', '-q', '-v', 'ON_ERROR_STOP=1'], sql);
function ok(sql) { const r = psql(sql); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); }
function recusa(sql, padrao) { const r = psql(sql); assert.notEqual(r.status, 0, `Deveria ser recusado: ${sql}`); assert.match(r.stderr, padrao); }
const paralelo = sql => new Promise(resolve => {
  const p = spawn('docker', ['exec', '-i', nome, 'psql', '-U', 'postgres', '-At', '-q', '-v', 'ON_ERROR_STOP=1']);
  p.on('close', resolve); p.stdin.end(sql);
});
const ler = f => readFileSync(path.join(__dirname, '..', 'servico-estoque', 'sql', f), 'utf8');
const mover = (tipo, q, id = 'gen_random_uuid()') => `select public.movimentar_estoque(1, '${tipo}', ${q}, ${id});`;
const saldo = () => Number(ok('select estoque from produtos where id = 1;'));

(async () => {
  const r = docker(['run', '-d', '--rm', '--name', nome, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine']);
  if (r.status !== 0) throw new Error('Docker indisponível. Abra o Docker Desktop e tente de novo.');
  try {
    // Pronto só depois da segunda inicialização, que abre a porta TCP.
    for (let i = 0; docker(['exec', nome, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']).status !== 0; i++) {
      if (i > 60) throw new Error('O PostgreSQL não iniciou.');
      await new Promise(x => setTimeout(x, 500));
    }
    // Papéis e permissões padrão que o Supabase oferece, do jeito mais permissivo.
    ok(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
    const testes = [
      ['migrations sobem banco vazio e são repetíveis', () => { for (let i = 0; i < 2; i++) { ok(ler('01-estoque-eventos.sql')); ok(ler('02-seguranca.sql')); } assert.equal(ok('select versao from migracoes_estoque;'), '2'); }],
      ['02 preserva produtos existentes e dá public_id único a cada um', () => {
        ok("insert into produtos (nome, preco, estoque) values ('A', 12.50, 5), ('B', 1, 1);");
        ok(ler('02-seguranca.sql')); assert.equal(ok('select count(distinct public_id) from produtos;'), '2'); assert.equal(saldo(), 5);
      }],
      ['anon e authenticated não leem nem escrevem nada', () => {
        for (const papel of ['anon', 'authenticated']) {
          for (const t of ['produtos', 'movimentacoes_estoque', 'alertas_reposicao', 'eventos_estoque_outbox', 'migracoes_estoque']) recusa(`set role ${papel}; select * from ${t};`, /permission denied/);
          recusa(`set role ${papel}; update produtos set estoque = 999;`, /permission denied/);
          recusa(`set role ${papel}; ${mover('ENTRADA', 1)}`, /permission denied/);
        }
        assert.equal(saldo(), 5);
      }],
      ['service_role opera, mas não altera a tabela de migrations', () => {
        ok(`set role service_role; ${mover('SAIDA', 2)}`); assert.equal(saldo(), 3);
        recusa('set role service_role; delete from migracoes_estoque;', /permission denied/);
      }],
      ['saldo insuficiente é recusado sem mudar o saldo nem gravar evento', () => {
        const n = ok('select count(*) from eventos_estoque_outbox;');
        recusa(mover('SAIDA', 4), /Estoque insuficiente/); assert.equal(saldo(), 3); assert.equal(ok('select count(*) from eventos_estoque_outbox;'), n);
      }],
      ['o mesmo evento não baixa duas vezes', () => {
        const id = "'11111111-1111-4111-8111-111111111111'"; ok(mover('SAIDA', 1, id)); recusa(mover('SAIDA', 1, id), /duplicate key/); assert.equal(saldo(), 2);
      }],
      ['constraints barram saldo, mínimo e preço negativos e public_id repetido', () => {
        recusa('update produtos set estoque = -1;', /produtos_estoque_valido/); recusa('update produtos set estoque_minimo = -1;', /produtos_estoque_valido/);
        recusa('update produtos set preco = -0.01;', /produtos_preco_valido/); recusa('update produtos set public_id = (select public_id from produtos limit 1);', /duplicate key/);
      }],
      ['entradas inválidas são recusadas', () => { for (const s of [mover('SAIDA', 0), mover('SAIDA', -1), mover('X', 1), mover('ENTRADA', 2147483647)]) recusa(s, /ERROR/); assert.equal(saldo(), 2); }],
      ['histórico de auditoria é imutável', () => {
        ok("insert into movimentacoes_estoque (evento_id, produto_id, tipo, quantidade, saldo_anterior, saldo_atual) values (gen_random_uuid(), 1, 'SAIDA', 1, 2, 1);");
        recusa('update movimentacoes_estoque set quantidade = 9;', /imutável/); recusa('delete from movimentacoes_estoque;', /imutável/);
      }],
      ['12 baixas simultâneas sobre saldo 5 confirmam exatamente 5', async () => {
        ok('update produtos set estoque = 5 where id = 1;');
        const r2 = await Promise.all(Array.from({ length: 12 }, () => paralelo(mover('SAIDA', 1))));
        assert.equal(r2.filter(x => x === 0).length, 5); assert.equal(saldo(), 0);
      }]
    ];
    for (const [descricao, executar] of testes) { await executar(); console.log(`ok  ${descricao}`); }
    console.log(`${testes.length} testes de banco aprovados.`);
  } finally { docker(['rm', '-f', nome]); }
})().catch(erro => { console.error(`FALHOU: ${erro.message}`); process.exitCode = 1; });
