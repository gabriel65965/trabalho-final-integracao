const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

// Migrations em ordem. Uma já aplicada nunca é editada: correção é item novo.
const migracoes = [
  `CREATE TABLE IF NOT EXISTS pedidos (
     id TEXT PRIMARY KEY, produto_id INTEGER NOT NULL,
     quantidade INTEGER NOT NULL CHECK (quantidade > 0),
     nome_produto TEXT, preco_centavos INTEGER,
     status TEXT NOT NULL CHECK (status IN ('PENDENTE', 'CONFIRMADO', 'RECUSADO')),
     erro TEXT, http_status INTEGER, criado_em TEXT NOT NULL, confirmado_em TEXT
   );
   CREATE TABLE IF NOT EXISTS eventos_pedidos_outbox (
     id INTEGER PRIMARY KEY AUTOINCREMENT, evento_id TEXT NOT NULL UNIQUE,
     payload TEXT NOT NULL, criado_em TEXT NOT NULL, publicado_em TEXT
   );`,
  // Pedidos anteriores ao login ficam sem dono: somente admin os vê.
  `ALTER TABLE pedidos ADD COLUMN dono_id TEXT;
   ALTER TABLE pedidos ADD COLUMN chave TEXT;
   UPDATE pedidos SET chave = id;
   CREATE UNIQUE INDEX pedidos_dono_chave ON pedidos(dono_id, chave);
   CREATE INDEX pedidos_dono_data ON pedidos(dono_id, criado_em);`
];

function abrirBanco(arquivo, { migrar = process.env.NODE_ENV !== 'production' } = {}) {
  if (arquivo !== ':memory:') mkdirSync(path.dirname(path.resolve(arquivo)), { recursive: true });
  const banco = new DatabaseSync(arquivo);
  try {
    banco.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    let versao = banco.prepare('PRAGMA user_version').get().user_version;
    if (versao > migracoes.length) throw new Error('O banco é mais novo que esta versão do serviço.');
    if (versao < migracoes.length && !migrar) throw new Error('Migration pendente: execute npm run migrar antes de iniciar.');
    for (; versao < migracoes.length; versao++) {
      banco.exec(`BEGIN IMMEDIATE; ${migracoes[versao]} PRAGMA user_version = ${versao + 1}; COMMIT;`);
    }
    return banco;
  } catch (erro) {
    banco.close();
    throw erro;
  }
}

module.exports = { abrirBanco, migracoes };
