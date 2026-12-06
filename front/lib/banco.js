const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

// Migration já aplicada nunca é editada: correção é item novo.
const migracoes = [
  `CREATE TABLE usuarios (
     id TEXT PRIMARY KEY, nome TEXT NOT NULL, email TEXT NOT NULL UNIQUE, senha_hash TEXT NOT NULL,
     papel TEXT NOT NULL CHECK (papel IN ('cliente', 'admin')),
     totp TEXT, totp_passo INTEGER NOT NULL DEFAULT 0, criado_em TEXT NOT NULL
   );
   CREATE TABLE sessoes (
     hash TEXT PRIMARY KEY, usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
     vista_ms INTEGER NOT NULL, expira_ms INTEGER NOT NULL
   );
   CREATE INDEX sessoes_usuario ON sessoes(usuario_id);
   CREATE TABLE auditoria (
     id INTEGER PRIMARY KEY AUTOINCREMENT, quando TEXT NOT NULL, usuario_id TEXT, acao TEXT NOT NULL,
     alvo TEXT, detalhe TEXT, resultado TEXT NOT NULL, trace_id TEXT NOT NULL
   );
   CREATE TRIGGER auditoria_sem_update BEFORE UPDATE ON auditoria BEGIN SELECT RAISE(ABORT, 'auditoria imutavel'); END;
   CREATE TRIGGER auditoria_sem_delete BEFORE DELETE ON auditoria BEGIN SELECT RAISE(ABORT, 'auditoria imutavel'); END;`,
  // Conta nova nasce pendente. As que já existiam continuam com acesso.
  `ALTER TABLE usuarios ADD COLUMN situacao TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'aprovado', 'recusado'));
   UPDATE usuarios SET situacao = 'aprovado';`
];

function abrirBanco(arquivo, { migrar = process.env.NODE_ENV !== 'production' } = {}) {
  if (arquivo !== ':memory:') mkdirSync(path.dirname(path.resolve(arquivo)), { recursive: true });
  const banco = new DatabaseSync(arquivo);
  try {
    banco.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    let versao = banco.prepare('PRAGMA user_version').get().user_version;
    if (versao > migracoes.length || (versao < migracoes.length && !migrar)) {
      throw new Error('Migration pendente ou banco mais novo: execute npm run migrar antes de iniciar.');
    }
    for (; versao < migracoes.length; versao++) {
      banco.exec(`BEGIN IMMEDIATE; ${migracoes[versao]} PRAGMA user_version = ${versao + 1}; COMMIT;`);
    }
    return banco;
  } catch (erro) {
    banco.close();
    throw erro;
  }
}

module.exports = { abrirBanco };
