// Prova que os testes conseguem falhar: remove uma proteção por vez, em uma cópia
// temporária, e exige que a suíte acuse. Mutante que sobrevive = proteção sem teste.
const { spawnSync } = require('node:child_process');
const { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const raiz = path.resolve(__dirname, '..');
const E = 'servico-estoque'; const P = 'servico-pedidos'; const M = 'servico-monitor'; const F = 'front';
const REP = `${P}/services/repositorio.js`; const MON = `${M}/services/banco.js`; const SEG = `${E}/config/seguranca.js`;
const PROD = `${E}/controllers/produtoControl.js`; const ROT = `${E}/routes/rotasProduto.js`;
const APP = `${F}/lib/app.js`; const CON = `${F}/lib/contas.js`; const GR = `${F}/lib/rotas.js`;

// [descrição, arquivo, trecho original, trecho sem a proteção, suíte]
const mutacoes = [
  ['posse na leitura do pedido', REP, "WHERE id = ? AND dono_id = ?').get(id, quem.id)", "WHERE id = ? OR dono_id = ?').get(id, quem.id)", P],
  ['posse na listagem de pedidos', REP, 'WHERE dono_id = ? ${ordem}', 'WHERE dono_id = ? OR 1 ${ordem}', P],
  ['posse na chave de idempotência', REP, 'WHERE chave = ? AND dono_id = ?', 'WHERE chave = ? AND (dono_id = ? OR 1)', P],
  ['posse na mudança de estado', REP, "WHERE id = ? AND dono_id = ? AND status = 'PENDENTE'", "WHERE id = ? AND (dono_id = ? OR 1) AND status = 'PENDENTE'", P],
  ['posse na fotografia do preço', REP, "preco_centavos = ? WHERE id = ? AND dono_id = ?", "preco_centavos = ? WHERE id = ? AND (dono_id = ? OR 1)", P],
  ['pedido final não muda de estado', REP, " AND status = 'PENDENTE'`", '`', P],
  ['exceção de admin na leitura', REP, "if (quem.papel === 'admin') return porId(id);", '', P],
  ['exceção de admin na listagem', REP, "if (quem.papel === 'admin') return banco", 'if (false) return banco', P],
  ['dono gravado é o da sessão', `${P}/controllers/controllerPedidos.js`, 'const dono = req.identidade.id;', "const dono = 'fixo';", P],
  ['dono no evento publicado', `${P}/services/outbox.js`, 'donoId: pedido.dono_id,', '', P],
  ['mesma transação do pedido e do evento', `${P}/services/outbox.js`, "banco.exec('ROLLBACK');", "banco.exec('COMMIT');", P],
  ['404 do Estoque exige código', `${P}/services/estoqueClient.js`, " && dados?.codigo === 'PRODUTO_NAO_ENCONTRADO'", '', P],
  ['validação da confirmação do Estoque', `${P}/services/estoqueClient.js`, 'e.eventoId !== pedido.id ||', '', P],
  ['produção não migra no boot (Pedidos)', `${P}/config/database.js`, 'versao < migracoes.length && !migrar', 'false', P],
  ['posse na listagem do Monitor', MON, 'WHERE p.dono_id = ? ORDER BY', 'WHERE p.dono_id = ? OR 1 ORDER BY', M],
  ['posse na consulta do Monitor', MON, 'WHERE p.id = ? AND p.dono_id = ?', 'WHERE p.id = ? AND (p.dono_id = ? OR 1)', M],
  ['posse no resumo do Monitor', MON, 'WHERE p.dono_id = ?`).iterate', 'WHERE p.dono_id = ? OR 1`).iterate', M],
  ['evento não troca o dono', MON, 'SET sequencia = excluded.sequencia,', 'SET dono_id = excluded.dono_id, sequencia = excluded.sequencia,', M],
  ['validação do dono no evento', MON, '(e.donoId === undefined || e.donoId === null || uuid.test(e.donoId)) &&', '', M],
  ['evento antigo não reverte estado', MON, 'WHERE excluded.sequencia > pedidos.sequencia', 'WHERE 1', M],
  ['assinatura da credencial interna', SEG, "if (!verify(null, Buffer.from(corpo), emissor.chave, Buffer.from(assinatura, 'base64url'))) return null;", '', E],
  ['destino da credencial interna', SEG, 'dados.aud !== servico || ', '', E],
  ['validade da credencial interna', SEG, 'dados.exp <= agora || ', '', E],
  ['prazo máximo da credencial interna', SEG, ' || dados.exp > agora + 60000', '', E],
  ['papel permitido por emissor', SEG, 'if (!emissor.papeis.includes(dados.papel)) return null;', '', E],
  ['identidade precisa ser UUID', SEG, "!uuid.test(dados.sub)) return null", 'false) return null', E],
  ['papel exigido na rota', SEG, "if (!papeis.includes(identidade.papel)) throw", 'if (false) throw', E],
  ['autenticação exigida', SEG, "if (!identidade) throw new Problema(401, 'Credencial ausente ou inválida.');", "if (!identidade) { req.identidade = { id: 'x', papel: 'admin' }; return next(); }", E],
  ['fail-closed em rota não declarada', SEG, "app.use(this.exigir('cliente', 'admin', 'servico'), () =>", 'app.use(() =>', E],
  ['allowlist de campos', SEG, '.filter(c => !Object.hasOwn(esquema, c))', '.filter(() => false)', E],
  ['teto de paginação', SEG, "numero('limit', 50, 100)", "numero('limit', 50, 99999)", E],
  ['teto do corpo', SEG, "limit: '10kb'", "limit: '10mb'", E],
  ['profundidade do JSON', SEG, "if (profundidade(req.body) > 5) throw", 'if (false) throw', E],
  ['Content-Type obrigatório', SEG, "&& !req.is('application/json')", '&& false', E],
  ['redação de segredos no log', SEG, "sensivel.test(c) ? '[oculto]' : redigir(v)", 'redigir(v)', E],
  ['redação de credencial em URL', SEG, "'$1://[oculto]@'", "'$&'", E],
  ['amqps em produção', SEG, "!/^amqps:/.test(ambiente.RABBITMQ_URL || '')", 'false', E],
  ['cadastro de produto só admin', ROT, "router.post('/produtos', exigir('admin')", "router.post('/produtos', exigir('admin', 'cliente', 'servico')", E],
  ['movimentar não é de cliente', ROT, "exigir('admin', 'servico'), c.movimentar", "exigir('admin', 'servico', 'cliente'), c.movimentar", E],
  ['exclusão de produto só admin', ROT, "router.delete('/produtos/:id', exigir('admin')", "router.delete('/produtos/:id', exigir('admin', 'cliente')", E],
  ['Pedidos não repõe estoque', PROD, "req.identidade.papel === 'servico' && tipo !== 'SAIDA'", 'false', E],
  ['DTO de produto', PROD, 'return {\n    id: p.id,', 'return { ...p,\n    id: p.id,', E],
  ['idempotência da baixa', PROD, 'if (chave && await repeticao()) return;\n    const', 'const', E],
  ['idempotência da baixa simultânea', PROD, 'if (chave && error && await repeticao()) return;', '', E],
  ['erro de banco sem detalhe', PROD, "'Não foi possível acessar os dados de estoque.'", 'error.message', E],
  ['dinheiro sem ponto flutuante', `${E}/services/dinheiro.js`, "Number(BigInt(m[1]) * 100n + BigInt((m[2] || '').padEnd(2, '0')))", 'Math.floor(Number(valor) * 100)', E],
  ['UUID de qualquer versão no consumidor', `${E}/services/consumidor.js`, '-[0-9a-f]{4}-[0-9a-f]{4}-', '-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-', E],
  ['cookie HttpOnly', APP, '; HttpOnly', '', F],
  ['cookie SameSite', APP, '; SameSite=Strict', '', F],
  ['cookie Secure em produção', APP, "${producao ? '; Secure' : ''}", '', F],
  ['HSTS em produção', APP, 'if (producao) res.setHeader', 'if (false) res.setHeader', F],
  ['CSRF por origem', APP, '!origens.includes(req.headers.origin)', 'false', F],
  ['conferência do Host', APP, 'if (!hosts.includes(req.headers.host))', 'if (false)', F],
  ['sessão obrigatória', APP, "if (!usuario) throw new Problema(401, 'Entre na sua conta para continuar.');", "usuario ||= { id: 'x', papel: 'admin' };", F],
  ['papel na rota do gateway', APP, 'if (!rota.papeis.includes(usuario.papel)) {', 'if (false) {', F],
  ['fail-closed no gateway', APP, "if (!rota || rota.papeis !== 'publica') {", "if (!rota) throw new Problema(404, 'x');\n    if (rota.papeis !== 'publica') {", F],
  ['teto do corpo no gateway', APP, 'if (total > 10240)', 'if (false)', F],
  ['Content-Type no gateway', APP, "if (!/^application\\/json\\s*(;|$)/i.test", 'if (false && !/x/.test', F],
  ['CSP no gateway', APP, "\"default-src 'none'; script-src 'self';", "\"default-src *; script-src 'self' 'unsafe-inline';", F],
  ['anti-frame no gateway', APP, "res.setHeader('X-Frame-Options', 'DENY');", '', F],
  ['X-Forwarded-For só de proxy confiável', APP, 'if (!confiaveis.includes(direto)) return direto;', '', F],
  ['IP do último salto', APP, ".reverse()", '', F],
  ['limite geral', APP, "if (espera) throw new Problema(429", 'if (false) throw new Problema(429', F],
  ['chave obrigatória no boot', APP, 'if (!c[nome]) throw', 'if (false) throw', F],
  ['https obrigatório em produção', APP, "if (c.producao && !c.origens", 'if (false && !c.origens', F],
  ['stack não vai ao cliente', APP, "conhecido ? erro.message : 'Não foi possível concluir a operação.'", 'erro.message', F],
  ['sessão guardada como hash', CON, "const resumir = t => createHash('sha256').update(t).digest('hex');", 'const resumir = t => t;', F],
  ['ociosidade da sessão', CON, " AND s.vista_ms > ? AND u.situacao = 'aprovado'`).get(hash, t, t - OCIOSA_MS)", " AND u.situacao = 'aprovado'`).get(hash, t)", F],
  ['idade máxima da sessão', CON, 's.expira_ms > ? AND', '(s.expira_ms > ? OR 1) AND', F],
  ['painel não prolonga a sessão', CON, 'if (u && !passiva)', 'if (u)', F],
  ['logout no servidor', CON, "banco.prepare('DELETE FROM sessoes WHERE hash = ?').run(resumir(token || ''))", 'token', F],
  ['sair de todos só da própria conta', CON, "DELETE FROM sessoes WHERE usuario_id = ?'", "DELETE FROM sessoes WHERE usuario_id = ? OR 1'", F],
  ['troca de senha derruba sessões', CON, 'if (changes) encerrarTodas(id);', '', F],
  ['troca de senha exige a atual', CON, "if (!await conferir(atual, u?.senha_hash)) return false;", '', F],
  ['exclusão exige a senha', CON, "if (!await conferir(senha, u?.senha_hash)) return false;", '', F],
  ['exclusão só da própria conta', CON, "DELETE FROM usuarios WHERE id = ? AND papel = 'cliente' AND senha_hash = ?", "DELETE FROM usuarios WHERE id = ? AND papel = 'cliente' AND senha_hash = ? OR papel = 'cliente'", F],
  ['conferência da senha', CON, "if (!await conferir(senha, u?.senha_hash)) return { resultado: 'invalido', id: u?.id };", "if (!u) return { resultado: 'invalido' };", F],
  ['segundo fator exigido', CON, 'if (u.totp) {', 'if (false) {', F],
  ['segundo fator de uso único', CON, ' AND totp_passo < ?\').run(passo, u.id, passo)', "').run(passo, u.id)", F],
  ['segundo fator obrigatório em produção', CON, "u.papel === 'admin' && producao", 'false', F],
  ['cadastro não sobrescreve conta', CON, 'ON CONFLICT(email) DO NOTHING', 'ON CONFLICT(email) DO UPDATE SET senha_hash = excluded.senha_hash', F],
  ['conta inexistente não autentica', `${F}/lib/senha.js`, 'return igual && Boolean(hash);', 'return igual || !hash;', F],
  ['sal aleatório', `${F}/lib/senha.js`, 'const sal = randomBytes(16);', 'const sal = Buffer.alloc(16);', F],
  ['janela do segundo fator', `${F}/lib/totp.js`, '[atual, atual - 1, atual + 1]', '[atual, atual - 1, atual - 2, atual - 3]', F],
  ['atraso progressivo', `${F}/lib/limites.js`, 'return Math.min(tetoMs', 'return 0 * Math.min(tetoMs', F],
  ['teto do atraso', `${F}/lib/limites.js`, 'Math.min(tetoMs, baseMs', 'Math.max(0, baseMs', F],
  ['auditoria imutável', `${F}/lib/banco.js`, 'BEFORE DELETE ON auditoria', 'BEFORE DELETE ON sessoes', F],
  ['limite de login por IP', GR, "{ metodo: 'POST', caminho: /^\\/api\\/login$/, papeis: 'publica', async executar(ctx) {\n      limitar(limites.autenticacao, ctx.ip);", "{ metodo: 'POST', caminho: /^\\/api\\/login$/, papeis: 'publica', async executar(ctx) {", F],
  ['limite de cadastro', GR, 'limitar(limites.cadastro, ctx.ip);', '', F],
  ['limite na troca de senha', GR, 'async function comSenha(ctx, operacao) {\n    limitar(limites.autenticacao, ctx.ip);', 'async function comSenha(ctx, operacao) {', F],
  ['sessão antiga descartada no login', GR, 'if (ctx.token) contas.encerrar(ctx.token);', '', F],
  ['tipo do código do segundo fator', GR, "typeof v === 'string' && /^\\d{6}$/", '/^\\d{6}$/', F],
  ['auditoria só admin', GR, "caminho: /^\\/api\\/auditoria$/, papeis: ['admin']", "caminho: /^\\/api\\/auditoria$/, papeis: CONTAS", F],
  ['entrada de estoque só admin', GR, "entrada$/, papeis: ['admin']", 'entrada$/, papeis: CONTAS', F],
  ['cadastro de produto só admin no gateway', GR, "caminho: /^\\/api\\/produtos$/, papeis: ['admin']", "caminho: /^\\/api\\/produtos$/, papeis: CONTAS", F],
  ['identidade repassada é a da sessão', `${F}/lib/servicos.js`, 'sub: usuario.id,', "sub: '00000000-0000-4000-8000-000000000000',", 'raiz'],
  ['papel repassado é o da sessão', `${F}/lib/servicos.js`, 'papel: usuario.papel', "papel: 'admin'", 'raiz'],
  ['DTO público esconde ID sequencial', GR, 'id: p.public_id, nome: p.nome,', 'id: p.id, nome: p.nome,', 'raiz'],
  ['produto só por UUID', GR, "typeof v === 'string' && uuid.test(v), motivo: 'UUID do produto'", "true, motivo: 'x'", 'raiz'],
  ['trilha de auditoria das operações', GR, "contas.auditar({ ...registro, resultado: 'ok' });", '', 'raiz'],
  ['conta nasce pendente', CON, "situacao = 'pendente' })", "situacao = 'aprovado' })", F],
  ['login exige aprovação', CON, "if (u.situacao !== 'aprovado') return", 'if (false) return', F],
  ['recusado não entra', CON, "if (u.situacao !== 'aprovado') return", "if (u.situacao === 'pendente') return", F],
  ['bloqueio durante o login', CON, " AND situacao = 'aprovado'`).run(", '`).run(', F],
  ['situação conferida a cada requisição', CON, " AND u.situacao = 'aprovado'`", '`', F],
  ['situação só depois da senha', CON, "if (!await conferir(senha, u?.senha_hash)) return { resultado: 'invalido', id: u?.id };", "if (u && u.situacao !== 'aprovado') return { resultado: u.situacao, id: u.id };\n    if (!await conferir(senha, u?.senha_hash)) return { resultado: 'invalido', id: u?.id };", F],
  ['bloqueio encerra as sessões', CON, 'run(para, id);\n        encerrarTodas(id);', 'run(para, id);', F],
  ['admin não é decidido pela tela', CON, "WHERE id = ? AND papel = 'cliente'\").get(id)", 'WHERE id = ?").get(id)', F],
  ['admin fora da lista de clientes', CON, "WHERE papel = 'cliente' ORDER", 'WHERE 1 ORDER', F],
  ['decisão concorrente', CON, "u.situacao !== de ? 'conflito' : 'ok'", "'ok'", F],
  ['decisão e auditoria na mesma transação', CON, "banco.exec('COMMIT');\n      return resultado;\n    } catch (erro) { banco.exec('ROLLBACK');", "banco.exec('COMMIT');\n      return resultado;\n    } catch (erro) { banco.exec('COMMIT');", F],
  ['auditoria da decisão', CON, "auditar({ usuario: admin, acao: 'conta_situacao'", "if (false) auditar({ usuario: admin, acao: 'conta_situacao'", F],
  ['campos da lista de clientes', CON, 'SELECT id, nome, email, situacao, criado_em AS criadoEm', 'SELECT *, criado_em AS criadoEm', F],
  ['lista de clientes só admin', GR, "usuarios$/, papeis: ['admin']", 'usuarios$/, papeis: CONTAS', F],
  ['decisão só admin', GR, "situacao$/, papeis: ['admin']", 'situacao$/, papeis: CONTAS', F],
  ['valores da decisão', GR, "para: { valido: v => ['aprovado', 'recusado'].includes(v)", 'para: { valido: () => true', F],
  ['padrão pendente no banco', `${F}/lib/banco.js`, "DEFAULT 'pendente'", "DEFAULT 'aprovado'", F],
  ['contas antigas preservadas', `${F}/lib/banco.js`, "UPDATE usuarios SET situacao = 'aprovado';", '', F],
  ['credencial em storage do navegador', `${F}/public/api.js`, 'const $ =', "localStorage.setItem('t', '1');\nconst $ =", F],
  ['HTML dinâmico na tela', `${F}/public/api.js`, 'el.textContent = texto', 'el.innerHTML = texto', F]
];

const copia = mkdtempSync(path.join(tmpdir(), 'mutacao-'));
const ignorar = new Set(['node_modules', 'dados', '.env', 'evidencias', 'apresentacao']);
cpSync(raiz, copia, { recursive: true, filter: o => !ignorar.has(path.basename(o)) && !o.endsWith('.zip') });
for (const s of [E, P, M]) symlinkSync(path.join(raiz, s, 'node_modules'), path.join(copia, s, 'node_modules'), 'junction');

function suite(s) {
  const padrao = s === 'raiz' ? 'test/integracao.test.js' : `${s}/test/${{ [E]: 'estoque', [P]: 'pedidos', [M]: 'monitor', [F]: 'gateway' }[s]}.test.js`;
  return spawnSync(process.execPath, ['--test', '--test-timeout=20000', padrao], { cwd: copia, encoding: 'utf8', timeout: 90000 }).status;
}
const falhas = [];
try {
  for (const s of [E, P, M, F, 'raiz']) if (suite(s) !== 0) throw new Error(`A suíte ${s} já falha sem nenhuma mutação. Rode npm test antes.`);
  for (const [nome, arquivo, de, para, s] of mutacoes) {
    const caminho = path.join(copia, arquivo);
    const original = readFileSync(caminho, 'utf8');
    const normal = original.replace(/\r\n/g, '\n');
    if (!normal.includes(de)) { falhas.push(`${nome}: trecho não encontrado em ${arquivo}. Atualize a mutação.`); console.log(`?  ${nome}`); continue; }
    writeFileSync(caminho, normal.replace(de, () => para));
    const detectada = suite(s) !== 0;
    writeFileSync(caminho, original);
    console.log(`${detectada ? 'ok' : 'SOBREVIVEU'}  ${nome}`);
    if (!detectada) falhas.push(`${nome}: a suíte passou sem esta proteção.`);
  }
} finally {
  // Remove só os atalhos de node_modules; as dependências reais ficam intactas.
  for (const s of [E, P, M]) rmSync(path.join(copia, s, 'node_modules'), { force: true, recursive: false });
  rmSync(copia, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`\n${mutacoes.length - falhas.length} de ${mutacoes.length} proteções removidas foram detectadas.`);
if (falhas.length) { console.error(falhas.join('\n')); process.exitCode = 1; }
